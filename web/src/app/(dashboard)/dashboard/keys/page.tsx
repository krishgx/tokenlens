'use client'

import { Fragment, useMemo, useState } from 'react'
import { IconAdjustmentsDollar, IconCheck, IconCopy, IconPlus, IconTrash } from '@tabler/icons-react'
import { trpc } from '../../../../trpc/client.ts'
import { useWorkspace } from '../../../../providers/WorkspaceProvider.tsx'
import { providerName } from '../../../../features/cost-dashboard/overview/OverviewPage.tsx'
import {
  Empty,
  Meter,
  Section,
  SectionError,
  Skel,
  StatStrip,
  StatStripSkeleton,
  type StatItem,
} from '../../../../components/ledger/primitives.tsx'
import { int, money, monthInfo, pct, utcDate } from '../../../../components/ledger/format.ts'
import { gatewayBaseUrl } from '../../../../lib/gatewayUrl.ts'
import { trpcErrorMessage } from '../../../../lib/trpcErrorMessage.ts'
import { maskVirtualKeyToken, toVirtualKeyToken } from '../../../../lib/virtualKeyToken.ts'
import {
  CapDrawer,
  CapStatus,
  ConfirmStrip,
  DrawerFoot,
  Field,
  FormDrawer,
  MoneyInput,
  Notice,
  TickNote,
  capColor,
  capState,
  inputStyle,
  todayTick,
} from '../_components/ledgerKit.tsx'

type Provider = 'openai' | 'anthropic' | 'gemini'

const KEY_COLS = 'minmax(0, 1.3fr) 0.8fr 0.8fr minmax(200px, 1.7fr) 1.1fr 76px'

function createdOn(d: Date | string | null): string {
  if (!d) return 'Unknown'
  return utcDate(d)
}

// A model each provider serves, so the example request works as pasted.
const EXAMPLE_MODEL: Record<Provider, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-20241022',
  gemini: 'gemini-2.0-flash',
}

function curlExample(token: string, provider: Provider): string {
  const body = JSON.stringify({ model: EXAMPLE_MODEL[provider], messages: [{ role: 'user', content: 'Hello' }] })
  return `curl ${gatewayBaseUrl()}/chat/completions \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -d '${body}'`
}

export default function KeysPage() {
  const { workspace } = useWorkspace()
  const utils = trpc.useUtils()
  const month = useMemo(() => monthInfo(), [])

  const keysQ = trpc.virtualKey.list.useQuery()
  const statusQ = trpc.budget.getKeyBudgetStatus.useQuery()
  const mtdQ = trpc.cost.getDailySpend.useQuery({ days: month.dayOfMonth })

  const [creating, setCreating] = useState(false)
  const [capKeyId, setCapKeyId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const refresh = () => {
    void utils.virtualKey.list.invalidate()
    void utils.budget.getKeyBudgetStatus.invalidate()
  }

  const deleteMutation = trpc.virtualKey.delete.useMutation({
    onSuccess: () => {
      refresh()
      setConfirmId(null)
    },
  })
  const capMutation = trpc.virtualKey.updateBudget.useMutation({
    onSuccess: () => {
      refresh()
      setCapKeyId(null)
    },
  })

  const keys = keysQ.data ?? []
  const statuses = statusQ.data ?? []
  const statusById = useMemo(() => new Map(statuses.map((s) => [s.keyId, s])), [statuses])
  const tick = todayTick(month)

  const mtd = useMemo(() => {
    const inMonth = new Set(month.dates)
    return (mtdQ.data ?? []).filter((r) => inMonth.has(r.day)).reduce((a, r) => a + r.totalCost, 0)
  }, [mtdQ.data, month])

  const figures: StatItem[] = useMemo(() => {
    const states = statuses.map((s) => capState(s.spend, s.cap, s.percentage, month))
    const blocked = states.filter((s) => s.kind === 'blocked').length
    const near = states.filter((s) => s.kind !== 'ok').length
    const capped = statuses.length
    return [
      { label: 'Active keys', value: int(keys.length) },
      {
        label: 'Keys with a cap',
        value: int(capped),
        delta: { value: keys.length ? `${pct((capped / keys.length) * 100, 0)} of keys` : 'no keys yet', tone: 'muted' },
      },
      {
        label: 'At or near cap',
        value: int(near),
        delta: blocked
          ? { value: `${int(blocked)} blocking requests`, tone: 'bad' }
          : { value: near ? 'projected to hit cap this month' : 'none projected to hit cap', tone: 'muted' },
      },
      {
        label: 'Spend this month',
        value: mtdQ.isError ? 'Unavailable' : money(mtd),
        delta: { value: `${month.label} 1 to ${month.dayOfMonth}, all keys`, tone: 'muted' },
      },
    ]
  }, [keys.length, statuses, month, mtd, mtdQ.isError])

  const capKey = keys.find((k) => k.id === capKeyId)

  return (
    <div className="lg">
      <header className="lg-head">
        <div>
          <h1>Virtual keys</h1>
          <div className="lg-head-sub">
            <span>{workspace.name}</span>
            <span aria-hidden>·</span>
            <span>Your app sends these to the gateway. Provider keys stay encrypted on our side.</span>
          </div>
        </div>
        <div className="lg-head-actions">
          <button type="button" className="lg-btn" data-variant="primary" onClick={() => setCreating(true)}>
            <IconPlus size={14} stroke={2} aria-hidden />
            Create key
          </button>
        </div>
      </header>

      <Section title={`${month.label} so far`} meta="caps reset on the 1st, UTC" soft>
        {keysQ.isLoading || statusQ.isLoading ? (
          <StatStripSkeleton labels={['Active keys', 'Keys with a cap', 'At or near cap', 'Spend this month']} />
        ) : keysQ.isError || statusQ.isError ? (
          <SectionError
            detail="The key list or budget counters could not be read. The gateway keeps enforcing caps."
            onRetry={() => {
              void keysQ.refetch()
              void statusQ.refetch()
            }}
          />
        ) : (
          <StatStrip items={figures} />
        )}
      </Section>

      <Section title="Keys" count={keysQ.isSuccess ? keys.length : undefined} meta="cap usage is month to date">
        {keysQ.isError ? (
          <SectionError
            detail="The key list could not be loaded. Existing keys keep working in the gateway."
            onRetry={() => void keysQ.refetch()}
          />
        ) : keysQ.isLoading ? (
          <div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="lg-row" style={{ height: 60, display: 'flex', alignItems: 'center' }}>
                <Skel h={12} />
              </div>
            ))}
          </div>
        ) : keys.length === 0 ? (
          <Empty
            title="No virtual keys yet"
            action={
              <button type="button" className="lg-btn" data-variant="primary" onClick={() => setCreating(true)}>
                <IconPlus size={14} stroke={2} aria-hidden />
                Create your first key
              </button>
            }
          >
            A virtual key wraps one provider key with its own monthly cap. Your app sends it as the bearer token in place of
            the provider key.
          </Empty>
        ) : (
          <>
            <div className="lg-scroll">
              <div style={{ minWidth: 860 }}>
                <div
                  className="lg-th"
                  style={{ display: 'grid', gridTemplateColumns: KEY_COLS, gap: 16, height: 36, alignItems: 'center' }}
                >
                  <span>Name</span>
                  <span>Provider</span>
                  <span>Created</span>
                  <span>Cap usage this month</span>
                  <span>Status</span>
                  <span className="lg-r">
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
                      Actions
                    </span>
                  </span>
                </div>
                {keys.map((k) => {
                  const s = statusById.get(k.id)
                  const state = s ? capState(s.spend, s.cap, s.percentage, month) : null
                  const color = state ? capColor(state.kind) : 'var(--t2)'
                  return (
                    <Fragment key={k.id}>
                      <div
                        className="lg-row"
                        style={{ display: 'grid', gridTemplateColumns: KEY_COLS, gap: 16, alignItems: 'center', minHeight: 60, fontSize: 13.5 }}
                      >
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                          <span className="lg-id lg-ellip" style={{ fontWeight: 500 }}>
                            {k.name}
                          </span>
                          <span className="lg-id lg-muted" style={{ fontSize: 12 }} aria-label="Key, shortened">
                            {maskVirtualKeyToken(k.id)}
                          </span>
                        </span>
                        <span className="lg-2">{providerName(k.provider)}</span>
                        <span className="lg-num lg-2">{createdOn(k.created_at)}</span>
                        <span>
                          {statusQ.isLoading ? (
                            <Skel h={10} />
                          ) : s ? (
                            <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <Meter pct={s.percentage} color={color} tick={tick} />
                                <span
                                  className="lg-num"
                                  style={{ width: 40, textAlign: 'right', flex: 'none', fontSize: 13, color: state?.kind === 'ok' ? 'var(--t1)' : color }}
                                >
                                  {Math.round(s.percentage)}%
                                </span>
                              </span>
                              <span className="lg-num lg-muted" style={{ fontSize: 12 }}>
                                {money(s.spend)} of {money(s.cap, 0)}
                              </span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="lg-btn"
                              style={{ height: 30, padding: '0 10px', fontSize: 13 }}
                              onClick={() => setCapKeyId(k.id)}
                            >
                              Set a cap
                            </button>
                          )}
                        </span>
                        <CapStatus state={state} />
                        <span style={{ display: 'flex', justifyContent: 'flex-end', gap: 2 }}>
                          <button
                            type="button"
                            className="lg-icon-btn"
                            aria-label={`Edit monthly cap for ${k.name}`}
                            title="Edit monthly cap"
                            onClick={() => setCapKeyId(k.id)}
                          >
                            <IconAdjustmentsDollar size={16} stroke={1.7} />
                          </button>
                          <button
                            type="button"
                            className="lg-icon-btn"
                            aria-label={`Delete ${k.name}`}
                            title="Delete key"
                            aria-expanded={confirmId === k.id}
                            onClick={() => {
                              deleteMutation.reset()
                              setConfirmId(confirmId === k.id ? null : k.id)
                            }}
                          >
                            <IconTrash size={16} stroke={1.7} />
                          </button>
                        </span>
                      </div>
                      {confirmId === k.id && (
                        <ConfirmStrip
                          text={
                            <>
                              Delete <span className="lg-id">{k.name}</span>? Requests using this key start failing
                              immediately. This cannot be undone.
                            </>
                          }
                          confirmLabel="Delete key"
                          pendingLabel="Deleting…"
                          pending={deleteMutation.isPending}
                          error={deleteMutation.error ? trpcErrorMessage(deleteMutation.error, 'Key not deleted. Try again.') : null}
                          onCancel={() => setConfirmId(null)}
                          onConfirm={() => deleteMutation.mutate({ id: k.id })}
                        />
                      )}
                    </Fragment>
                  )
                })}
              </div>
            </div>
            {statusQ.isError ? (
              <p className="lg-muted" style={{ margin: '10px 0 0', fontSize: 12.5 }}>
                Cap usage could not be loaded.{' '}
                <button
                  type="button"
                  onClick={() => void statusQ.refetch()}
                  style={{ border: 0, padding: 0, background: 'none', font: 'inherit', color: 'var(--t1)', textDecoration: 'underline', cursor: 'pointer' }}
                >
                  Try again
                </button>
              </p>
            ) : statuses.length > 0 ? (
              <TickNote month={month} />
            ) : null}
          </>
        )}
      </Section>

      {creating && <CreateKeyDrawer onClose={() => setCreating(false)} onCreated={refresh} />}

      {capKey && (
        <CapDrawer
          eyebrow="Monthly cap"
          title={capKey.name}
          current={capKey.budget_cap != null ? Number(capKey.budget_cap) : null}
          spend={statusById.get(capKey.id)?.spend}
          explain="Requests that would cross this get HTTP 429 before they reach the provider."
          pending={capMutation.isPending}
          error={capMutation.error ? trpcErrorMessage(capMutation.error, 'Cap not saved. Try again.') : null}
          onSave={(cap) => capMutation.mutate({ id: capKey.id, budgetCap: cap })}
          onClose={() => {
            setCapKeyId(null)
            capMutation.reset()
          }}
        />
      )}
    </div>
  )
}

// ── Create key ───────────────────────────────────────────────────────

function CreateKeyDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('')
  const [provider, setProvider] = useState<Provider>('openai')
  const [realApiKey, setRealApiKey] = useState('')
  const [budgetCap, setBudgetCap] = useState('')
  const [created, setCreated] = useState<{ token: string; name: string; provider: Provider } | null>(null)
  const [copied, setCopied] = useState(false)

  const createMutation = trpc.virtualKey.create.useMutation({
    onSuccess: (key) => {
      // The full key is held in component state only, and dropped when the drawer closes.
      setCreated({ token: toVirtualKeyToken(key.id), name: key.name, provider })
      setRealApiKey('')
      onCreated()
    },
  })

  async function copy() {
    if (!created) return
    await navigator.clipboard.writeText(created.token)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  if (created) {
    return (
      <FormDrawer eyebrow="Key created" title="Copy your key now" onClose={onClose}>
        <div className="lg-drawer-sec" style={{ gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--t2)' }}>
            This is the only time the full key for <span className="lg-id" style={{ color: 'var(--t1)' }}>{created.name}</span> is
            shown. Store it in your secrets manager, then send it to the gateway as a bearer token.
          </p>
          <pre className="lg-code" style={{ color: 'var(--t1)', wordBreak: 'break-all' }} aria-label="Your new virtual key">
            {created.token}
          </pre>
          <div>
            <button type="button" className="lg-btn" onClick={() => void copy()}>
              {copied ? <IconCheck size={14} stroke={2} aria-hidden /> : <IconCopy size={14} stroke={1.8} aria-hidden />}
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
              {copied ? 'Key copied to clipboard' : ''}
            </span>
          </div>
        </div>
        <div className="lg-drawer-sec" style={{ borderBottom: 0 }}>
          <span style={{ fontSize: 13, fontWeight: 500 }}>Use it</span>
          <pre className="lg-code" style={{ overflowWrap: 'anywhere' }}>
            {curlExample(created.token, created.provider)}
          </pre>
        </div>
        <DrawerFoot>
          <button type="button" className="lg-btn" data-variant="primary" onClick={onClose}>
            Done
          </button>
        </DrawerFoot>
      </FormDrawer>
    )
  }

  return (
    <FormDrawer eyebrow="Virtual keys" title="Create key" onClose={onClose}>
      <form
        style={{ display: 'flex', flexDirection: 'column', flex: 1 }}
        onSubmit={(e) => {
          e.preventDefault()
          createMutation.mutate({
            name: name.trim(),
            provider,
            realApiKey,
            budgetCap: budgetCap !== '' ? Number(budgetCap) : undefined,
          })
        }}
      >
        <div className="lg-drawer-sec" style={{ gap: 18, borderBottom: 0 }}>
          {createMutation.error && <Notice>{trpcErrorMessage(createMutation.error, 'Key not created. Try again.')}</Notice>}
          <Field id="vk-name" label="Name" hint="Shown in logs and alerts. Use the service or environment name.">
            <input
              id="vk-name"
              required
              maxLength={100}
              autoFocus
              autoComplete="off"
              className="lg-id"
              style={inputStyle}
              placeholder="prod-chat"
              value={name}
              aria-describedby="vk-name-hint"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field id="vk-provider" label="Provider">
            <select
              id="vk-provider"
              style={inputStyle}
              value={provider}
              onChange={(e) => setProvider(e.target.value as Provider)}
            >
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </Field>
          <Field id="vk-secret" label="Provider API key" hint="Encrypted with AES-256-GCM before it is stored. Never logged.">
            <input
              id="vk-secret"
              required
              type="password"
              autoComplete="off"
              maxLength={500}
              className="lg-id"
              style={inputStyle}
              placeholder="sk-…"
              value={realApiKey}
              aria-describedby="vk-secret-hint"
              onChange={(e) => setRealApiKey(e.target.value)}
            />
          </Field>
          <Field
            id="vk-cap"
            label="Monthly cap"
            optional
            hint="Requests that would cross this get HTTP 429 before they reach the provider. Leave blank for no cap."
          >
            <MoneyInput id="vk-cap" value={budgetCap} onChange={setBudgetCap} placeholder="500.00" />
          </Field>
        </div>
        <DrawerFoot>
          <button type="button" className="lg-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="lg-btn"
            data-variant="primary"
            disabled={createMutation.isPending || !name.trim() || !realApiKey}
          >
            {createMutation.isPending ? 'Creating…' : 'Create key'}
          </button>
        </DrawerFoot>
      </form>
    </FormDrawer>
  )
}
