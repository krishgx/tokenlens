// Formatting and date helpers shared by the Ledger pages. ClickHouse buckets
// days in UTC (toDate(created_at)), so every day key here is a UTC date too.

export function money(n: number, digits = 2): string {
  const sign = n < 0 ? '−' : ''
  return `${sign}$${Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`
}

/** Money with precision that suits the magnitude: $0.0074, $12.40, $1,284. */
export function moneyAuto(n: number): string {
  const abs = Math.abs(n)
  if (abs === 0) return '$0'
  if (abs < 0.01) return money(n, 5)
  if (abs < 1) return money(n, 4)
  if (abs >= 10_000) return money(n, 0)
  return money(n, 2)
}

/** Fewest decimals (min 2, max 6) that show `n` without rounding it away. */
function centsDigits(n: number): number {
  for (let d = 2; d < 6; d++) {
    if (Math.abs(Number(n.toFixed(d)) - n) < 1e-9) return d
  }
  return 6
}

/**
 * Compact money for axes: $0.25, $2.50, $900, $1.5K, $20K. Whole dollars drop
 * the cents; fractional ticks keep them so small scales stay distinct.
 */
export function moneyAxis(n: number): string {
  if (n >= 1000) {
    const k = Number((n / 1000).toFixed(2))
    return `$${k}K`
  }
  const r = Number(n.toFixed(6))
  if (Number.isInteger(r)) return `$${r}`
  return `$${r.toFixed(centsDigits(r))}`
}

const DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

/** Calendar date on the dashboard's UTC day: 'Dec 2, 2026'. */
export function utcDate(d: Date | string | number): string {
  const date = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(date.getTime())) return 'Unknown'
  return DATE_FMT.format(date)
}

export function int(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** 4,280,000,000 → 4.28B; 384,600,000 → 384.6M; 12,900 → 12.9K. */
export function compact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1)}K`
  return int(n)
}

export function ms(n: number): string {
  return `${int(n)} ms`
}

export function pct(n: number, digits = 1): string {
  return `${n.toFixed(digits)}%`
}

export function utcIso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** '2026-11-12' → 'Nov 12' */
export function shortDay(iso: string): string {
  const [, m, d] = iso.split('-').map(Number)
  return `${MONTHS[(m ?? 1) - 1]} ${d}`
}

/** '2026-11-12' → 'Thu, Nov 12' */
export function longDay(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`)
  return `${DOW[date.getUTCDay()]}, ${shortDay(iso)}`
}

export function isWeekend(iso: string): boolean {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay()
  return day === 0 || day === 6
}

/** The last `days` UTC dates ending today, oldest first. */
export function lastDays(days: number, now = new Date()): string[] {
  const out: string[] = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i))
    out.push(utcIso(d))
  }
  return out
}

export type MonthInfo = {
  /** 'YYYY-MM' */
  key: string
  label: string
  dayOfMonth: number
  daysInMonth: number
  /** Fraction of today already elapsed, 0..1 */
  todayElapsed: number
  /** ISO dates for every day of the month */
  dates: string[]
}

export function monthInfo(now = new Date()): MonthInfo {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  const dates = Array.from({ length: daysInMonth }, (_, i) => utcIso(new Date(Date.UTC(y, m, i + 1))))
  const midnight = Date.UTC(y, m, now.getUTCDate())
  return {
    key: `${y}-${String(m + 1).padStart(2, '0')}`,
    label: new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }),
    dayOfMonth: now.getUTCDate(),
    daysInMonth,
    todayElapsed: Math.min(1, Math.max(0, (now.getTime() - midnight) / 86_400_000)),
    dates,
  }
}

/** Rounds up to a clean axis maximum: 1, 2, 2.5, 5 × 10^k. */
export function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(v)))
  const f = v / exp
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 3 ? 3 : f <= 5 ? 5 : 10
  return step * exp
}

/** Clean axis: a 1/2/2.5/5 × 10^k step, about `target` intervals, max on a step. */
export function niceScale(value: number, target = 4): { max: number; ticks: number[] } {
  if (value <= 0) return { max: 1, ticks: [0, 1] }
  const raw = value / target
  const exp = Math.pow(10, Math.floor(Math.log10(raw)))
  const f = raw / exp
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp
  const max = Math.ceil(value / step - 1e-9) * step
  const ticks: number[] = []
  for (let t = 0; t <= max + step / 2; t += step) ticks.push(Number(t.toFixed(10)))
  return { max, ticks }
}

/** Relative change, or null when there is nothing to compare against. */
export function change(current: number, prior: number): number | null {
  if (!prior) return null
  return (current - prior) / prior
}

export function signedPct(c: number): string {
  const v = Math.abs(c * 100)
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)}%`
}

export function utcTime(iso: string): string {
  // ClickHouse returns 'YYYY-MM-DD HH:MM:SS.mmm' in UTC.
  const t = iso.includes('T') ? iso.split('T')[1] ?? '' : iso.split(' ')[1] ?? ''
  return t.replace('Z', '').slice(0, 12)
}
