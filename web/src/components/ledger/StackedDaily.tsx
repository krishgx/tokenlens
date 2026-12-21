'use client'

import { useState } from 'react'
import { longDay, moneyAxis, money, niceScale, shortDay } from './format.ts'
import { XAxis, axisLabelIndexes } from './primitives.tsx'

export type StackSeries = { key: string; label: string; color: string }
export type StackDay = { day: string; parts: number[] }

/**
 * Daily columns stacked by series, with a 7-day trailing average line, a
 * labelled peak, a faded partial "today", and a hover/focus tooltip. Series
 * index 0 sits at the bottom of each column.
 */
export function StackedDaily({
  days,
  series,
  height = 240,
  partialLast = true,
  showAverage = true,
  label,
}: {
  days: StackDay[]
  series: StackSeries[]
  height?: number
  partialLast?: boolean
  showAverage?: boolean
  label: string
}) {
  const [hov, setHov] = useState<number | null>(null)
  const n = days.length
  const totals = days.map((d) => d.parts.reduce((a, b) => a + b, 0))
  const { max, ticks: asc } = niceScale(Math.max(...totals, 0) * 1.08)
  const ticks = [...asc].reverse()
  const lastFull = partialLast ? n - 2 : n - 1

  const avgs = totals.map((_, i) => {
    const from = Math.max(0, i - 6)
    const slice = totals.slice(from, i + 1)
    return slice.reduce((a, b) => a + b, 0) / slice.length
  })
  const avgPath =
    showAverage && lastFull > 0
      ? 'M' +
        avgs
          .slice(0, lastFull + 1)
          .map((a, i) => `${(((i + 0.5) * 1000) / n).toFixed(1)} ${(height - (a / max) * height).toFixed(1)}`)
          .join(' L')
      : null

  let peak = -1
  totals.forEach((t, i) => {
    if (i <= lastFull && (peak < 0 || t > (totals[peak] ?? 0))) peak = i
  })

  const labelIdx = axisLabelIndexes(n)
  const tipLeft = hov != null ? ((hov + 0.5) / n) * 100 : 0

  return (
    <figure style={{ margin: 0 }} aria-label={label}>
      <div className="lg-plot">
        <div className="lg-yaxis lg-num" style={{ height: height + 20 }}>
          {ticks.map((t) => (
            <span key={t} style={{ top: 20 + height - (t / max) * height }}>
              {moneyAxis(t)}
            </span>
          ))}
        </div>
        <div>
          <div className="lg-canvas" style={{ height: height + 20 }} onMouseLeave={() => setHov(null)}>
            <svg viewBox={`0 0 1000 ${height + 20}`} preserveAspectRatio="none" aria-hidden>
              {ticks.filter((t) => t > 0).map((t) => (
                <path
                  key={t}
                  d={`M0 ${(20 + height - (t / max) * height + 0.5).toFixed(1)}H1000`}
                  stroke="var(--grid)"
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path d={`M0 ${height + 19.5}H1000`} stroke="var(--axis)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="lg-cols-chart" style={{ top: 20 }}>
              {days.map((d, i) => {
                const total = totals[i] ?? 0
                const partial = partialLast && i === n - 1
                return (
                  <button
                    key={d.day}
                    type="button"
                    className="lg-col"
                    data-on={hov === i}
                    aria-label={`${longDay(d.day)}, ${money(total)}${partial ? ', so far today' : ''}`}
                    onMouseEnter={() => setHov(i)}
                    onFocus={() => setHov(i)}
                    onBlur={() => setHov(null)}
                  >
                    {total > 0 && (
                      <span className="lg-stk" style={{ height: `${(total / max) * 100}%`, opacity: partial ? 0.45 : 1 }}>
                        {[...series.keys()].reverse().map((s) => {
                          const v = d.parts[s] ?? 0
                          return v > 0 ? (
                            <span key={s} style={{ flex: `${v} 1 0px`, background: series[s]?.color }} />
                          ) : null
                        })}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            {avgPath && (
              <svg
                viewBox={`0 0 1000 ${height}`}
                preserveAspectRatio="none"
                style={{ top: 20, height, pointerEvents: 'none' }}
                aria-hidden
              >
                <path d={avgPath} fill="none" stroke="var(--bg)" strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                <path d={avgPath} fill="none" stroke="var(--t1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </svg>
            )}
            {peak >= 0 && (totals[peak] ?? 0) > 0 && hov == null && (
              <span
                className="lg-ann lg-num"
                style={{
                  left: `${((peak + 0.5) / n) * 100}%`,
                  top: 20 + height - ((totals[peak] ?? 0) / max) * height - 20,
                  transform: 'translateX(-50%)',
                  fontWeight: 500,
                  color: 'var(--t1)',
                }}
              >
                {money(totals[peak] ?? 0)}
              </span>
            )}
            {partialLast && n > 1 && hov == null && (totals[n - 1] ?? 0) > 0 && (
              <span
                className="lg-ann"
                style={{
                  left: `${((n - 0.5) / n) * 100}%`,
                  top: 20 + height - ((totals[n - 1] ?? 0) / max) * height - 20,
                  transform: 'translateX(-50%)',
                  fontSize: 11.5,
                  color: 'var(--t3)',
                }}
              >
                partial
              </span>
            )}
            {hov != null && days[hov] && (
              <div
                className="lg-tip lg-num"
                role="status"
                style={{
                  top: 44,
                  left: `${tipLeft}%`,
                  transform: hov >= n / 2 ? 'translateX(calc(-100% - 16px))' : 'translateX(16px)',
                }}
              >
                <div className="lg-tip-row lg-tip-total">
                  <span>
                    {longDay(days[hov].day)}
                    {partialLast && hov === n - 1 ? ' (so far)' : ''}
                  </span>
                  <span>{money(totals[hov] ?? 0)}</span>
                </div>
                {series.map((s, si) => (
                  <div key={s.key} className="lg-tip-row">
                    <span>
                      <span className="lg-swatch" style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
                      <span className="lg-ellip">{s.label}</span>
                    </span>
                    <span>{money(days[hov]?.parts[si] ?? 0)}</span>
                  </div>
                ))}
                {showAverage && (
                  <div className="lg-tip-row lg-tip-foot">
                    <span>7-day average</span>
                    <span>{money(avgs[hov] ?? 0)}</span>
                  </div>
                )}
              </div>
            )}
          </div>
          <XAxis
            labels={labelIdx.map((i) => ({
              at: (i + 0.5) / n,
              text: partialLast && i === n - 1 ? 'Today' : shortDay(days[i]?.day ?? ''),
            }))}
          />
        </div>
      </div>
    </figure>
  )
}
