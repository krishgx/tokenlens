'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useQueryState, parseAsInteger } from 'nuqs'
import {
  IconBan,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCircleX,
  IconCopy,
  IconDownload,
  IconMinus,
  IconSearch,
  IconX,
} from '@tabler/icons-react'
import { trpc } from '../../../../trpc/client.ts'
import {
  Empty,
  SampleBadge,
  Section,
  SectionError,
  Skel,
  StatStrip,
  StatStripSkeleton,
  XAxis,
  axisLabelIndexes,
} from '../../../../components/ledger/primitives.tsx'
import { compact, int, money, moneyAuto, ms, niceMax, pct, utcTime } from '../../../../components/ledger/format.ts'
import { providerName } from '../../../../features/cost-dashboard/overview/OverviewPage.tsx'
import { downloadRequestLogsCsv } from '../../../../lib/downloadRequestLogs.ts'
import { RowNote } from '../settings/LedgerRow.tsx'

const LIMIT = 50
const PROVIDERS = ['openai', 'anthropic', 'gemini'] as const
const STATUSES = ['ok', 'failed', 'blocked'] as const
type Provider = (typeof PROVIDERS)[number]
type Status = (typeof STATUSES)[number]

const RANGE_OPTIONS = [
  { label: 'Last 24 hours', value: 1 },
  { label: 'Last 7 days', value: 7 },
  { label: 'Last 30 days', value: 30 },
  { label: 'Last 90 days', value: 90 },
] as const

const COLS = '128px 112px minmax(150px, 1.4fr) 128px 84px 74px 92px 84px minmax(96px, 0.8fr)'

function asOneOf<T extends string>(list: readonly T[], v: string | null): T | undefined {
  return v && (list as readonly string[]).includes(v) ? (v as T) : undefined
}

type Row = {
  requestId: string
  provider: string
  model: string
  tokensIn: number
  tokensOut: number
  costUsd: number
  latencyMs: number
  statusCode: number
  envTag: string
  featureTag: string
  userIdTag: string
  createdAt: string
}

export default function LogsPage() {
  const [days, setDays] = useQueryState('days', parseAsInteger.withDefault(7))
  const [model, setModel] = useQueryState('model')
  const [provider, setProvider] = useQueryState('provider')
  const [userId, setUserId] = useQueryState('userId')
  const [env, setEnv] = useQueryState('env')
  const [status, setStatus] = useQueryState('status')
  const [page, setPage] = useQueryState('page', parseAsInteger.withDefault(1))
  const [selected, setSelected] = useQueryState('req')
  const [live, setLive] = useState(true)
  const [search, setSearch] = useState(userId ?? '')

  useEffect(() => {
    if (search === (userId ?? '')) return
    const t = setTimeout(() => {
      void setUserId(search.trim() || null)
      void setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [search]) // eslint-disable-line react-hooks/exhaustive-deps

  const filters = {
    days,
    model: model ?? undefined,
    provider: asOneOf(PROVIDERS, provider),
    userId: userId ?? undefined,
    env: env ?? undefined,
    status: asOneOf(STATUSES, status),
  }
  const refetchInterval = live && page === 1 ? 10_000 : false
  const logsQ = trpc.cost.getRequestLogs.useQuery(
    { ...filters, limit: LIMIT, offset: (page - 1) * LIMIT },
    { refetchInterval, placeholderData: (prev) => prev },
  )
  const statsQ = trpc.cost.getRequestStats.useQuery(filters, { refetchInterval, placeholderData: (prev) => prev })
  const modelsQ = trpc.cost.getTopModels.useQuery({ days })
  const envQ = trpc.cost.getSpendByTag.useQuery({ days, dimension: 'env' })

  const rows: Row[] = useMemo(() => logsQ.data?.rows ?? [], [logsQ.data])
  const total = logsQ.data?.total ?? 0
  const offset = (page - 1) * LIMIT
  const selIdx = rows.findIndex((r) => r.requestId === selected)
  const sel = selIdx >= 0 ? rows[selIdx] : undefined

  const anyFilter = !!(model || provider || userId || env || status)
  const reset = () => {
    setSearch('')
    void setModel(null)
    void setProvider(null)
    void setUserId(null)
    void setEnv(null)
    void setStatus(null)
    void setPage(1)
  }
  const onFilter = (set: (v: string | null) => Promise<URLSearchParams>) => (v: string) => {
    void set(v || null)
    void setPage(1)
  }

  // Export: every request matching the current filters (all pages), via the
  // server-side streaming CSV route.
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<{ tone: 'err' | 'muted'; text: string } | null>(null)
  useEffect(() => setExportNote(null), [days, model, provider, userId, env, status])
  const exportCsv = async () => {
    setExporting(true)
    setExportNote(null)
    try {
      const r = await downloadRequestLogsCsv(filters)
      if (r.truncated) {
        setExportNote({ tone: 'muted', text: `Exported the newest ${int(r.rows)} of ${int(r.matching)} requests.` })
      }
    } catch (err) {
      setExportNote({ tone: 'err', text: err instanceof Error ? err.message : 'The export failed. Try again in a moment.' })
    } finally {
      setExporting(false)
    }
  }
  const exportScope = `All ${int(total)} matching ${total === 1 ? 'request' : 'requests'}`

  const s = statsQ.data
  const rangeLabel = RANGE_OPTIONS.find((o) => o.value === days)?.label ?? `Last ${days} days`

  return (
    <div className="lg">
      <header className="lg-head">
        <div>
          <h1>Requests</h1>
          <div className="lg-head-sub">Every call through the gateway, newest first. Prompt and completion bodies are never stored.</div>
        </div>
        <div className="lg-head-actions">
          <button type="button" className="lg-btn" aria-pressed={live} onClick={() => setLive((v) => !v)} title="Refresh every 10 seconds">
            <span className="lg-live-dot" />
            {live ? 'Live' : 'Paused'}
          </button>
          {total > 0 && (
            exportNote
              ? <RowNote tone={exportNote.tone}>{exportNote.text}</RowNote>
              : <span id="logs-export-scope" className="lg-num" style={{ fontSize: 12.5, color: 'var(--t3)' }}>{exportScope}</span>
          )}
          <button
            type="button"
            className="lg-btn"
            onClick={() => void exportCsv()}
            disabled={total === 0 || exporting}
            aria-busy={exporting}
            aria-describedby={total > 0 && !exportNote ? 'logs-export-scope' : undefined}
            title={total > 0 ? `Download ${exportScope.toLowerCase()} as CSV` : 'No requests to export'}
          >
            <IconDownload size={14} stroke={1.8} aria-hidden />
            {exporting ? 'Preparing…' : 'Export CSV'}
          </button>
        </div>
      </header>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div className="lg-toolbar" role="search">
          <label className="lg-search">
            <IconSearch size={14} stroke={1.8} aria-hidden />
            <span className="tl-sr">Customer tag</span>
            <input
              type="search"
              className="lg-id"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Customer tag, exact match"
            />
          </label>
          <FilterSelect label="Model" value={model ?? ''} onChange={onFilter(setModel)}
            options={(modelsQ.data ?? []).map((m) => ({ value: m.model, label: m.model }))} />
          <FilterSelect label="Provider" value={provider ?? ''} onChange={onFilter(setProvider)}
            options={PROVIDERS.map((p) => ({ value: p, label: providerName(p) }))} />
          <FilterSelect label="Status" value={status ?? ''} onChange={onFilter(setStatus)}
            options={[{ value: 'ok', label: 'Succeeded' }, { value: 'failed', label: 'Failed' }, { value: 'blocked', label: 'Blocked by budget' }]} />
          <FilterSelect label="Env" value={env ?? ''} onChange={onFilter(setEnv)}
            options={(envQ.data ?? []).filter((e) => e.tag).map((e) => ({ value: e.tag, label: e.tag }))} />
          <FilterSelect label="Time" value={String(days)} allowAny={false}
            onChange={(v) => { void setDays(Number(v)); void setPage(1) }}
            options={RANGE_OPTIONS.map((o) => ({ value: String(o.value), label: o.label }))} />
          {anyFilter && (
            <button type="button" className="lg-btn" onClick={reset} style={{ border: 0, color: 'var(--accent)', padding: '0 8px' }}>
              Clear filters
            </button>
          )}
        </div>

        {statsQ.isLoading ? (
          <StatStripSkeleton top labels={['Requests', 'Failed', 'Blocked', 'p50 latency', 'p95 latency', 'Spend']} />
        ) : statsQ.isError ? (
          <SectionError onRetry={() => void statsQ.refetch()} />
        ) : s ? (
          <StatStrip
            top
            size="sm"
            items={[
              { label: 'Requests', value: int(s.total) },
              { label: 'Failed', value: s.total ? `${int(s.failed)} · ${pct((s.failed / s.total) * 100, 2)}` : '0' },
              { label: 'Blocked', value: int(s.blocked) },
              { label: 'p50 latency', value: ms(s.p50LatencyMs) },
              { label: 'p95 latency', value: ms(s.p95LatencyMs) },
              { label: 'Spend', value: money(s.totalCost) },
            ]}
          />
        ) : null}

        <Section title="Volume" meta={rangeLabel} soft>
          {statsQ.isLoading ? (
            <div style={{ paddingTop: 14 }}><Skel h={120} /></div>
          ) : s ? (
            <VolumeChart volume={s.volume} days={days} />
          ) : null}
        </Section>
      </div>

      <Section
        title="Log"
        meta={total ? `Showing ${int(offset + 1)} to ${int(Math.min(offset + LIMIT, total))} of ${int(total)}` : undefined}
      >
        {logsQ.isError ? (
          <SectionError onRetry={() => void logsQ.refetch()} />
        ) : (
          <div className="lg-scroll">
            <div style={{ minWidth: 980 }}>
              <div className="lg-th" style={{ display: 'grid', gridTemplateColumns: COLS, gap: 14, height: 36, alignItems: 'center', padding: '0 8px' }}>
                <span>Time UTC</span>
                <span>Request</span>
                <span>Model</span>
                <span>Status</span>
                <span className="lg-r">Tokens in</span>
                <span className="lg-r">Out</span>
                <span className="lg-r">Latency</span>
                <span className="lg-r">Cost</span>
                <span>Customer</span>
              </div>
              {logsQ.isLoading &&
                Array.from({ length: 8 }, (_, i) => (
                  <div key={i} className="lg-row" style={{ height: 40, display: 'flex', alignItems: 'center', padding: '0 8px' }}>
                    <Skel h={12} />
                  </div>
                ))}
              {!logsQ.isLoading && rows.length === 0 && (
                <Empty
                  title={anyFilter ? 'No requests match these filters' : 'No requests in this range'}
                  action={
                    anyFilter ? (
                      <button type="button" className="lg-btn" onClick={reset}>Clear filters</button>
                    ) : days < 90 ? (
                      <button type="button" className="lg-btn" onClick={() => void setDays(90)}>Show last 90 days</button>
                    ) : null
                  }
                >
                  {anyFilter ? 'Try a wider time range or remove a filter.' : 'Requests appear here a few seconds after they pass through the gateway.'}
                </Empty>
              )}
              {rows.map((r) => {
                const on = r.requestId === selected
                const st = statusOf(r.statusCode)
                return (
                  <div
                    key={r.requestId}
                    className="lg-row"
                    onClick={() => void setSelected(r.requestId)}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: COLS,
                      gap: 14,
                      height: 40,
                      alignItems: 'center',
                      padding: '0 8px',
                      fontSize: 13.5,
                      cursor: 'pointer',
                      background: on ? 'var(--accent-bg)' : undefined,
                      boxShadow: on ? 'inset 0 0 0 1px var(--accent)' : undefined,
                    }}
                  >
                    <span className="lg-num lg-muted" style={{ fontSize: 13 }} title={r.createdAt}>
                      {days > 1 ? `${r.createdAt.slice(5, 10)} ` : ''}
                      {utcTime(r.createdAt).slice(0, 8)}
                    </span>
                    <button
                      type="button"
                      className="lg-id lg-ellip"
                      onClick={(e) => { e.stopPropagation(); void setSelected(r.requestId) }}
                      style={{ border: 0, background: 'transparent', padding: 0, color: 'var(--t1)', cursor: 'pointer', textAlign: 'left' }}
                      aria-label={`Open request ${r.requestId}`}
                    >
                      {r.requestId.slice(0, 12)}
                    </button>
                    <span className="lg-id lg-ellip">{r.model}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, color: st.color }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: st.dot, flex: 'none' }} />
                      <span className="lg-num">{st.short}</span>
                    </span>
                    <span className="lg-num lg-r">{st.kind === 'blocked' ? '–' : int(r.tokensIn)}</span>
                    <span className="lg-num lg-r">{st.kind === 'ok' ? int(r.tokensOut) : '–'}</span>
                    <span className="lg-num lg-r" style={{ color: r.latencyMs > 3000 ? 'var(--err)' : undefined }}>{ms(r.latencyMs)}</span>
                    <span className="lg-num lg-r">{r.costUsd > 0 ? moneyAuto(r.costUsd) : '–'}</span>
                    <span className="lg-id lg-ellip lg-2">{r.userIdTag || '–'}</span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingTop: 16 }}>
          <span className="lg-muted" style={{ fontSize: 12.5 }}>Times in UTC. Provider keys never appear in logs.</span>
          {/* Paging only means something when there are rows; past the last page, keep a way back. */}
          {(rows.length > 0 || page > 1) && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="lg-btn" disabled={page <= 1} onClick={() => void setPage(page - 1)}>Newer</button>
              <button type="button" className="lg-btn" disabled={offset + LIMIT >= total} onClick={() => void setPage(page + 1)}>Older</button>
            </div>
          )}
        </div>
      </Section>

      {sel && (
        <RequestDrawer
          row={sel}
          onClose={() => void setSelected(null)}
          onPrev={selIdx > 0 ? () => void setSelected(rows[selIdx - 1]?.requestId ?? null) : undefined}
          onNext={selIdx < rows.length - 1 ? () => void setSelected(rows[selIdx + 1]?.requestId ?? null) : undefined}
          onSimilar={() => {
            void setModel(sel.model)
            void setStatus(statusOf(sel.statusCode).kind)
            void setPage(1)
          }}
        />
      )}
    </div>
  )
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  allowAny = true,
}: {
  label: string
  value: string
  options: Array<{ value: string; label: string }>
  onChange: (v: string) => void
  allowAny?: boolean
}) {
  const current = options.find((o) => o.value === value)?.label ?? (value || 'Any')
  return (
    <label className="lg-filter" data-active={allowAny && !!value}>
      {label} <b className={label === 'Model' && value ? 'lg-id' : undefined}>{current}</b>
      <IconChevronDown size={12} stroke={2} aria-hidden />
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Filter by ${label.toLowerCase()}`}>
        {allowAny && <option value="">Any</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  )
}

function statusOf(code: number) {
  if (code === 429) return { kind: 'blocked' as const, short: '429 Budget', color: 'var(--warn)', dot: 'var(--warn)' }
  if (code >= 400) return { kind: 'failed' as const, short: `${code} ${code >= 500 ? 'Upstream' : 'Error'}`, color: 'var(--err)', dot: 'var(--err)' }
  return { kind: 'ok' as const, short: String(code), color: 'var(--t3)', dot: 'var(--axis)' }
}

// ── Volume chart ─────────────────────────────────────────────────────

function VolumeChart({
  volume,
  days,
}: {
  volume: { bucketSeconds: number; buckets: Array<{ start: string; ok: number; bad: number }> }
  days: number
}) {
  const H = 104
  const step = volume.bucketSeconds * 1000
  const map = new Map(volume.buckets.map((b) => [Date.parse(b.start.replace(' ', 'T') + 'Z'), b]))
  const end = Math.floor(Date.now() / step) * step
  const count = Math.max(1, Math.round((days * 86_400_000) / step))
  const bars = Array.from({ length: count }, (_, i) => {
    const t = end - (count - 1 - i) * step
    const b = map.get(t)
    return { t, ok: b?.ok ?? 0, bad: b?.bad ?? 0 }
  })
  const max = niceMax(Math.max(...bars.map((b) => b.ok + b.bad), 1) * 1.1)
  const fmt = (t: number) => {
    const d = new Date(t)
    return step < 86_400_000 && days <= 1
      ? d.toISOString().slice(11, 16)
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  }
  const labels = axisLabelIndexes(count)
  const per = step >= 86_400_000 ? 'day' : step >= 3_600_000 ? `${step / 3_600_000} hours` : `${step / 60_000} minutes`
  const totalBad = bars.reduce((a, b) => a + b.bad, 0)
  return (
    <figure style={{ margin: 0, paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <figcaption className="lg-legend" style={{ justifyContent: 'space-between' }}>
        <span className="lg-muted">Requests per {per}</span>
        <span style={{ display: 'flex', gap: 16 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span className="lg-swatch" style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--axis)' }} />Succeeded</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span className="lg-swatch" style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--err)' }} />Failed or blocked <span className="lg-num lg-muted">{int(totalBad)}</span></span>
        </span>
      </figcaption>
      <div className="lg-plot" style={{ gridTemplateColumns: '40px minmax(0,1fr)' }}>
        <div className="lg-yaxis lg-num" style={{ height: H }}>
          <span style={{ top: 0 }}>{compact(max)}</span>
          <span style={{ top: H / 2 }}>{compact(max / 2)}</span>
          <span style={{ top: H }}>0</span>
        </div>
        <div>
          <div style={{ position: 'relative', height: H, display: 'flex', alignItems: 'flex-end', gap: count > 60 ? 1 : 3, borderBottom: '1px solid var(--axis)' }} role="img" aria-label={`Requests per ${per} over the selected range`}>
            {bars.map((b) => {
              const tot = b.ok + b.bad
              return (
                <span
                  key={b.t}
                  title={`${fmt(b.t)} · ${int(tot)} requests${b.bad ? `, ${int(b.bad)} failed or blocked` : ''}`}
                  style={{ flex: '1 1 0', height: `${(tot / max) * 100}%`, display: 'flex', flexDirection: 'column', gap: b.bad && b.ok ? 1 : 0, minWidth: 0 }}
                >
                  {b.ok > 0 && <span style={{ flex: `${b.ok} 1 0px`, background: 'var(--axis)', borderRadius: b.bad ? 0 : '2px 2px 0 0' }} />}
                  {b.bad > 0 && <span style={{ flex: `${b.bad} 1 0px`, minHeight: 2, background: 'var(--err)', borderRadius: b.ok ? 0 : '2px 2px 0 0', order: -1 }} />}
                </span>
              )
            })}
          </div>
          <XAxis labels={labels.flatMap((i) => (bars[i] ? [{ at: (i + 0.5) / count, text: fmt(bars[i].t) }] : []))} />
        </div>
      </div>
    </figure>
  )
}

// ── Request drawer ───────────────────────────────────────────────────

function RequestDrawer({
  row,
  onClose,
  onPrev,
  onNext,
  onSimilar,
}: {
  row: Row
  onClose: () => void
  onPrev?: (() => void) | undefined
  onNext?: (() => void) | undefined
  onSimilar: () => void
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowUp' && onPrev) { e.preventDefault(); onPrev() }
      if (e.key === 'ArrowDown' && onNext) { e.preventDefault(); onNext() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, onPrev, onNext])

  const st = statusOf(row.statusCode)
  const chain = sampleChain(row)
  const facts: Array<[string, string, 'id' | 'num' | '']> = [
    ['Received', `${row.createdAt} UTC`, 'num'],
    ['Model', `${row.model} · ${providerName(row.provider)}`, ''],
    ['Environment', row.envTag || 'untagged', ''],
    ['Feature', row.featureTag || 'untagged', ''],
    ['Customer', row.userIdTag || 'untagged', 'id'],
    ['Tokens', st.kind === 'blocked' ? 'none sent' : `${int(row.tokensIn)} in · ${int(row.tokensOut)} out`, 'num'],
    ['Latency', ms(row.latencyMs), 'num'],
    ['Billed', money(row.costUsd, 4), 'num'],
  ]

  return (
    <aside className="lg-drawer" role="dialog" aria-modal="false" aria-labelledby="req-title">
      <div className="lg-drawer-h">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <span className="lg-muted" style={{ fontSize: 12.5 }}>Request</span>
          <h2 id="req-title" className="lg-id lg-ellip" style={{ margin: 0, fontSize: 15, fontWeight: 500 }}>{row.requestId}</h2>
        </div>
        <div style={{ display: 'flex', gap: 2 }}>
          <button
            type="button"
            className="lg-icon-btn"
            aria-label="Copy request id"
            onClick={() => {
              void navigator.clipboard.writeText(row.requestId)
              setCopied(true)
              setTimeout(() => setCopied(false), 1400)
            }}
          >
            {copied ? <IconCheck size={16} stroke={2} /> : <IconCopy size={16} stroke={1.7} />}
          </button>
          <button type="button" className="lg-icon-btn" aria-label="Previous request" disabled={!onPrev} onClick={onPrev}>
            <IconChevronUp size={16} stroke={1.8} />
          </button>
          <button type="button" className="lg-icon-btn" aria-label="Next request" disabled={!onNext} onClick={onNext}>
            <IconChevronDown size={16} stroke={1.8} />
          </button>
          <button type="button" className="lg-icon-btn" aria-label="Close" onClick={onClose}>
            <IconX size={16} stroke={1.8} />
          </button>
        </div>
      </div>

      <div className="lg-drawer-sec">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: st.kind === 'ok' ? 'var(--t1)' : st.color, fontWeight: 500 }}>
          {st.kind === 'blocked' ? <IconBan size={16} stroke={2} aria-hidden /> : st.kind === 'failed' ? <IconCircleX size={16} stroke={2} aria-hidden /> : <IconCheck size={16} stroke={2} aria-hidden />}
          <span className="lg-num">{row.statusCode}</span>
          {st.kind === 'blocked' ? 'Blocked by budget' : st.kind === 'failed' ? (row.statusCode >= 500 ? 'Provider error' : 'Request error') : 'Succeeded'}
        </div>
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: 'var(--t2)' }}>
          {st.kind === 'blocked'
            ? 'Stopped before the provider call because a key or workspace budget cap was reached. Nothing was billed.'
            : st.kind === 'failed'
              ? row.statusCode >= 500
                ? 'The provider returned an error. The gateway passed back a generic error and billed only what the provider charged.'
                : 'The request was rejected before completion. Check the request shape and the virtual key.'
              : `Completed in ${ms(row.latencyMs)} and billed ${moneyAuto(row.costUsd)} at list price.`}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
          {st.kind === 'blocked' && (
            <Link href="/dashboard/budget" className="lg-btn" data-variant="primary">Review budgets</Link>
          )}
          <button type="button" className="lg-btn" onClick={onSimilar}>Similar requests</button>
          {row.userIdTag && (
            <Link href={`/dashboard/customers?userId=${encodeURIComponent(row.userIdTag)}`} className="lg-btn">Customer</Link>
          )}
        </div>
      </div>

      <dl className="lg-dl" style={{ padding: '6px 20px 14px', borderBottom: '1px solid var(--border)' }}>
        {facts.map(([k, v, cls]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt>{k}</dt>
            <dd className={cls === 'id' ? 'lg-id' : cls === 'num' ? 'lg-num' : undefined}>{v}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="chain" className="lg-drawer-sec" style={{ borderBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 id="chain" style={{ margin: 0, fontSize: 13.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
            Gateway chain <SampleBadge title="Sample timings. Per-step timing is not recorded yet." />
          </h3>
          <span className="lg-num lg-muted" style={{ fontSize: 12.5 }}>{ms(row.latencyMs)} total</span>
        </div>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {chain.map((c) => (
            <li key={c.name} style={{ display: 'grid', gridTemplateColumns: '18px minmax(0,1fr) 100px 64px', gap: 10, alignItems: 'center', fontSize: 13 }}>
              {c.state === 'stop' ? (
                <IconBan size={14} stroke={2.2} color="var(--warn)" aria-label="stopped here" />
              ) : c.state === 'skip' ? (
                <IconMinus size={14} stroke={2.2} color="var(--axis)" aria-label="skipped" />
              ) : (
                <IconCheck size={14} stroke={2.2} color="var(--t2)" aria-label="passed" />
              )}
              <span className="lg-id" style={{ color: c.state === 'skip' ? 'var(--t3)' : c.state === 'stop' ? 'var(--warn)' : undefined }}>{c.name}</span>
              <span className="lg-track" style={{ height: 6 }}>
                <span style={{ position: 'absolute', left: `${c.x}%`, width: `${c.w}%`, minWidth: c.w ? 2 : 0, height: 6, background: c.state === 'stop' ? 'var(--warn)' : c.name === 'providerProxy' ? 'var(--accent)' : 'var(--t2)' }} />
              </span>
              <span className="lg-num lg-r" style={{ color: c.state === 'skip' ? 'var(--t3)' : undefined }}>{c.label}</span>
            </li>
          ))}
        </ol>
        <p className="lg-muted" style={{ margin: 0, fontSize: 12 }}>Illustrative split of the recorded latency until the gateway logs per-step timings.</p>
      </section>
    </aside>
  )
}

type ChainStep = { name: string; x: number; w: number; label: string; state: 'ok' | 'stop' | 'skip' }

/** Illustrative per-step split of the recorded latency. Not measured. */
function sampleChain(row: Row): ChainStep[] {
  const blocked = row.statusCode === 429
  const steps = [
    ['requestId', 0.1],
    ['rateLimiter', 0.4],
    ['requestValidator', 0.3],
    ['virtualKeyResolver', 1.2],
    ['budgetEnforcer', 1.0],
  ] as const
  const pre = steps.reduce((a, [, v]) => a + v, 0)
  const total = Math.max(row.latencyMs, pre)
  let at = 0
  const out: ChainStep[] = steps.map(([name, v], i) => {
    const item: ChainStep = {
      name,
      x: (at / total) * 100,
      w: (v / total) * 100,
      label: `${v.toFixed(1)} ms`,
      state: blocked && i === steps.length - 1 ? ('stop' as const) : ('ok' as const),
    }
    at += v
    return item
  })
  const proxy = total - pre
  out.push(
    blocked
      ? { name: 'providerProxy', x: 0, w: 0, label: 'skipped', state: 'skip' as const }
      : { name: 'providerProxy', x: (pre / total) * 100, w: (proxy / total) * 100, label: ms(proxy), state: 'ok' as const },
  )
  return out
}
