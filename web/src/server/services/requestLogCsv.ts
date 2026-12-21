import type { RequestLogExportRow } from '@tokenlens/shared/clickhouse/queries'

// Pure CSV formatting for the request log export (RFC 4180, CRLF line ends).
// Type-only import above: this module never loads the ClickHouse client.

/** Column order matches the Requests page table, so nothing is lost. */
export const REQUEST_LOG_CSV_COLUMNS = [
  'time_utc',
  'request_id',
  'provider',
  'model',
  'status',
  'tokens_in',
  'tokens_out',
  'latency_ms',
  'cost_usd',
  'env',
  'feature',
  'customer',
] as const

const CRLF = '\r\n'

// Spreadsheet apps evaluate cells that start with these as formulas.
const FORMULA_TRIGGER = /^[=+\-@\t\r]/
const NEEDS_QUOTES = /[",\r\n]/

/**
 * A text cell: formula triggers are neutralised with a leading single quote,
 * then the value is quoted (inner quotes doubled) if it contains a comma,
 * quote, CR or LF.
 */
export function csvText(value: string): string {
  const safe = FORMULA_TRIGGER.test(value) ? `'${value}` : value
  return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** A numeric cell: unquoted, never in exponent notation; empty if not finite. */
export function csvNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  const plain = String(value)
  if (!/e/i.test(plain)) return plain
  // Shift the decimal point of the shortest round-trip digits, so the value
  // stays exact: 1.5e-7 -> 0.00000015 (toFixed would print binary noise).
  const [mantissa = '', exponent = '0'] = plain.toLowerCase().split('e')
  const negative = mantissa.startsWith('-')
  const [intPart = '', fracPart = ''] = mantissa.replace('-', '').split('.')
  const digits = intPart + fracPart
  const point = intPart.length + Number(exponent)
  const out =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`
  return (negative ? '-' : '') + out
}

const CLICKHOUSE_UTC = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

/** ClickHouse UTC 'YYYY-MM-DD HH:mm:ss.SSS' as ISO 8601 'YYYY-MM-DDTHH:mm:ss.SSSZ'. */
export function isoUtc(value: string): string {
  const m = CLICKHOUSE_UTC.exec(value)
  if (m) return `${m[1]}T${m[2]}Z`
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toISOString()
}

export function requestLogCsvHeader(): string {
  return REQUEST_LOG_CSV_COLUMNS.join(',') + CRLF
}

export function requestLogCsvLine(r: RequestLogExportRow): string {
  return (
    [
      csvText(isoUtc(r.createdAt)),
      csvText(r.requestId),
      csvText(r.provider),
      csvText(r.model),
      csvNumber(r.statusCode),
      csvNumber(r.tokensIn),
      csvNumber(r.tokensOut),
      csvNumber(r.latencyMs),
      csvNumber(r.costUsd),
      csvText(r.envTag),
      csvText(r.featureTag),
      csvText(r.userIdTag),
    ].join(',') + CRLF
  )
}

/** e.g. tokenlens-requests-30d-2026-12-03.csv (date is the UTC export day). */
export function requestLogExportFilename(days: number, now: Date = new Date()): string {
  return `tokenlens-requests-${days}d-${now.toISOString().slice(0, 10)}.csv`
}
