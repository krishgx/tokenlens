// ClickHouse DateTime64(3) columns accept 'YYYY-MM-DD HH:mm:ss.SSS' in
// JSONEachRow input, but reject ISO 8601 ('...T...Z'). Queue payloads and the
// rest of the app keep ISO strings; convert only at the ClickHouse boundary.

/**
 * Formats an ISO 8601 string or Date as a UTC ClickHouse DateTime64(3) literal,
 * e.g. '2026-12-02T21:57:00.123Z' -> '2026-12-02 21:57:00.123'.
 * Throws on unparseable input so a bad value fails loudly at its source
 * instead of poisoning a whole ClickHouse insert batch.
 */
export function toClickhouseDateTime64(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid timestamp for ClickHouse: ${String(value)}`)
  }
  // toISOString() is always UTC with millisecond precision.
  return date.toISOString().replace('T', ' ').replace('Z', '')
}
