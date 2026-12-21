'use client'

import { IconAlertCircle, IconArrowDown, IconArrowUp, IconRefresh } from '@tabler/icons-react'

export function Section({
  title,
  count,
  meta,
  action,
  soft = false,
  className,
  style,
  children,
  id,
}: {
  title: string
  count?: number | string | undefined
  meta?: React.ReactNode
  action?: React.ReactNode
  soft?: boolean
  className?: string | undefined
  style?: React.CSSProperties | undefined
  children: React.ReactNode
  id?: string | undefined
}) {
  const headingId = id ?? `sec-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return (
    <section className={`lg-sec${className ? ` ${className}` : ''}`} aria-labelledby={headingId} style={style}>
      <div className="lg-sec-h" data-soft={soft || undefined}>
        <h2 id={headingId}>
          {title}
          {count != null && <span className="lg-sec-meta lg-num">{count}</span>}
        </h2>
        {(meta || action) && (
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
            {meta && <span className="lg-sec-meta">{meta}</span>}
            {action}
          </div>
        )}
      </div>
      {children}
    </section>
  )
}

export type Tone = 'neutral' | 'bad' | 'muted'

export function Delta({
  value,
  direction,
  tone = 'neutral',
}: {
  value: string
  direction?: 'up' | 'down' | null
  tone?: Tone
}) {
  return (
    <span className="lg-delta lg-num" data-tone={tone}>
      {direction === 'up' && <IconArrowUp size={12} stroke={2.4} aria-label="up" />}
      {direction === 'down' && <IconArrowDown size={12} stroke={2.4} aria-label="down" />}
      {value}
    </span>
  )
}

/** A 30-point trend line: muted history, last 7 points in the accent. */
export function Sparkline({ values, tone = 'accent' }: { values: number[]; tone?: 'accent' | 'bad' }) {
  if (values.length < 2) return null
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const range = hi - lo || 1
  const pts = values.map((v, i) => [(i * 100) / (values.length - 1), 27 - ((v - lo) / range) * 24] as const)
  const line = 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')
  const tail = 'M' + pts.slice(-7).map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')
  const color = tone === 'bad' ? 'var(--err)' : 'var(--accent)'
  const endY = pts[pts.length - 1]?.[1] ?? 15
  return (
    <div className="lg-spark" aria-hidden>
      <svg viewBox="0 0 100 30" preserveAspectRatio="none">
        <path d={`${line} L100 30 L0 30 Z`} fill={color} fillOpacity={0.08} />
        <path d={line} fill="none" stroke="var(--prior)" strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <path d={tail} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="lg-spark-dot" style={{ top: endY, background: color }} />
    </div>
  )
}

export type StatItem = {
  label: string
  value: string
  delta?: { value: string; direction?: 'up' | 'down' | null; tone?: Tone } | null
  spark?: number[]
  sparkTone?: 'accent' | 'bad'
  sample?: boolean
}

export function StatStrip({ items, top = false, size }: { items: StatItem[]; top?: boolean; size?: 'sm' }) {
  return (
    <div className="lg-strip" data-top={top || undefined}>
      {items.map((it) => (
        <div key={it.label} className="lg-kc" data-size={size}>
          <span className="lg-kc-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {it.label}
            {it.sample && <SampleBadge />}
          </span>
          <span className="lg-kc-value">{it.value}</span>
          {it.delta && <Delta {...it.delta} />}
          {it.spark && it.spark.length > 1 && <Sparkline values={it.spark} tone={it.sparkTone ?? 'accent'} />}
        </div>
      ))}
    </div>
  )
}

export function StatStripSkeleton({ labels, top = false }: { labels: string[]; top?: boolean }) {
  return (
    <div className="lg-strip" data-top={top || undefined} role="status" aria-label="Loading figures">
      {labels.map((l) => (
        <div key={l} className="lg-kc">
          <span className="lg-kc-label">{l}</span>
          <span className="lg-skel" style={{ height: 30, width: '70%', marginTop: 2 }} />
          <span className="lg-skel" style={{ height: 10, width: '45%', marginTop: 4 }} />
        </div>
      ))}
    </div>
  )
}

export function SampleBadge({ title = 'Sample data. This section is not connected to the backend yet.' }: { title?: string }) {
  return (
    <span className="lg-sample" title={title}>
      Sample
    </span>
  )
}

export function Meter({ pct, color, tick }: { pct: number; color: string; tick?: number }) {
  return (
    <span className="lg-track" aria-hidden>
      <span style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: color }} />
      {tick != null && <span className="lg-track-tick" style={{ left: `${tick}%` }} />}
    </span>
  )
}

export function Skel({ w = '100%', h = 14 }: { w?: number | string; h?: number }) {
  return <span className="lg-skel" style={{ display: 'block', width: w, height: h }} aria-hidden />
}

export function SectionError({
  title = "Couldn't load this section",
  detail = 'The analytics query failed. Requests are still being proxied and logged.',
  onRetry,
}: {
  title?: string
  detail?: string
  onRetry?: () => void
}) {
  return (
    <div className="lg-error" role="alert">
      <IconAlertCircle size={18} stroke={2} color="var(--err)" aria-hidden />
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
        {onRetry && (
          <button type="button" className="lg-btn" data-variant="primary" onClick={onRetry}>
            <IconRefresh size={14} stroke={2} aria-hidden />
            Try again
          </button>
        )}
      </div>
    </div>
  )
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="lg-state">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

/**
 * Which marks get a label: all of them when there are only a few, otherwise
 * first, last and three spread between, with no repeats.
 */
export function axisLabelIndexes(count: number): number[] {
  if (count <= 0) return []
  if (count <= 7) return Array.from({ length: count }, (_, i) => i)
  const last = count - 1
  const picks = [0, Math.round(last / 4), Math.round(last / 2), Math.round((last * 3) / 4), last]
  return [...new Set(picks)]
}

/**
 * Labels under a chart, each centred on the mark it names. `at` is the centre of
 * that mark as a fraction of the plot width. Labels near either edge hug the
 * edge so they never spill outside the plot.
 */
export function XAxis({ labels }: { labels: { at: number; text: string }[] }) {
  return (
    <div className="lg-xaxis lg-num">
      {labels.map((l) => (
        <span
          key={`${l.at}-${l.text}`}
          style={{ ['--at' as string]: `${l.at * 100}%`, textAlign: l.at < 0.04 ? 'left' : l.at > 0.96 ? 'right' : 'center' }}
        >
          {l.text}
        </span>
      ))}
    </div>
  )
}
