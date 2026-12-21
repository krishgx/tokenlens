'use client'

import { IconAlertTriangle } from '@tabler/icons-react'
import { moneyAxis, money, niceScale, shortDay } from './format.ts'
import { XAxis } from './primitives.tsx'

export type Projection = { mid: number; low: number; high: number; ratePerDay: number }

const H = 236

/**
 * Running total for the month against the cap: actual line, projected range
 * cone, even-pace guide, milestone pins, an over-cap zone, and a daily strip.
 * `daily` holds one value per elapsed day, today last (partial).
 */
export function BurnChart({
  daily,
  dates,
  cap,
  projection,
}: {
  daily: number[]
  dates: string[]
  cap: number | null
  projection: Projection
}) {
  const D = dates.length
  const today = daily.length - 1
  const cum: number[] = []
  daily.reduce((acc, v, i) => (cum[i] = acc + v), 0)
  const mtd = cum[today] ?? 0

  const top = Math.max(cap ? cap * 1.2 : 0, projection.high * 1.1, mtd * 1.1, 1)
  const { max, ticks: scaleTicks } = niceScale(top, 4)
  const y = (v: number) => H - (v / max) * H
  const xPct = (i: number) => (D > 1 ? (i / (D - 1)) * 100 : 0)
  const x = (i: number) => (D > 1 ? (i / (D - 1)) * 1000 : 0)

  const line = cum.length ? 'M' + cum.map((v, i) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' L') : ''
  const area = cum.length ? `${line} L${x(today).toFixed(1)} ${H} L0 ${H} Z` : ''
  const endX = x(D - 1)
  const proj = `M${x(today).toFixed(1)} ${y(mtd).toFixed(1)} L${endX.toFixed(1)} ${y(projection.mid).toFixed(1)}`
  const cone = `M${x(today).toFixed(1)} ${y(mtd).toFixed(1)} L${endX.toFixed(1)} ${y(projection.high).toFixed(1)} L${endX.toFixed(1)} ${y(projection.low).toFixed(1)} Z`
  // The month-end label sits under the projected range. That range's lower edge
  // slopes down to the left, so the label drops by the edge's fall across its own
  // width (slope = rise in px over run in plot widths), keeping it clear at any size.
  const END_LABEL_W = 56
  const coneRise = Math.max(0, y(mtd) - y(projection.low))
  const coneRunPct = D > 1 ? ((D - 1 - today) / (D - 1)) * 100 : 0
  const capY = cap ? y(cap) : null
  const endLabelBase = y(projection.low) + 4
  const endLabelSloped = `calc(${endLabelBase.toFixed(1)}px + ${END_LABEL_W}px * tan(atan2(${coneRise.toFixed(1)}px, ${coneRunPct.toFixed(2)}cqw)))`
  // If the label would straddle the cap line, drop it just below the line instead.
  const END_LABEL_H = 34
  const straddlesCap = capY != null && endLabelBase < capY + 2 && endLabelBase + END_LABEL_H + 14 > capY
  const endLabelTop = `min(${H - 40}px, ${straddlesCap ? `max(${endLabelSloped}, ${((capY ?? 0) + 5).toFixed(1)}px)` : endLabelSloped})`
  const pace = cap ? `M0 ${y(cap / D).toFixed(1)} L1000 ${y(cap).toFixed(1)}` : null
  const ticks = scaleTicks.filter((t) => t > 0)

  // Milestones: where the running total crossed each quarter of the cap, and
  // the next one the projection expects to cross before month end.
  type Pin = { left: number; top: number; label: string; sub: string; projected: boolean }
  const pins: Pin[] = []
  if (cap) {
    let expectedShown = false
    for (const f of [0.25, 0.5, 0.75, 1]) {
      const m = cap * f
      const hit = cum.findIndex((v) => v >= m)
      if (hit >= 0) {
        pins.push({ left: xPct(hit), top: y(cum[hit] ?? 0), label: `${f * 100}% used`, sub: shortDay(dates[hit] ?? ''), projected: false })
      } else if (!expectedShown && projection.ratePerDay > 0) {
        const daysOut = (m - mtd) / projection.ratePerDay
        const idx = today + daysOut
        if (idx <= D - 1) {
          const dayIdx = Math.min(D - 1, Math.round(idx))
          pins.push({ left: xPct(idx), top: y(m), label: `${f * 100}% expected`, sub: `around ${shortDay(dates[dayIdx] ?? '')}`, projected: true })
        }
        expectedShown = true
      }
    }
  }
  // Drop labels that would sit on top of the previous one.
  const labelled = pins.filter((p, i) => i === 0 || p.left - (pins[i - 1]?.left ?? -100) > 9)

  const stripMax = Math.max(...daily, projection.ratePerDay * 1.15, 1)
  const xLabels = [0, 7, 14, 21, D - 1].filter((i) => i < D)

  return (
    <figure style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <figcaption className="lg-legend" style={{ justifyContent: 'flex-end', color: 'var(--t3)' }}>
        <span>
          <span className="lg-key-line" style={{ background: 'var(--accent)' }} />
          Spent
        </span>
        <span>
          <span className="lg-swatch" style={{ width: 14, background: 'var(--accent)', opacity: 0.16 }} />
          Projected range
        </span>
        {cap && (
          <span>
            <span style={{ width: 14, borderTop: '1.5px dashed var(--prior)', display: 'inline-block' }} />
            Even pace
          </span>
        )}
      </figcaption>
      <div className="lg-plot">
        <div className="lg-yaxis lg-num" style={{ height: H }}>
          {ticks.map((t) => (
            <span key={t} style={{ top: y(t) }}>
              {moneyAxis(t)}
            </span>
          ))}
          <span style={{ top: H }}>$0</span>
        </div>
        <div className="lg-canvas" style={{ height: H }}>
          {capY != null && capY > 2 && <div className="lg-overcap" aria-hidden style={{ height: capY }} />}
          {capY != null && capY > 24 && (
            <span className="lg-ann" style={{ right: 8, top: capY / 2 - 8, color: 'var(--err)', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <IconAlertTriangle size={12} stroke={2.2} aria-hidden />
              Over cap, requests blocked
            </span>
          )}
          <svg
            viewBox={`0 0 1000 ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`Running total ${money(mtd)} so far${cap ? ` against a ${money(cap, 0)} cap` : ''}. Projected ${money(projection.mid, 0)} by month end, range ${money(projection.low, 0)} to ${money(projection.high, 0)}.`}
          >
            {ticks.map((t) => (
              <path key={t} d={`M0 ${(y(t) + 0.5).toFixed(1)}H1000`} stroke="var(--grid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {capY != null && <path d={`M0 ${capY.toFixed(1)}H1000`} stroke="var(--err)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
            {pace && <path d={pace} fill="none" stroke="var(--prior)" strokeWidth={1.25} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
            {today < D - 1 && <path d={cone} fill="var(--accent)" fillOpacity={0.13} />}
            {area && <path d={area} fill="var(--accent)" fillOpacity={0.08} />}
            {today < D - 1 && (
              <path d={proj} fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="1 5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            )}
            {line && (
              <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            )}
            <path
              d={`M${x(today).toFixed(1)} ${(capY ?? 0).toFixed(1)}V${H}`}
              stroke="var(--t1)"
              strokeOpacity={0.35}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <path d={`M0 ${H - 0.5}H1000`} stroke="var(--axis)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </svg>
          {pins.map((p) => (
            <span key={p.label} className="lg-pin" style={{ left: `${p.left}%`, top: p.top, opacity: p.projected ? 0.7 : 1 }} />
          ))}
          {labelled.map((p) => (
            <span
              key={`l-${p.label}`}
              className="lg-ann lg-num"
              style={
                p.projected
                  ? { left: `${p.left}%`, top: p.top + 12, transform: 'translateX(-50%)', textAlign: 'center' }
                  : { left: `calc(${p.left}% + 8px)`, top: p.top + 6 }
              }
            >
              {p.label}
              <br />
              <span className="lg-muted">{p.sub}</span>
            </span>
          ))}
          <span className="lg-pin" style={{ left: `${xPct(today)}%`, top: y(mtd), width: 11, height: 11, margin: '-5.5px 0 0 -5.5px', background: 'var(--accent)' }} />
          <span className="lg-pill lg-num" style={{ left: `${Math.min(92, Math.max(8, xPct(today)))}%`, top: Math.max((capY ?? 0) + 6, y(mtd) - 64) }}>
            Today · {money(mtd, 0)}
          </span>
          {today < D - 1 && (
            <span className="lg-ann lg-ann-solid lg-num" style={{ right: 0, top: endLabelTop, textAlign: 'right', color: 'var(--t1)', fontWeight: 500 }}>
              {money(projection.mid, 0)}
              <br />
              <span className="lg-muted" style={{ fontWeight: 400 }}>
                {shortDay(dates[D - 1] ?? '')}
              </span>
            </span>
          )}
        </div>
      </div>
      <div className="lg-plot" style={{ marginTop: 4 }}>
        <span className="lg-muted" style={{ fontSize: 11.5, textAlign: 'right', alignSelf: 'end' }}>
          Daily
        </span>
        <div>
          <div className="lg-strip-bars" aria-hidden>
            {dates.map((d, i) => {
              const actual = i <= today
              const v = actual ? daily[i] ?? 0 : projection.ratePerDay
              return (
                <span
                  key={d}
                  style={{
                    height: `${Math.max(2, (v / stripMax) * 100)}%`,
                    background: actual ? 'var(--accent)' : 'var(--track)',
                  }}
                />
              )
            })}
          </div>
          <XAxis labels={xLabels.map((i) => ({ at: (i + 0.5) / D, text: shortDay(dates[i] ?? '') }))} />
        </div>
      </div>
    </figure>
  )
}
