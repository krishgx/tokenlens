/**
 * Demo seed — fills one workspace with realistic data so every dashboard
 * section renders through the real backend (Postgres + ClickHouse + DragonflyDB).
 * Nothing is faked in the UI: the dashboard reads these rows like any others.
 *
 * Usage (from repo root, local dev only):
 *   bun --env-file=worker/.env packages/shared/src/db/seedDemo.ts --email you@company.com
 *   bun --env-file=worker/.env packages/shared/src/db/seedDemo.ts --email you@company.com --clear
 *
 * Idempotent: re-running removes the previous demo rows for that workspace first.
 * Demo rows are identifiable by:
 *   - virtual keys named in DEMO_KEYS (provider secret is a placeholder, never valid)
 *   - ClickHouse request_id prefix `demo_`
 *   - users / invites on the reserved `demo.tokenlens.test` domain
 */
import { randomBytes } from 'node:crypto'
import { and, asc, eq, inArray, like } from 'drizzle-orm'
import { db } from './client.ts'
import {
  alert_configs,
  users,
  virtual_keys,
  workspace_invites,
  workspace_members,
  workspaces,
} from './schema.ts'
import { clickhouseClient, type RequestLogRow } from '../clickhouse/client.ts'
import { toClickhouseDateTime64 } from '../clickhouse/timestamp.ts'
import { dragonflyClient } from '../dragonfly/client.ts'
import { encrypt, hashVirtualKeyId } from '../services/keyVault.ts'

// ─── Config ─────────────────────────────────────────────────────────────────

const DAYS = 90
const DEMO_DOMAIN = 'demo.tokenlens.test'
const REQUEST_PREFIX = 'demo_'
const TOKEN_SCALE = 1.8
const PLACEHOLDER_SECRET = 'sk-demo-placeholder-not-a-real-key'

type Provider = 'openai' | 'anthropic' | 'gemini'

// USD per 1M tokens — mirrors seed.ts model_pricing.
const PRICES: Record<string, { in: number; out: number; latency: [number, number] }> = {
  'gpt-4o': { in: 2.5, out: 10, latency: [650, 2400] },
  'gpt-4o-mini': { in: 0.15, out: 0.6, latency: [280, 1100] },
  'claude-3-5-sonnet-20241022': { in: 3, out: 15, latency: [800, 3200] },
  'claude-3-5-haiku-20241022': { in: 0.8, out: 4, latency: [350, 1300] },
  'gemini-1.5-pro': { in: 1.25, out: 5, latency: [700, 2600] },
  'gemini-1.5-flash': { in: 0.075, out: 0.3, latency: [220, 900] },
}

type DemoKey = {
  name: string
  provider: Provider
  env: string
  features: string[]
  /** Share of daily traffic. */
  weight: number
  models: Array<[model: string, share: number]>
  tokens: { in: [number, number]; out: [number, number] }
  /**
   * Cap is derived so the key's expected full-month spend lands at this share of
   * it (null = no cap). Above 1 means the key is on course to hit its cap.
   */
  monthEndShareOfCap: number | null
}

const DEMO_KEYS: DemoKey[] = [
  {
    name: 'prod-chat',
    provider: 'openai',
    env: 'production',
    features: ['chat', 'chat', 'chat', 'autocomplete'],
    weight: 0.42,
    models: [['gpt-4o', 0.35], ['gpt-4o-mini', 0.65]],
    tokens: { in: [400, 3200], out: [120, 900] },
    monthEndShareOfCap: 0.78,
  },
  {
    name: 'support-agent',
    provider: 'anthropic',
    env: 'production',
    features: ['ticket-triage', 'reply-draft'],
    weight: 0.24,
    models: [['claude-3-5-sonnet-20241022', 0.7], ['claude-3-5-haiku-20241022', 0.3]],
    tokens: { in: [1200, 6000], out: [200, 1200] },
    monthEndShareOfCap: 0.86,
  },
  {
    name: 'analytics-pipeline',
    provider: 'openai',
    env: 'production',
    features: ['summarize', 'classify'],
    weight: 0.22,
    models: [['gpt-4o-mini', 0.8], ['gpt-4o', 0.2]],
    tokens: { in: [2000, 9000], out: [60, 400] },
    monthEndShareOfCap: 1.12,
  },
  {
    name: 'staging',
    provider: 'gemini',
    env: 'staging',
    features: ['chat', 'summarize'],
    weight: 0.12,
    models: [['gemini-1.5-flash', 0.75], ['gemini-1.5-pro', 0.25]],
    tokens: { in: [300, 2500], out: [80, 700] },
    monthEndShareOfCap: null,
  },
]

// End customers (X-TL-User-Id). Power-law weights so a few dominate spend.
const CUSTOMERS = [
  'acct_northwind', 'acct_lumen_health', 'acct_kestrel', 'acct_orbital_ai',
  'acct_fieldnote', 'acct_brightpath', 'acct_harbor_labs', 'acct_cinder',
  'acct_mosaic', 'acct_tallgrass', 'acct_parallax', 'acct_quillstack',
].map((id, i) => ({ id, weight: 1 / (i + 1) ** 1.1 }))

const TEAMMATES = [
  { name: 'Maya Chen', local: 'maya', role: 'member' },
  { name: 'Jonas Weber', local: 'jonas', role: 'member' },
  { name: 'Ana Ruiz', local: 'ana', role: 'viewer' },
] as const

// ─── Deterministic RNG (same data every run) ────────────────────────────────

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = mulberry32(20261105)
const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
const int = (lo: number, hi: number) => Math.round(between(lo, hi))
function pickWeighted<T>(items: Array<{ value: T; weight: number }>): T {
  const total = items.reduce((s, i) => s + i.weight, 0)
  let r = rand() * total
  for (const i of items) {
    r -= i.weight
    if (r <= 0) return i.value
  }
  return items[items.length - 1]!.value
}

function monthKey(d = new Date()): string {
  return d.toISOString().slice(0, 7).replace('-', '')
}

// ─── Args ───────────────────────────────────────────────────────────────────

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const email = arg('email')
const clearOnly = process.argv.includes('--clear')
if (!email) {
  console.error('Usage: seedDemo.ts --email <account email> [--clear]')
  process.exit(1)
}

// ─── Resolve workspace ──────────────────────────────────────────────────────

const [owner] = await db.select().from(users).where(eq(users.email, email.toLowerCase()))
if (!owner) {
  console.error(`No user with email ${email}. Sign up in the app first.`)
  process.exit(1)
}
const [membership] = await db
  .select({ workspace: workspaces })
  .from(workspace_members)
  .innerJoin(workspaces, eq(workspace_members.workspace_id, workspaces.id))
  .where(eq(workspace_members.user_id, owner.id))
  .orderBy(asc(workspace_members.created_at))
  .limit(1)
const workspace = membership?.workspace
if (!workspace) {
  console.error(`User ${email} has no workspace.`)
  process.exit(1)
}
const wsId = workspace.id
console.log(`Workspace: ${workspace.name} (${wsId})`)

// ─── Clear previous demo rows ───────────────────────────────────────────────

const oldKeys = await db
  .select({ id: virtual_keys.id })
  .from(virtual_keys)
  .where(
    and(
      eq(virtual_keys.workspace_id, wsId),
      inArray(
        virtual_keys.name,
        DEMO_KEYS.map((k) => k.name),
      ),
    ),
  )
const month = monthKey()
await dragonflyClient.connect()

// Subtract only the demo share of this month's workspace counter, so real
// gateway traffic already counted there survives a re-seed.
const prevDemoMtd = await clickhouseClient
  .query({
    query: `SELECT sum(cost_usd) AS s FROM request_logs
            WHERE workspace_id = {ws: String} AND startsWith(request_id, {p: String})
              AND created_at >= toStartOfMonth(now())`,
    query_params: { ws: wsId, p: REQUEST_PREFIX },
    format: 'JSONEachRow',
  })
  .then((r) => r.json<{ s: string | number }>())
  .then((r) => Number(r[0]?.s ?? 0))
if (prevDemoMtd > 0) {
  await dragonflyClient.incrbyfloat(`spend:ws:${month}:${wsId}`, -prevDemoMtd)
}

if (oldKeys.length > 0) {
  await dragonflyClient.del(
    ...oldKeys.flatMap((k) => [`spend:key:${month}:${k.id}`, `vk:${k.id}`]),
  )
  await db.delete(virtual_keys).where(
    inArray(
      virtual_keys.id,
      oldKeys.map((k) => k.id),
    ),
  )
}
await clickhouseClient.command({
  query: `ALTER TABLE request_logs DELETE WHERE workspace_id = {ws: String} AND startsWith(request_id, {p: String})`,
  query_params: { ws: wsId, p: REQUEST_PREFIX },
  clickhouse_settings: { mutations_sync: '1' },
})
await db
  .delete(alert_configs)
  .where(and(eq(alert_configs.workspace_id, wsId), like(alert_configs.channel, `%${DEMO_DOMAIN}%`)))
await db
  .delete(workspace_invites)
  .where(and(eq(workspace_invites.workspace_id, wsId), like(workspace_invites.email, `%@${DEMO_DOMAIN}`)))
const demoUsers = await db.select({ id: users.id }).from(users).where(like(users.email, `%@${DEMO_DOMAIN}`))
if (demoUsers.length > 0) {
  await db.delete(workspace_members).where(
    and(
      eq(workspace_members.workspace_id, wsId),
      inArray(
        workspace_members.user_id,
        demoUsers.map((u) => u.id),
      ),
    ),
  )
}
await dragonflyClient.del(`wscap:${wsId}`)

if (clearOnly) {
  await db.update(workspaces).set({ budget_cap: null }).where(eq(workspaces.id, wsId))
  console.log('Cleared demo data (workspace cap reset to none).')
  await shutdown()
}

// ─── Virtual keys ───────────────────────────────────────────────────────────

const encrypted = encrypt(PLACEHOLDER_SECRET)
const keyRows = await db
  .insert(virtual_keys)
  .values(
    DEMO_KEYS.map((k, i) => ({
      workspace_id: wsId,
      name: k.name,
      provider: k.provider,
      encrypted_key: encrypted,
      budget_cap: null,
      created_at: new Date(Date.now() - (DAYS + 5 - i * 9) * 86_400_000),
    })),
  )
  .returning()
const keyIdByName = new Map(keyRows.map((r) => [r.name, r.id]))

// ─── Request logs ───────────────────────────────────────────────────────────

const now = new Date()
const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
const rows: RequestLogRow[] = []
const mtdByKey = new Map<string, number>()
// Trailing 30 days per key: the basis for caps, so they look right on any day
// of the month (month-to-date spend is near zero in the first days).
const TRAILING_DAYS = 30
const trailingStart = new Date(now.getTime() - TRAILING_DAYS * 86_400_000)
const trailingByKey = new Map<string, number>()

for (let d = DAYS - 1; d >= 0; d--) {
  const day = new Date(now)
  day.setUTCHours(0, 0, 0, 0)
  day.setUTCDate(day.getUTCDate() - d)
  const weekday = day.getUTCDay()
  const weekend = weekday === 0 || weekday === 6
  // Gentle growth over the window, quieter weekends, ±15% noise.
  const growth = 1 + ((DAYS - d) / DAYS) * 0.9
  let volume = Math.round(460 * growth * (weekend ? 0.45 : 1) * between(0.85, 1.15))
  // Today is only partly over.
  if (d === 0) volume = Math.round(volume * Math.min(1, (now.getUTCHours() + 1) / 24))

  for (let n = 0; n < volume; n++) {
    const key = pickWeighted(DEMO_KEYS.map((k) => ({ value: k, weight: k.weight })))
    const model = pickWeighted(key.models.map(([m, w]) => ({ value: m, weight: w })))
    const price = PRICES[model]!
    // Business-hours skew.
    const hour = Math.min(23, Math.max(0, Math.round(between(0, 1) < 0.75 ? between(8, 19) : between(0, 23))))
    const ts = new Date(day)
    ts.setUTCHours(hour, int(0, 59), int(0, 59), int(0, 999))
    if (ts > now) continue

    const roll = rand()
    const status = roll < 0.015 ? 429 : roll < 0.02 ? 502 : roll < 0.023 ? 400 : 200
    const ok = status === 200
    const tokensIn = ok || status === 502 ? Math.round(int(...key.tokens.in) * TOKEN_SCALE) : 0
    const tokensOut = ok ? Math.round(int(...key.tokens.out) * TOKEN_SCALE) : 0
    const cost = ok ? (tokensIn * price.in + tokensOut * price.out) / 1_000_000 : 0
    const latency = status === 429 ? int(3, 12) : status === 400 ? int(20, 60) : int(...price.latency)
    const keyId = keyIdByName.get(key.name)!

    rows.push({
      request_id: `${REQUEST_PREFIX}${randomBytes(8).toString('hex')}`,
      workspace_id: wsId,
      virtual_key_id: hashVirtualKeyId(keyId),
      provider: key.provider,
      model,
      env_tag: key.env,
      feature_tag: key.features[int(0, key.features.length - 1)]!,
      user_id_tag:
        key.env === 'staging' || rand() < 0.08
          ? ''
          : pickWeighted(CUSTOMERS.map((c) => ({ value: c.id, weight: c.weight }))),
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_usd: Number(cost.toFixed(6)),
      latency_ms: latency,
      status_code: status,
      created_at: toClickhouseDateTime64(ts),
    })
    if (ts >= monthStart) mtdByKey.set(keyId, (mtdByKey.get(keyId) ?? 0) + cost)
    if (ts >= trailingStart) trailingByKey.set(keyId, (trailingByKey.get(keyId) ?? 0) + cost)
  }
}

for (let i = 0; i < rows.length; i += 5000) {
  await clickhouseClient.insert({
    table: 'request_logs',
    values: rows.slice(i, i + 5000),
    format: 'JSONEachRow',
  })
}

// ─── Caps + month-to-date spend counters ────────────────────────────────────
// Counters must agree with the logs above, or Budgets and Overview would disagree.

const ttl = 35 * 24 * 60 * 60
const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
/** Expected spend for the whole current month at the trailing 30 day rate. */
const expectedMonth = (trailing: number) => (trailing / TRAILING_DAYS) * daysInMonth
/** Round like a person would set a cap, but finely enough to keep the target share. */
const roundCap = (raw: number) => (raw < 100 ? Math.max(1, Math.round(raw)) : Math.round(raw / 5) * 5)
// A cap the gateway enforced can never sit below what was already spent.
const HEADROOM = 0.97

let wsMtd = 0
let wsExpected = 0
for (const k of DEMO_KEYS) {
  const id = keyIdByName.get(k.name)!
  const spend = mtdByKey.get(id) ?? 0
  const expected = expectedMonth(trailingByKey.get(id) ?? 0)
  wsMtd += spend
  wsExpected += expected
  await dragonflyClient.set(`spend:key:${month}:${id}`, spend.toFixed(6), 'EX', ttl)
  if (k.monthEndShareOfCap != null) {
    const cap = roundCap(Math.max(expected / k.monthEndShareOfCap, spend / HEADROOM))
    await db.update(virtual_keys).set({ budget_cap: cap.toFixed(4) }).where(eq(virtual_keys.id, id))
  }
}
await dragonflyClient.incrbyfloat(`spend:ws:${month}:${wsId}`, wsMtd)
await dragonflyClient.expire(`spend:ws:${month}:${wsId}`, ttl)
// Workspace runs slightly ahead of its cap, so pacing and forecast have a story to tell.
const WS_MONTH_END_SHARE_OF_CAP = 1.04
const wsCap = Math.max(50, Math.round(Math.max(wsExpected / WS_MONTH_END_SHARE_OF_CAP, wsMtd / HEADROOM) / 10) * 10)
await db.update(workspaces).set({ budget_cap: wsCap.toFixed(4) }).where(eq(workspaces.id, wsId))

// ─── Alerts, teammates, invite ──────────────────────────────────────────────

await db.insert(alert_configs).values([
  // .test is a reserved TLD — this address can never receive mail.
  { workspace_id: wsId, channel: `alerts@${DEMO_DOMAIN}`, threshold_pct: 80, cooldown_min: 60, is_active: true },
  // Inactive so the worker never attempts an outbound webhook call.
  { workspace_id: wsId, channel: `https://hooks.${DEMO_DOMAIN}/tokenlens`, threshold_pct: 95, cooldown_min: 240, is_active: false },
])

for (const [i, t] of TEAMMATES.entries()) {
  const tEmail = `${t.local}@${DEMO_DOMAIN}`
  const [u] = await db
    .insert(users)
    .values({ email: tEmail, name: t.name })
    .onConflictDoUpdate({ target: users.email, set: { name: t.name } })
    .returning()
  await db.insert(workspace_members).values({
    workspace_id: wsId,
    user_id: u!.id,
    role: t.role,
    created_at: new Date(Date.now() - (60 - i * 17) * 86_400_000),
  })
}

await db.insert(workspace_invites).values({
  workspace_id: wsId,
  email: `devon@${DEMO_DOMAIN}`,
  role: 'member',
  token: randomBytes(24).toString('hex'),
  expires_at: new Date(Date.now() + 5 * 86_400_000),
})

const total = rows.reduce((s, r) => s + r.cost_usd, 0)
console.log(
  [
    `Seeded ${rows.length.toLocaleString()} requests over ${DAYS} days ($${total.toFixed(2)} total).`,
    `${DEMO_KEYS.length} virtual keys, month-to-date $${wsMtd.toFixed(2)}, workspace cap $${wsCap}.`,
    `${TEAMMATES.length} teammates, 1 pending invite, 2 alert rules.`,
    `Remove with: --email ${email} --clear`,
  ].join('\n'),
)
await shutdown()

async function shutdown(): Promise<never> {
  await clickhouseClient.close()
  dragonflyClient.disconnect()
  process.exit(0)
}
