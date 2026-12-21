'use client'

import { Fragment, useMemo, useState } from 'react'
import Link from 'next/link'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import {
  IconAdjustmentsDollar,
  IconAlertTriangle,
  IconCircleCheck,
  IconClockHour4,
  IconMail,
  IconPencil,
  IconPlus,
  IconTrash,
  IconWebhook,
} from '@tabler/icons-react'
import { trpc } from '../../../../trpc/client.ts'
import { useWorkspace } from '../../../../providers/WorkspaceProvider.tsx'
import { Segmented } from '../../../../components/ui/Segmented.tsx'
import { Switch } from '../../../../components/ui/Switch.tsx'
import { BurnChart, type Projection } from '../../../../components/ledger/BurnChart.tsx'
import { providerName } from '../../../../features/cost-dashboard/overview/OverviewPage.tsx'
import { Empty, Meter, SampleBadge, Section, SectionError, Skel } from '../../../../components/ledger/primitives.tsx'
import { money, monthInfo, pct, type MonthInfo } from '../../../../components/ledger/format.ts'
import { trpcErrorMessage } from '../../../../lib/trpcErrorMessage.ts'
import {
  CapDrawer,
  CapStatus,
  ConfirmStrip,
  DrawerFoot,
  Field,
  FormDrawer,
  Notice,
  TickNote,
  capColor,
  capState,
  inputStyle,
  todayTick,
} from '../_components/ledgerKit.tsx'

// Alert history has no backend yet (the worker does not record deliveries).
// This sample stands in until it does, and the section is marked as Sample.
const SAMPLE_ALERT_HISTORY = [
  { id: 's1', at: 'Nov 17, 14:02 UTC', subject: 'prod-chat', threshold: 90, channel: 'ops@acme.dev', delivered: true },
  { id: 's2', at: 'Nov 15, 09:41 UTC', subject: 'Workspace', threshold: 80, channel: 'https://hooks.slack.com/services/…', delivered: true },
  { id: 's3', at: 'Nov 12, 22:10 UTC', subject: 'batch-summarize', threshold: 80, channel: 'ops@acme.dev', delivered: false },
] as const

const TABS = [
  { label: 'Budgets', value: 'budgets' },
  { label: 'Alerts', value: 'alerts' },
] as const

const THRESHOLD_OPTIONS = [50, 70, 80, 90, 95, 100]
const COOLDOWN_OPTIONS = [
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: '1 hour', value: 60 },
  { label: '4 hours', value: 240 },
  { label: '24 hours', value: 1440 },
]

type AlertRule = { id: string; channel: string; threshold_pct: number; cooldown_min: number | null; is_active: boolean | null }

export default function BudgetPage() {
  const { workspace } = useWorkspace()
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(['budgets', 'alerts'] as const).withDefault('budgets'))
  const [editingWsCap, setEditingWsCap] = useState(false)
  const [alertDrawer, setAlertDrawer] = useState<AlertRule | 'new' | null>(null)

  return (
    <div className="lg">
      <header className="lg-head">
        <div>
          <h1>{tab === 'alerts' ? 'Alerts' : 'Budgets'}</h1>
          <div className="lg-head-sub">
            <span>{workspace.name}</span>
            <span aria-hidden>·</span>
            <span>
              {tab === 'alerts'
                ? 'Get an email or webhook before a key or the workspace runs out of budget.'
                : 'Caps are enforced in the gateway. A request that would cross one gets HTTP 429 and costs nothing.'}
            </span>
          </div>
        </div>
        <div className="lg-head-actions">
          <Segmented options={TABS} value={tab} onChange={(v) => void setTab(v)} label="Budgets or alerts" />
          {tab === 'alerts' ? (
            <button type="button" className="lg-btn" data-variant="primary" onClick={() => setAlertDrawer('new')}>
              <IconPlus size={14} stroke={2} aria-hidden />
              New alert
            </button>
          ) : (
            <button type="button" className="lg-btn" onClick={() => setEditingWsCap(true)}>
              <IconAdjustmentsDollar size={14} stroke={1.8} aria-hidden />
              Workspace cap
            </button>
          )}
        </div>
      </header>

      {tab === 'alerts' ? (
        <AlertsTab
          onNew={() => setAlertDrawer('new')}
          onEdit={(rule) => setAlertDrawer(rule)}
          drawer={alertDrawer}
          onCloseDrawer={() => setAlertDrawer(null)}
        />
      ) : (
        <BudgetsTab editingWsCap={editingWsCap} setEditingWsCap={setEditingWsCap} />
      )}
    </div>
  )
}

// ── Budgets tab ──────────────────────────────────────────────────────

function BudgetsTab({
  editingWsCap,
  setEditingWsCap,
}: {
  editingWsCap: boolean
  setEditingWsCap: (v: boolean) => void
}) {
  const utils = trpc.useUtils()
  const month = useMemo(() => monthInfo(), [])
  const wsQ = trpc.budget.getWorkspaceBudgetStatus.useQuery()
  const keysQ = trpc.budget.getKeyBudgetStatus.useQuery()
  const mtdQ = trpc.cost.getDailySpend.useQuery({ days: month.dayOfMonth })
  // In the URL so other pages can link straight to one key's cap (?key=<id>).
  const [capKeyId, setCapKeyId] = useQueryState('key')

  const wsCapMutation = trpc.workspace.updateBudgetCap.useMutation({
    onSuccess: () => {
      void utils.budget.getWorkspaceBudgetStatus.invalidate()
      void utils.workspace.getSettings.invalidate()
      setEditingWsCap(false)
    },
  })
  const keyCapMutation = trpc.virtualKey.updateBudget.useMutation({
    onSuccess: () => {
      void utils.budget.getKeyBudgetStatus.invalidate()
      void utils.virtualKey.list.invalidate()
      setCapKeyId(null)
    },
  })

  const daily = useMemo(() => {
    const map = new Map((mtdQ.data ?? []).map((r) => [r.day, r.totalCost]))
    return month.dates.slice(0, month.dayOfMonth).map((d) => map.get(d) ?? 0)
  }, [mtdQ.data, month])
  const projection = useMemo(() => project(daily, month), [daily, month])
  const mtd = daily.reduce((a, b) => a + b, 0)
  const ws = wsQ.data ?? null
  const cap = ws?.cap ?? null

  const keys = useMemo(() => [...(keysQ.data ?? [])].sort((a, b) => b.percentage - a.percentage), [keysQ.data])
  const tick = todayTick(month)
  const capKey = keys.find((k) => k.keyId === capKeyId)
  const KEY_COLS = 'minmax(0, 1.2fr) minmax(200px, 2fr) 0.7fr 0.7fr 1.2fr 40px'

  return (
    <>
      {ws && ws.percentage >= 100 && (
        <div className="lg-alert lg-row" style={{ gridTemplateColumns: '20px minmax(0,1fr) auto', borderTop: '1px solid var(--rule)' }}>
          <IconAlertTriangle size={16} stroke={2} color="var(--err)" aria-label="Critical" />
          <span className="lg-alert-text">
            Workspace cap reached. Every request is blocked until the month resets or the cap is raised.
          </span>
          <button type="button" className="lg-btn" onClick={() => setEditingWsCap(true)}>
            Raise cap
          </button>
        </div>
      )}

      <MonthSection
        month={month}
        daily={daily}
        mtd={mtd}
        cap={cap}
        projection={projection}
        loading={mtdQ.isLoading || wsQ.isLoading}
        error={mtdQ.isError || wsQ.isError}
        onRetry={() => {
          void mtdQ.refetch()
          void wsQ.refetch()
        }}
        onEditCap={() => setEditingWsCap(true)}
      />

      <Section
        title="Key caps"
        count={keysQ.isSuccess ? keys.length : undefined}
        action={
          <Link className="lg-sec-link" href="/dashboard/keys">
            All keys
          </Link>
        }
      >
        {keysQ.isError ? (
          <SectionError
            detail="Key budget counters could not be read. The gateway keeps enforcing caps."
            onRetry={() => void keysQ.refetch()}
          />
        ) : keysQ.isLoading ? (
          <div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="lg-row" style={{ height: 56, display: 'flex', alignItems: 'center' }}>
                <Skel h={12} />
              </div>
            ))}
          </div>
        ) : keys.length === 0 ? (
          <Empty title="No key has a monthly cap" action={<Link href="/dashboard/keys">Set a cap on a key</Link>}>
            A key cap blocks requests before the provider call once that key has spent its limit for the month.
          </Empty>
        ) : (
          <>
            <div className="lg-scroll">
              <div style={{ minWidth: 760 }}>
                <div
                  className="lg-th"
                  style={{ display: 'grid', gridTemplateColumns: KEY_COLS, gap: 16, height: 36, alignItems: 'center' }}
                >
                  <span>Key</span>
                  <span>Used this month</span>
                  <span className="lg-r">Spend</span>
                  <span className="lg-r">Cap</span>
                  <span>Outlook</span>
                  <span />
                </div>
                {keys.map((k) => {
                  const state = capState(k.spend, k.cap, k.percentage, month)
                  const color = capColor(state.kind)
                  return (
                    <div
                      key={k.keyId}
                      className="lg-row"
                      style={{ display: 'grid', gridTemplateColumns: KEY_COLS, gap: 16, alignItems: 'center', minHeight: 56, fontSize: 13.5 }}
                    >
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                        <span className="lg-id lg-ellip" style={{ fontWeight: 500 }}>
                          {k.keyName}
                        </span>
                        <span className="lg-muted" style={{ fontSize: 12 }}>
                          {providerName(k.provider)}
                        </span>
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Meter pct={k.percentage} color={color} tick={tick} />
                        <span
                          className="lg-num"
                          style={{ width: 40, textAlign: 'right', flex: 'none', fontSize: 13, color: state.kind === 'ok' ? 'var(--t1)' : color }}
                        >
                          {Math.round(k.percentage)}%
                        </span>
                      </span>
                      <span className="lg-num lg-r" style={{ fontWeight: 500 }}>
                        {money(k.spend)}
                      </span>
                      <span className="lg-num lg-r lg-2">{money(k.cap, 0)}</span>
                      <CapStatus state={state} />
                      <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="lg-icon-btn"
                          aria-label={`Edit monthly cap for ${k.keyName}`}
                          title="Edit monthly cap"
                          onClick={() => setCapKeyId(k.keyId)}
                        >
                          <IconPencil size={16} stroke={1.7} />
                        </button>
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
            <TickNote month={month} />
          </>
        )}
      </Section>

      {editingWsCap && (
        <CapDrawer
          eyebrow="Workspace"
          title="Workspace monthly cap"
          current={cap}
          spend={ws?.spend}
          explain="Applies to all keys together. Once reached, every request gets HTTP 429 until the month resets."
          pending={wsCapMutation.isPending}
          error={wsCapMutation.error ? trpcErrorMessage(wsCapMutation.error, 'Cap not saved. Try again.') : null}
          onSave={(v) => wsCapMutation.mutate({ budgetCap: v })}
          onClose={() => {
            setEditingWsCap(false)
            wsCapMutation.reset()
          }}
        />
      )}

      {capKey && (
        <CapDrawer
          eyebrow="Monthly cap"
          title={capKey.keyName}
          current={capKey.cap}
          spend={capKey.spend}
          explain="Requests on this key that would cross this get HTTP 429 before they reach the provider."
          pending={keyCapMutation.isPending}
          error={keyCapMutation.error ? trpcErrorMessage(keyCapMutation.error, 'Cap not saved. Try again.') : null}
          onSave={(v) => keyCapMutation.mutate({ id: capKey.keyId, budgetCap: v })}
          onClose={() => {
            void setCapKeyId(null)
            keyCapMutation.reset()
          }}
        />
      )}
    </>
  )
}

function MonthSection({
  month,
  daily,
  mtd,
  cap,
  projection,
  loading,
  error,
  onRetry,
  onEditCap,
}: {
  month: MonthInfo
  daily: number[]
  mtd: number
  cap: number | null
  projection: Projection
  loading: boolean
  error: boolean
  onRetry: () => void
  onEditCap: () => void
}) {
  const daysLeft = month.daysInMonth - month.dayOfMonth
  const remainingDays = daysLeft + (1 - month.todayElapsed)
  const elapsed = Math.max(1, month.dayOfMonth - 1 + month.todayElapsed)
  const onPace = cap == null || projection.mid <= cap
  return (
    <section
      aria-labelledby="ws-cap"
      className="lg-cols"
      style={{ padding: '28px 0 30px', borderTop: '1px solid var(--rule)', borderBottom: '1px solid var(--border)', gap: '32px 56px' }}
    >
      <div style={{ flex: '1 1 300px', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 id="ws-cap" style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
            Workspace, {month.label} so far
          </h2>
          {loading ? (
            <Skel w={240} h={48} />
          ) : (
            <span className="lg-num" style={{ fontSize: 48, fontWeight: 500, letterSpacing: '-0.04em', lineHeight: 1 }}>
              {money(mtd)}
            </span>
          )}
          <span className="lg-num lg-muted" style={{ fontSize: 14 }}>
            {loading ? null : cap != null ? (
              <>
                of {money(cap)} monthly cap.{' '}
                <button type="button" onClick={onEditCap} style={linkButton}>
                  Change
                </button>
              </>
            ) : (
              <>
                No workspace cap set.{' '}
                <button type="button" onClick={onEditCap} style={linkButton}>
                  Set one
                </button>
              </>
            )}
          </span>
          {!loading && mtd > 0 && (
            <p style={{ margin: '6px 0 0', fontSize: 14, lineHeight: 1.5, color: 'var(--t2)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500, color: onPace ? 'var(--t1)' : 'var(--warn)' }}>
                {onPace ? (
                  <IconCircleCheck size={15} stroke={2} color="var(--accent)" aria-hidden />
                ) : (
                  <IconClockHour4 size={15} stroke={2} aria-hidden />
                )}
                {onPace ? 'On pace.' : 'Ahead of pace.'}
              </span>{' '}
              {month.label} should close near{' '}
              <strong className="lg-num" style={{ fontWeight: 500, color: 'var(--t1)' }}>
                {money(projection.mid, 0)}
              </strong>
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

const linkButton: React.CSSProperties = {
  border: 0,
  padding: 0,
  background: 'none',
  font: 'inherit',
  color: 'var(--t1)',
  textDecoration: 'underline',
  textUnderlineOffset: 3,
  cursor: 'pointer',
}

/** Run-rate projection with an 80% band from day-to-day variance. Copied from OverviewPage. */
function project(daily: number[], month: MonthInfo): Projection {
  const mtd = daily.reduce((a, b) => a + b, 0)
  const complete = daily.slice(0, -1)
  const rate = complete.length
    ? complete.reduce((a, b) => a + b, 0) / complete.length
    : (daily[0] ?? 0) / Math.max(0.05, month.todayElapsed)
  const remaining = month.daysInMonth - month.dayOfMonth + (1 - month.todayElapsed)
  const today = daily[daily.length - 1] ?? 0
  const todayLeft = Math.max(0, rate - today)
  const mid = mtd + todayLeft + rate * (month.daysInMonth - month.dayOfMonth)
  const variance =
    complete.length > 1 ? complete.reduce((a, v) => a + (v - rate) ** 2, 0) / (complete.length - 1) : (rate * 0.2) ** 2
  const spread = 1.28 * Math.sqrt(variance) * Math.sqrt(Math.max(0, remaining))
  return { mid, low: Math.max(mtd, mid - spread), high: mid + spread, ratePerDay: rate }
}

// ── Alerts tab ───────────────────────────────────────────────────────

function cooldownLabel(min: number | null): string {
  if (!min) return 'every time'
  const h = Math.floor(min / 60)
  const m = min % 60
  if (h === 0) return `${m} min`
  if (m === 0) return h === 1 ? '1 hour' : `${h} hours`
  return `${h} h ${m} min`
}

function isWebhook(channel: string) {
  return channel.startsWith('https://')
}

function AlertsTab({
  onNew,
  onEdit,
  drawer,
  onCloseDrawer,
}: {
  onNew: () => void
  onEdit: (rule: AlertRule) => void
  drawer: AlertRule | 'new' | null
  onCloseDrawer: () => void
}) {
  const utils = trpc.useUtils()
  const alertQ = trpc.alertConfig.listAlertConfigs.useQuery()
  const rules: AlertRule[] = alertQ.data ?? []
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const toggle = trpc.alertConfig.updateAlertConfig.useMutation({
    onSuccess: () => void utils.alertConfig.listAlertConfigs.invalidate(),
  })
  const remove = trpc.alertConfig.deleteAlertConfig.useMutation({
    onSuccess: () => {
      void utils.alertConfig.listAlertConfigs.invalidate()
      setConfirmId(null)
    },
  })

  const COLS = 'minmax(0, 1.8fr) 1fr 1fr 96px 76px'

  return (
    <>
      <Section
        title="Alert rules"
        count={alertQ.isSuccess ? rules.length : undefined}
        meta="each rule watches every capped key and the workspace cap"
      >
        {alertQ.isError ? (
          <SectionError
            detail="Alert rules could not be loaded. Rules already saved keep firing."
            onRetry={() => void alertQ.refetch()}
          />
        ) : alertQ.isLoading ? (
          <div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="lg-row" style={{ height: 52, display: 'flex', alignItems: 'center' }}>
                <Skel h={12} />
              </div>
            ))}
          </div>
        ) : rules.length === 0 ? (
          <Empty
            title="No alert rules yet"
            action={
              <button type="button" className="lg-btn" data-variant="primary" onClick={onNew}>
                <IconPlus size={14} stroke={2} aria-hidden />
                Create an alert
              </button>
            }
          >
            Get an email or a webhook call when a key or the workspace crosses a share of its monthly cap, before requests
            start getting blocked.
          </Empty>
        ) : (
          <>
            {toggle.error && (
              <div style={{ marginTop: 12 }}>
                <Notice>{trpcErrorMessage(toggle.error, 'Alert not updated. Try again.')}</Notice>
              </div>
            )}
            <div className="lg-scroll">
              <div style={{ minWidth: 640 }}>
                <div className="lg-th" style={{ display: 'grid', gridTemplateColumns: COLS, gap: 16, height: 36, alignItems: 'center' }}>
                  <span>Send to</span>
                  <span>When spend reaches</span>
                  <span>Repeat at most</span>
                  <span>Active</span>
                  <span />
                </div>
                {rules.map((r) => {
                  const hook = isWebhook(r.channel)
                  const active = r.is_active ?? false
                  const busy = toggle.isPending && toggle.variables?.id === r.id
                  return (
                    <Fragment key={r.id}>
                      <div
                        className="lg-row"
                        style={{ display: 'grid', gridTemplateColumns: COLS, gap: 16, alignItems: 'center', minHeight: 52, fontSize: 13.5 }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          {hook ? (
                            <IconWebhook size={16} stroke={1.7} color="var(--t3)" aria-label="Webhook" />
                          ) : (
                            <IconMail size={16} stroke={1.7} color="var(--t3)" aria-label="Email" />
                          )}
                          <span className="lg-id lg-ellip" title={r.channel} style={{ color: active ? 'var(--t1)' : 'var(--t3)' }}>
                            {r.channel}
                          </span>
                        </span>
                        <span className="lg-num">{r.threshold_pct}% of cap</span>
                        <span className="lg-num lg-2">{r.cooldown_min ? `once per ${cooldownLabel(r.cooldown_min)}` : 'every time'}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Switch
                            checked={active}
                            label={`Alert to ${r.channel} at ${r.threshold_pct}% ${active ? 'on' : 'off'}`}
                            disabled={busy}
                            onChange={(next) => toggle.mutate({ id: r.id, isActive: next })}
                          />
                          <span className="lg-muted" style={{ fontSize: 12.5 }}>
                            {active ? 'On' : 'Paused'}
                          </span>
                        </span>
                        <span style={{ display: 'flex', justifyContent: 'flex-end', gap: 2 }}>
                          <button
                            type="button"
                            className="lg-icon-btn"
                            aria-label={`Edit alert to ${r.channel}`}
                            title="Edit alert"
                            onClick={() => onEdit(r)}
                          >
                            <IconPencil size={16} stroke={1.7} />
                          </button>
                          <button
                            type="button"
                            className="lg-icon-btn"
                            aria-label={`Delete alert to ${r.channel}`}
                            title="Delete alert"
                            aria-expanded={confirmId === r.id}
                            onClick={() => {
                              remove.reset()
                              setConfirmId(confirmId === r.id ? null : r.id)
                            }}
                          >
                            <IconTrash size={16} stroke={1.7} />
                          </button>
                        </span>
                      </div>
                      {confirmId === r.id && (
                        <ConfirmStrip
                          text={
                            <>
                              Delete the {r.threshold_pct}% alert to <span className="lg-id">{r.channel}</span>? Notifications
                              for this rule stop immediately.
                            </>
                          }
                          confirmLabel="Delete alert"
                          pendingLabel="Deleting…"
                          pending={remove.isPending}
                          error={remove.error ? trpcErrorMessage(remove.error, 'Alert not deleted. Try again.') : null}
                          onCancel={() => setConfirmId(null)}
                          onConfirm={() => remove.mutate({ id: r.id })}
                        />
                      )}
                    </Fragment>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </Section>

      <Section title="Recently fired" meta={<SampleBadge title="Sample data. Alert delivery history is not recorded by the backend yet." />}>
        <div className="lg-th" style={{ display: 'grid', gridTemplateColumns: '20px minmax(0, 1.4fr) minmax(0, 1fr) 140px', gap: 14, height: 36, alignItems: 'center', padding: '0 6px' }}>
          <span />
          <span>What crossed</span>
          <span>Sent to</span>
          <span className="lg-r">When</span>
        </div>
        {SAMPLE_ALERT_HISTORY.map((h) => (
          <div
            key={h.id}
            className="lg-row"
            style={{ display: 'grid', gridTemplateColumns: '20px minmax(0, 1.4fr) minmax(0, 1fr) 140px', gap: 14, alignItems: 'center', minHeight: 48, padding: '0 6px', fontSize: 13.5 }}
          >
            {h.delivered ? (
              <IconCircleCheck size={16} stroke={2} color="var(--t3)" aria-label="Delivered" />
            ) : (
              <IconAlertTriangle size={16} stroke={2} color="var(--err)" aria-label="Delivery failed" />
            )}
            <span className="lg-ellip">
              <span className={h.subject === 'Workspace' ? undefined : 'lg-id'}>{h.subject}</span> passed{' '}
              <span className="lg-num">{h.threshold}%</span> of its cap
              {!h.delivered && <span style={{ color: 'var(--err)' }}>. Delivery failed</span>}
            </span>
            <span className="lg-id lg-ellip lg-2" title={h.channel}>
              {h.channel}
            </span>
            <span className="lg-num lg-r lg-muted" style={{ fontSize: 12.5 }}>
              {h.at}
            </span>
          </div>
        ))}
      </Section>

      {drawer && <AlertDrawer rule={drawer === 'new' ? null : drawer} onClose={onCloseDrawer} />}
    </>
  )
}

function AlertDrawer({ rule, onClose }: { rule: AlertRule | null; onClose: () => void }) {
  const utils = trpc.useUtils()
  const [channel, setChannel] = useState(rule?.channel ?? '')
  const [threshold, setThreshold] = useState(rule?.threshold_pct ?? 80)
  const [cooldown, setCooldown] = useState(rule?.cooldown_min ?? 60)

  const done = () => {
    void utils.alertConfig.listAlertConfigs.invalidate()
    onClose()
  }
  const create = trpc.alertConfig.createAlertConfig.useMutation({ onSuccess: done })
  const update = trpc.alertConfig.updateAlertConfig.useMutation({ onSuccess: done })
  const pending = create.isPending || update.isPending
  const failed = create.error ?? update.error
  const error = failed ? trpcErrorMessage(failed, 'Alert not saved. Try again.') : null

  // Keep values saved outside the preset lists selectable when editing.
  const thresholds = THRESHOLD_OPTIONS.includes(threshold) ? THRESHOLD_OPTIONS : [...THRESHOLD_OPTIONS, threshold].sort((a, b) => a - b)
  const cooldowns = COOLDOWN_OPTIONS.some((o) => o.value === cooldown)
    ? COOLDOWN_OPTIONS
    : [...COOLDOWN_OPTIONS, { label: cooldownLabel(cooldown), value: cooldown }].sort((a, b) => a.value - b.value)

  return (
    <FormDrawer eyebrow="Alerts" title={rule ? 'Edit alert' : 'New alert'} onClose={onClose}>
      <form
        style={{ display: 'flex', flexDirection: 'column', flex: 1 }}
        onSubmit={(e) => {
          e.preventDefault()
          const body = { channel: channel.trim(), thresholdPct: threshold, cooldownMin: cooldown }
          if (rule) update.mutate({ id: rule.id, ...body })
          else create.mutate(body)
        }}
      >
        <div className="lg-drawer-sec" style={{ gap: 18, borderBottom: 0 }}>
          {error && <Notice>{error}</Notice>}
          <Field id="al-channel" label="Send to" hint="An email address, or an https:// webhook URL.">
            <input
              id="al-channel"
              required
              maxLength={500}
              autoFocus
              autoComplete="off"
              className="lg-id"
              style={inputStyle}
              placeholder="ops@company.com or https://hooks.example.com/…"
              value={channel}
              aria-describedby="al-channel-hint"
              onChange={(e) => setChannel(e.target.value)}
            />
          </Field>
          <Field id="al-threshold" label="When spend reaches" hint="Checked against each capped key and the workspace cap.">
            <select
              id="al-threshold"
              style={inputStyle}
              value={threshold}
              aria-describedby="al-threshold-hint"
              onChange={(e) => setThreshold(Number(e.target.value))}
            >
              {thresholds.map((p) => (
                <option key={p} value={p}>
                  {p}% of cap
                </option>
              ))}
            </select>
          </Field>
          <Field id="al-cooldown" label="Repeat at most every" hint="Stops the same alert from firing again inside this window.">
            <select
              id="al-cooldown"
              style={inputStyle}
              value={cooldown}
              aria-describedby="al-cooldown-hint"
              onChange={(e) => setCooldown(Number(e.target.value))}
            >
              {cooldowns.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <DrawerFoot>
          <button type="button" className="lg-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="lg-btn" data-variant="primary" disabled={pending || !channel.trim()}>
            {pending ? 'Saving…' : rule ? 'Save changes' : 'Create alert'}
          </button>
        </DrawerFoot>
      </form>
    </FormDrawer>
  )
}
