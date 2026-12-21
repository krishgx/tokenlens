'use client'

import { useMemo } from 'react'
import Link from 'next/link'
import { useQueryState, parseAsInteger } from 'nuqs'
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClockHour4,
  IconDownload,
  IconTrendingUp,
} from '@tabler/icons-react'
import { trpc } from '../../../trpc/client.ts'
import { gatewayBaseUrl } from '../../../lib/gatewayUrl.ts'
import { VIRTUAL_KEY_PLACEHOLDER } from '../../../lib/virtualKeyToken.ts'
import { useWorkspace } from '../../../providers/WorkspaceProvider.tsx'
import { Segmented } from '../../../components/ui/Segmented.tsx'
import { BurnChart, type Projection } from '../../../components/ledger/BurnChart.tsx'
import { StackedDaily, type StackSeries } from '../../../components/ledger/StackedDaily.tsx'
import {
  Empty,
  Meter,
  Section,
  SectionError,
  Skel,
  StatStrip,
  StatStripSkeleton,
  type StatItem,
} from '../../../components/ledger/primitives.tsx'
import {
  change,
  int,
  lastDays,
  money,
  moneyAuto,
  monthInfo,
  ms,
  pct,
  shortDay,
  signedPct,
  utcIso,
  type MonthInfo,
} from '../../../components/ledger/format.ts'

const RANGES = [
  { label: '7d', value: 7 },
  { label: '30d', value: 30 },
  { label: '90d', value: 90 },
] as const

const SERIES_COLORS = ['var(--m1)', 'var(--m2)', 'var(--m3)'] as const
// A key is worth surfacing once it crosses this share of its cap.
const KEY_ALERT_PCT = 75
// Week-over-week spend moves smaller than this are noise, not news.
const SPEND_ALERT_DELTA = 0.15

type Alert = { id: string; tone: 'bad' | 'warn' | 'info'; text: string; meta?: string; href: string; action: string }

export function OverviewPage() {
  const { workspace } = useWorkspace()
  const [days, setDays] = useQueryState('days', parseAsInteger.withDefault(30))
  const month = useMemo(() => monthInfo(), [])

  const statsQ = trpc.cost.getSummaryStats.useQuery({ days })
  const dailyQ = trpc.cost.getDailySpend.useQuery({ days })
  const byModelQ = trpc.cost.getDailySpendByModel.useQuery({ days })
  const modelsQ = trpc.cost.getTopModels.useQuery({ days })
  const customersQ = trpc.cost.getPerCustomerCost.useQuery({ days })
  const mtdQ = trpc.cost.getDailySpend.useQuery({ days: month.dayOfMonth })
  const keysQ = trpc.budget.getKeyBudgetStatus.useQuery()
  const wsQ = trpc.budget.getWorkspaceBudgetStatus.useQuery()

  const stats = statsQ.data
  const dates = useMemo(() => lastDays(days), [days])
  const dailyMap = useMemo(() => new Map((dailyQ.data ?? []).map((r) => [r.day, r])), [dailyQ.data])

  // ── Month to date ────────────────────────────────────────────────
  const mtdDaily = useMemo(() => {
    const map = new Map((mtdQ.data ?? []).map((r) => [r.day, r.totalCost]))
    return month.dates.slice(0, month.dayOfMonth).map((d) => map.get(d) ?? 0)
  }, [mtdQ.data, month])
  const projection = useMemo(() => project(mtdDaily, month), [mtdDaily, month])
  const mtd = mtdDaily.reduce((a, b) => a + b, 0)
  const cap = wsQ.data?.cap ?? null

  // ── Daily spend split by model ───────────────────────────────────
  const { series, stackDays } = useMemo(() => {
    const rows = byModelQ.data ?? []
    const totals = new Map<string, number>()
    for (const r of rows) totals.set(r.model, (totals.get(r.model) ?? 0) + r.totalCost)
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1])
    const named = ranked.slice(0, 2).map(([m]) => m)
    const rest = ranked.slice(2)
    const s: (StackSeries & { total: number })[] = named.map((m, i) => ({
      key: m,
      label: m,
      color: SERIES_COLORS[i] ?? 'var(--m3)',
      total: totals.get(m) ?? 0,
    }))
    if (rest.length) {
      s.push({
        key: '__others',
        label: rest.length === 1 ? (rest[0]?.[0] ?? 'Other') : `${rest.length} other models`,
        color: 'var(--m3)',
        total: rest.reduce((a, [, v]) => a + v, 0),
      })
    }
    const byDay = new Map<string, number[]>()
    for (const r of rows) {
      const parts = byDay.get(r.day) ?? new Array(s.length).fill(0)
      const idx = named.indexOf(r.model)
      const slot = idx >= 0 ? idx : s.length - 1
      parts[slot] = (parts[slot] ?? 0) + r.totalCost
      byDay.set(r.day, parts)
    }
    return {
      series: s,
      stackDays: dates.map((day) => ({ day, parts: byDay.get(day) ?? new Array(s.length).fill(0) })),
    }
  }, [byModelQ.data, dates])

  const modelColor = (model: string) => {
    const i = series.findIndex((s) => s.key === model)
    return (i >= 0 && i < 2 ? SERIES_COLORS[i] : undefined) ?? 'var(--m3)'
  }

  // ── Alerts: only conditions that are true right now ─────────────
  const alerts = useMemo(() => {
    const out: Alert[] = []
    const keys = [...(keysQ.data ?? [])].sort((a, b) => b.percentage - a.percentage)
    for (const k of keys.filter((k) => k.percentage >= 100).slice(0, 2)) {
      out.push({
        id: `cap-${k.keyId}`,
        tone: 'bad',
        text: `${k.keyName} reached its ${money(k.cap, 0)} monthly cap. New requests on this key are blocked.`,
        meta: `${money(k.spend)} spent`,
        href: `/dashboard/budget?key=${encodeURIComponent(k.keyId)}`,
        action: 'Raise cap',
      })
    }
    for (const k of keys.filter((k) => k.percentage >= KEY_ALERT_PCT && k.percentage < 100).slice(0, 2)) {
      const hit = capDate(k.spend, k.cap, month)
      out.push({
        id: `near-${k.keyId}`,
        tone: 'warn',
        text: `${k.keyName} is at ${Math.round(k.percentage)}% of its ${money(k.cap, 0)} cap with ${month.daysInMonth - month.dayOfMonth} days left.`,
        meta: hit ? `hits cap ~${shortDay(hit)}` : 'on pace to stay under',
        href: `/dashboard/budget?key=${encodeURIComponent(k.keyId)}`,
        action: 'Review key',
      })
    }
    if (cap && projection.mid > cap) {
      out.push({
        id: 'ws-proj',
        tone: 'warn',
        text: `${month.label} is projected to pass the ${money(cap, 0)} workspace cap.`,
        meta: `projected ${money(projection.mid, 0)}`,
        href: '/dashboard/budget',
        action: 'Review budget',
      })
    }
    if (stats && stats.blockedCount > 0) {
      out.push({
        id: 'blocked',
        tone: 'bad',
        text: `${int(stats.blockedCount)} ${stats.blockedCount === 1 ? 'request was' : 'requests were'} blocked by a budget cap in the last ${days} days.`,
        meta: 'nothing billed',
        // Same window as the sentence, so the list shows the same count.
        href: `/dashboard/logs?status=blocked&days=${days}`,
        action: 'View requests',
      })
    }
    const week = weekOverWeek(dates, dailyMap, byModelQ.data ?? [])
    if (week && week.change >= SPEND_ALERT_DELTA) {
      out.push({
        id: 'wow',
        tone: 'info',
        text: `Daily spend is up ${signedPct(week.change)} on the prior 7 days.`,
        ...(week.driver ? { meta: `${week.driver.model} drives ${Math.round(week.driver.share * 100)}% of it` } : {}),
        href: '/dashboard/analytics',
        action: 'See what changed',
      })
    }
    return out
  }, [keysQ.data, cap, projection.mid, month, stats, days, dates, dailyMap, byModelQ.data])

  // ── Figures ──────────────────────────────────────────────────────
  const figures: StatItem[] = useMemo(() => {
    if (!stats) return []
    const p = stats.prior
    const series = dates.map((d) => dailyMap.get(d))
    const costSpark = series.map((r) => r?.totalCost ?? 0).slice(0, -1)
    const reqSpark = series.map((r) => r?.requestCount ?? 0).slice(0, -1)
    const cprSpark = series
      .slice(0, -1)
      .map((r) => (r && r.requestCount ? r.totalCost / r.requestCount : null))
      .filter((v): v is number => v != null)
    const cpr = stats.totalRequests ? stats.totalCost / stats.totalRequests : 0
    const priorCpr = p.totalRequests ? p.totalCost / p.totalRequests : 0
    const errRate = stats.totalRequests ? (stats.errorCount / stats.totalRequests) * 100 : 0
    const priorErr = p.totalRequests ? (p.errorCount / p.totalRequests) * 100 : null
    const rel = (c: number | null) =>
      c == null
        ? { value: 'no prior data', tone: 'muted' as const }
        : { value: signedPct(c), direction: c > 0 ? ('up' as const) : c < 0 ? ('down' as const) : null }
    const latDiff = p.totalRequests ? stats.p95LatencyMs - p.p95LatencyMs : null
    const errDiff = priorErr != null ? errRate - priorErr : null
    return [
      { label: 'Spend', value: money(stats.totalCost), delta: rel(change(stats.totalCost, p.totalCost)), spark: costSpark },
      { label: 'Requests', value: int(stats.totalRequests), delta: rel(change(stats.totalRequests, p.totalRequests)), spark: reqSpark },
      { label: 'Avg cost per request', value: moneyAuto(cpr), delta: rel(change(cpr, priorCpr)), spark: cprSpark },
      {
        label: 'p95 latency',
        value: ms(stats.p95LatencyMs),
        delta:
          latDiff == null
            ? { value: 'no prior data', tone: 'muted' }
            : {
                value: `${int(Math.abs(latDiff))} ms ${latDiff > 0 ? 'slower' : 'faster'}`,
                direction: latDiff > 0 ? 'up' : latDiff < 0 ? 'down' : null,
                tone: latDiff > 0 && p.p95LatencyMs > 0 && latDiff / p.p95LatencyMs > 0.05 ? 'bad' : 'neutral',
              },
      },
      {
        label: 'Error rate',
        value: pct(errRate, 2),
        delta:
          errDiff == null
            ? { value: 'no prior data', tone: 'muted' }
            : {
                value: `${Math.abs(errDiff).toFixed(2)} pts`,
                direction: errDiff > 0 ? 'up' : errDiff < 0 ? 'down' : null,
                tone: errDiff > 0.1 ? 'bad' : 'neutral',
              },
      },
    ]
  }, [stats, dates, dailyMap])

  const firstRun =
    statsQ.isSuccess && stats != null && stats.totalRequests === 0 && stats.prior.totalRequests === 0 && mtd === 0
  const updated = statsQ.dataUpdatedAt ? new Date(statsQ.dataUpdatedAt).toISOString().slice(11, 16) : null

  return (
    <div className="lg">
      <header className="lg-head">
        <div>
          <h1>Overview</h1>
          <div className="lg-head-sub">
            <span>{workspace.name}</span>
            {updated && (
              <>
                <span aria-hidden>·</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="lg-live-dot" />
                  Updated {updated} UTC
                </span>
              </>
            )}
          </div>
        </div>
        <div className="lg-head-actions">
          <Segmented options={RANGES} value={days} onChange={(v) => void setDays(v)} label="Date range" />
          <Link href="/dashboard/export" className="lg-btn">
            <IconDownload size={14} stroke={1.8} aria-hidden />
            Export
          </Link>
        </div>
      </header>

      {firstRun ? (
        <FirstRun />
      ) : (
        <>
          <MonthSection
            month={month}
            daily={mtdDaily}
            mtd={mtd}
            cap={cap}
            projection={projection}
            loading={mtdQ.isLoading || wsQ.isLoading}
            error={mtdQ.isError}
            onRetry={() => void mtdQ.refetch()}
          />

          <Section title="Needs attention" count={alerts.length || undefined} style={{ marginTop: -8 }}>
            {alerts.length === 0 && !statsQ.isLoading && !keysQ.isLoading ? (
              <div className="lg-alert lg-row" style={{ gridTemplateColumns: '20px minmax(0,1fr)' }}>
                <IconCircleCheck size={16} stroke={2} color="var(--t3)" aria-hidden />
                <span className="lg-alert-text lg-2">All clear. No keys near their cap and nothing blocked.</span>
              </div>
            ) : (
              alerts.map((a) => (
                <div key={a.id} className="lg-alert lg-row">
                  <AlertIcon tone={a.tone} />
                  <span className="lg-alert-text">{a.text}</span>
                  <span className="lg-alert-meta">{a.meta}</span>
                  <Link href={a.href}>{a.action}</Link>
                </div>
              ))
            )}
          </Section>

          <Section title={`Last ${days} days`} meta={`compared with the ${days} days before`} soft>
            {statsQ.isLoading ? (
              <StatStripSkeleton labels={['Spend', 'Requests', 'Avg cost per request', 'p95 latency', 'Error rate']} />
            ) : statsQ.isError ? (
              <SectionError onRetry={() => void statsQ.refetch()} />
            ) : (
              <StatStrip items={figures} />
            )}
          </Section>

          <div className="lg-cols">
            <Section
              title="Daily spend by model"
              meta={stats ? `${money(stats.totalCost)} total` : undefined}
              soft
              style={{ flex: '2 1 560px' }}
            >
              {byModelQ.isLoading ? (
                <div style={{ paddingTop: 20 }}>
                  <Skel h={260} />
                </div>
              ) : byModelQ.isError ? (
                <SectionError onRetry={() => void byModelQ.refetch()} />
              ) : series.length === 0 ? (
                <Empty title="No spend in this range">Pick a longer range, or send traffic through the gateway.</Empty>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 14 }}>
                  <div className="lg-legend">
                    {series.map((s) => (
                      <span key={s.key}>
                        <span className="lg-swatch" style={{ background: s.color }} />
                        <span className={s.key === '__others' ? undefined : 'lg-id'}>{s.label}</span>
                        <span className="lg-num lg-muted">{money(s.total, 0)}</span>
                      </span>
                    ))}
                    <span>
                      <span className="lg-key-line" style={{ background: 'var(--t1)' }} />
                      7-day average
                    </span>
                  </div>
                  <StackedDaily days={stackDays} series={series} label={`Daily spend by model, last ${days} days`} />
                </div>
              )}
            </Section>

            <Section
              title="Keys closest to cap"
              action={<Link className="lg-sec-link" href="/dashboard/keys">All keys</Link>}
              style={{ flex: '1 1 300px' }}
            >
              <KeyCaps keys={keysQ.data ?? []} month={month} loading={keysQ.isLoading} error={keysQ.isError} />
            </Section>
          </div>

          <div className="lg-cols">
            <Section
              title="Spend by model"
              action={<Link className="lg-sec-link" href="/dashboard/analytics">Cost breakdown</Link>}
              style={{ flex: '3 1 520px' }}
            >
              {modelsQ.isError ? (
                <SectionError onRetry={() => void modelsQ.refetch()} />
              ) : (
                <ModelTable rows={modelsQ.data ?? []} loading={modelsQ.isLoading} color={modelColor} />
              )}
            </Section>
            <Section
              title="Top customers"
              action={<Link className="lg-sec-link" href="/dashboard/customers">All customers</Link>}
              style={{ flex: '2 1 340px' }}
            >
              {customersQ.isError ? (
                <SectionError onRetry={() => void customersQ.refetch()} />
              ) : (
                <CustomerTable rows={customersQ.data ?? []} loading={customersQ.isLoading} />
              )}
            </Section>
          </div>

          <footer className="lg-muted" style={{ fontSize: 12.5, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            All amounts in USD at list price. Days are UTC. Customer tags come from the X-TL-User-Id header.
          </footer>
        </>
      )}
    </div>
  )
}

// ── Month section ────────────────────────────────────────────────────

function MonthSection({
  month,
  daily,
  mtd,
  cap,
  projection,
  loading,
  error,
  onRetry,
}: {
  month: MonthInfo
  daily: number[]
  mtd: number
  cap: number | null
  projection: Projection
  loading: boolean
  error: boolean
  onRetry: () => void
}) {
  const daysLeft = month.daysInMonth - month.dayOfMonth
  const remainingDays = daysLeft + (1 - month.todayElapsed)
  const elapsed = Math.max(1, month.dayOfMonth - 1 + month.todayElapsed)
  const onPace = cap == null || projection.mid <= cap
  return (
    <section
      aria-labelledby="mtd"
      className="lg-cols"
      style={{ padding: '28px 0 30px', borderTop: '1px solid var(--rule)', borderBottom: '1px solid var(--border)', gap: '32px 56px' }}
    >
      <div style={{ flex: '1 1 300px', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 id="mtd" style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
            {month.label} so far
          </h2>
          {loading ? (
            <Skel w={240} h={48} />
          ) : (
            <span style={{ fontSize: 48, fontWeight: 500, letterSpacing: '-0.04em', lineHeight: 1 }}>{money(mtd)}</span>
          )}
          <span className="lg-num lg-muted" style={{ fontSize: 14 }}>
            {cap != null ? (
              <>of {money(cap)} monthly cap</>
            ) : (
              <>
                No workspace cap set. <Link href="/dashboard/budget">Set one</Link>
              </>
            )}
          </span>
          {!loading && mtd > 0 && (
            <p style={{ margin: '6px 0 0', fontSize: 14, lineHeight: 1.5, color: 'var(--t2)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500, color: onPace ? 'var(--t1)' : 'var(--warn)' }}>
                <span className="lg-live-dot" style={{ background: onPace ? 'var(--accent)' : 'var(--warn)' }} />
                {onPace ? 'On pace.' : 'Ahead of pace.'}
              </span>{' '}
              {month.label} should close near <strong className="lg-num" style={{ fontWeight: 500, color: 'var(--t1)' }}>{money(projection.mid, 0)}</strong>
              , between <span className="lg-num" style={{ color: 'var(--t1)' }}>{money(projection.low, 0)}</span> and{' '}
              <span className="lg-num" style={{ color: 'var(--t1)' }}>{money(projection.high, 0)}</span>.
            </p>
          )}
        </div>
        <dl className="lg-dl lg-num">
          {cap != null && (
            <>
              <dt>Used</dt>
              <dd>{pct((mtd / cap) * 100)}</dd>
            </>
          )}
          <dt>Daily average</dt>
          <dd>{money(mtd / elapsed)}</dd>
          {cap != null && (
            <>
              <dt>Safe daily spend to cap</dt>
              <dd style={{ color: cap - mtd <= 0 ? 'var(--err)' : undefined }}>{money(Math.max(0, (cap - mtd) / remainingDays))}</dd>
            </>
          )}
          <dt>Days left</dt>
          <dd>{daysLeft}</dd>
        </dl>
      </div>
      <div style={{ flex: '999 1 460px', minWidth: 0 }}>
        {error ? (
          <SectionError onRetry={onRetry} />
        ) : loading ? (
          <Skel h={300} />
        ) : (
          <BurnChart daily={daily} dates={month.dates} cap={cap} projection={projection} />
        )}
      </div>
    </section>
  )
}

/** Run-rate projection with an 80% band from day-to-day variance. */
function project(daily: number[], month: MonthInfo): Projection {
  const mtd = daily.reduce((a, b) => a + b, 0)
  const complete = daily.slice(0, -1)
  const rate = complete.length
    ? complete.reduce((a, b) => a + b, 0) / complete.length
    : (daily[0] ?? 0) / Math.max(0.05, month.todayElapsed)
  const remaining = month.daysInMonth - month.dayOfMonth + (1 - month.todayElapsed)
  const today = daily[daily.length - 1] ?? 0
  const todayLeft = Math.max(0, rate - today) * 1
  const mid = mtd + todayLeft + rate * (month.daysInMonth - month.dayOfMonth)
  const mean = rate
  const variance = complete.length > 1 ? complete.reduce((a, v) => a + (v - mean) ** 2, 0) / (complete.length - 1) : (rate * 0.2) ** 2
  const spread = 1.28 * Math.sqrt(variance) * Math.sqrt(Math.max(0, remaining))
  return { mid, low: Math.max(mtd, mid - spread), high: mid + spread, ratePerDay: rate }
}

/** ISO date a key is expected to hit its cap this month, or null if it will not. */
function capDate(spend: number, cap: number, month: MonthInfo): string | null {
  const elapsed = Math.max(1, month.dayOfMonth - 1 + month.todayElapsed)
  const rate = spend / elapsed
  if (rate <= 0 || spend >= cap) return null
  const daysOut = (cap - spend) / rate
  const idx = Math.floor(month.dayOfMonth - 1 + month.todayElapsed + daysOut)
  return idx < month.daysInMonth ? (month.dates[idx] ?? null) : null
}

function weekOverWeek(
  dates: string[],
  daily: Map<string, { totalCost: number }>,
  byModel: Array<{ day: string; model: string; totalCost: number }>,
): { change: number; driver: { model: string; share: number } | null } | null {
  if (dates.length < 15) return null
  // Compare the last 7 complete days with the 7 before them.
  const recent = dates.slice(-8, -1)
  const prior = dates.slice(-15, -8)
  const sum = (ds: string[]) => ds.reduce((a, d) => a + (daily.get(d)?.totalCost ?? 0), 0)
  const r = sum(recent)
  const p = sum(prior)
  const c = change(r, p)
  if (c == null) return null
  const rs = new Set(recent)
  const ps = new Set(prior)
  const diff = new Map<string, number>()
  for (const row of byModel) {
    if (rs.has(row.day)) diff.set(row.model, (diff.get(row.model) ?? 0) + row.totalCost)
    if (ps.has(row.day)) diff.set(row.model, (diff.get(row.model) ?? 0) - row.totalCost)
  }
  const top = [...diff.entries()].sort((a, b) => b[1] - a[1])[0]
  const total = r - p
  return { change: c, driver: top && total > 0 && top[1] > 0 ? { model: top[0], share: Math.min(1, top[1] / total) } : null }
}

function AlertIcon({ tone }: { tone: Alert['tone'] }) {
  if (tone === 'bad') return <IconAlertTriangle size={16} stroke={2} color="var(--err)" aria-label="Critical" />
  if (tone === 'warn') return <IconClockHour4 size={16} stroke={2} color="var(--warn)" aria-label="Warning" />
  return <IconTrendingUp size={16} stroke={2} color="var(--t3)" aria-label="Info" />
}

// ── Keys, models, customers ──────────────────────────────────────────

function KeyCaps({
  keys,
  month,
  loading,
  error,
}: {
  keys: Array<{ keyId: string; keyName: string; spend: number; cap: number; percentage: number }>
  month: MonthInfo
  loading: boolean
  error: boolean
}) {
  if (error) return <SectionError />
  if (loading)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, paddingTop: 14 }}>
        {[0, 1, 2].map((i) => (
          <Skel key={i} h={38} />
        ))}
      </div>
    )
  const top = [...keys].sort((a, b) => b.percentage - a.percentage).slice(0, 5)
  if (top.length === 0)
    return (
      <Empty title="No key has a monthly cap" action={<Link href="/dashboard/keys">Set a cap on a key</Link>}>
        Caps block requests before the provider call once a key has spent its limit.
      </Empty>
    )
  const tick = ((month.dayOfMonth - 1 + month.todayElapsed) / month.daysInMonth) * 100
  return (
    <>
      {top.map((k) => {
        const at = k.percentage >= 100
        const hit = at ? null : capDate(k.spend, k.cap, month)
        const near = !at && hit != null
        const color = at ? 'var(--err)' : near ? 'var(--warn)' : 'var(--t2)'
        return (
          <div key={k.keyId} className="lg-row" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 2px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
              <span className="lg-id lg-ellip">{k.keyName}</span>
              <span className="lg-num" style={{ fontSize: 13, color: at || near ? color : 'var(--t1)', fontWeight: at || near ? 500 : 400 }}>
                {Math.round(k.percentage)}%
              </span>
            </div>
            <Meter pct={k.percentage} color={color} tick={tick} />
            <div className="lg-num lg-muted" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span>
                {money(k.spend)} of {money(k.cap, 0)}
              </span>
              <span>{at ? 'blocking new requests' : hit ? `hits cap ~${shortDay(hit)}` : 'on pace'}</span>
            </div>
          </div>
        )
      })}
      <p className="lg-muted" style={{ margin: '10px 0 0', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ width: 1.5, height: 12, background: 'var(--t1)', opacity: 0.45, borderRadius: 1 }} />
        Tick marks today, day {month.dayOfMonth} of {month.daysInMonth}
      </p>
    </>
  )
}

const MODEL_COLS = 'minmax(0, 1.6fr) 0.8fr 0.9fr 0.9fr 1.3fr'

function ModelTable({
  rows,
  loading,
  color,
}: {
  rows: Array<{ model: string; provider: string; totalCost: number; requestCount: number }>
  loading: boolean
  color: (model: string) => string
}) {
  const total = rows.reduce((a, r) => a + r.totalCost, 0)
  const top = rows[0]?.totalCost ?? 0
  return (
    <div className="lg-scroll">
      <div style={{ minWidth: 520 }}>
        <div className="lg-th" style={{ display: 'grid', gridTemplateColumns: MODEL_COLS, gap: 16, height: 36, alignItems: 'center' }}>
          <span>Model</span>
          <span>Provider</span>
          <span className="lg-r">Requests</span>
          <span className="lg-r">Spend</span>
          <span>Share of spend</span>
        </div>
        {loading &&
          [0, 1, 2, 3].map((i) => (
            <div key={i} className="lg-row" style={{ height: 44, display: 'flex', alignItems: 'center' }}>
              <Skel h={12} />
            </div>
          ))}
        {!loading && rows.length === 0 && <Empty title="No model traffic in this range" />}
        {rows.slice(0, 8).map((r) => (
          <div
            key={`${r.provider}-${r.model}`}
            className="lg-row"
            style={{ display: 'grid', gridTemplateColumns: MODEL_COLS, gap: 16, alignItems: 'center', height: 44, fontSize: 13.5 }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span className="lg-swatch" style={{ width: 8, height: 8, borderRadius: 2, background: color(r.model) }} />
              <span className="lg-id lg-ellip">{r.model}</span>
            </span>
            <span className="lg-2">{providerName(r.provider)}</span>
            <span className="lg-num lg-r lg-2">{int(r.requestCount)}</span>
            <span className="lg-num lg-r" style={{ fontWeight: 500 }}>
              {money(r.totalCost)}
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Meter pct={top ? (r.totalCost / top) * 100 : 0} color={color(r.model)} />
              <span className="lg-num lg-muted" style={{ fontSize: 12.5, width: 44, textAlign: 'right', flex: 'none' }}>
                {total ? pct((r.totalCost / total) * 100) : '0%'}
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

const CUST_COLS = 'minmax(0, 1fr) auto auto 60px'

function CustomerTable({
  rows,
  loading,
}: {
  rows: Array<{ userIdTag: string; totalCost: number; requestCount: number; priorCost: number }>
  loading: boolean
}) {
  return (
    <>
      <div className="lg-th" style={{ display: 'grid', gridTemplateColumns: CUST_COLS, gap: 16, height: 36, alignItems: 'center' }}>
        <span>Customer tag</span>
        <span className="lg-r">Requests</span>
        <span className="lg-r">Spend</span>
        <span className="lg-r">Change</span>
      </div>
      {loading &&
        [0, 1, 2].map((i) => (
          <div key={i} className="lg-row" style={{ height: 44, display: 'flex', alignItems: 'center' }}>
            <Skel h={12} />
          </div>
        ))}
      {!loading && rows.length === 0 && (
        <Empty title="No customer tags yet">Send an X-TL-User-Id header to see spend per customer.</Empty>
      )}
      {rows.slice(0, 5).map((c) => {
        const ch = change(c.totalCost, c.priorCost)
        return (
          <div
            key={c.userIdTag}
            className="lg-row"
            style={{ display: 'grid', gridTemplateColumns: CUST_COLS, gap: 16, alignItems: 'center', height: 44, fontSize: 13.5 }}
          >
            <span className="lg-id lg-ellip">{c.userIdTag}</span>
            <span className="lg-num lg-r lg-2">{int(c.requestCount)}</span>
            <span className="lg-num lg-r" style={{ fontWeight: 500 }}>
              {money(c.totalCost)}
            </span>
            <span
              className="lg-num lg-r"
              style={{ fontSize: 13, color: ch == null ? 'var(--accent)' : ch > 0.25 ? 'var(--err)' : 'var(--t3)' }}
            >
              {ch == null ? 'New' : `${ch > 0 ? '+' : ch < 0 ? '−' : ''}${signedPct(ch)}`}
            </span>
          </div>
        )
      })}
    </>
  )
}

export function providerName(p: string): string {
  if (p === 'openai') return 'OpenAI'
  if (p === 'anthropic') return 'Anthropic'
  if (p === 'gemini' || p === 'google') return 'Google'
  return p
}

// ── First run ────────────────────────────────────────────────────────

function FirstRun() {
  return (
    <section
      aria-labelledby="first-run"
      style={{ borderTop: '1px solid var(--rule)', paddingTop: 32, display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 640 }}
    >
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--t1)" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M4 19V5M4 19h16" />
        <path d="M8 15l3-3 3 2 5-6" stroke="var(--accent)" />
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h2 id="first-run" style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: '-0.015em' }}>
          No requests yet
        </h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: 'var(--t2)' }}>
          Send one call through the gateway with a virtual key. Spend and latency appear here a few seconds later.
        </p>
      </div>
      <ol style={{ margin: 0, padding: 0, listStyle: 'none', borderTop: '1px solid var(--border)' }}>
        <li className="lg-row" style={{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr) auto', gap: 12, alignItems: 'center', minHeight: 52 }}>
          <StepMark n={1} />
          <span style={{ fontWeight: 500 }}>Create a virtual key for your provider</span>
          <Link href="/dashboard/keys" className="lg-btn" data-variant="primary">
            Create key
          </Link>
        </li>
        <li className="lg-row" style={{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr) auto', gap: 12, alignItems: 'center', minHeight: 52 }}>
          <StepMark n={2} />
          <span className="lg-2">Point your base URL at the gateway and send a request</span>
          <span />
        </li>
      </ol>
      <pre className="lg-code">{`curl ${gatewayBaseUrl()}/chat/completions \\
  -H "Authorization: Bearer ${VIRTUAL_KEY_PLACEHOLDER}" \\
  -H "X-TL-Env: prod" -H "X-TL-Feature: chat"`}</pre>
      <p className="lg-muted" style={{ margin: 0, fontSize: 12.5 }}>
        Day boundaries are UTC ({utcIso(new Date())}).
      </p>
    </section>
  )
}

function StepMark({ n }: { n: number }) {
  return (
    <span
      className="lg-num"
      style={{
        width: 22,
        height: 22,
        borderRadius: '50%',
        border: '1.5px solid var(--t1)',
        display: 'grid',
        placeItems: 'center',
        fontSize: 12,
        boxSizing: 'border-box',
      }}
    >
      {n}
    </span>
  )
}
