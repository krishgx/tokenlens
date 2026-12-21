import { describe, test, expect } from 'bun:test'
import { toClickhouseDateTime64 } from './timestamp.ts'

describe('toClickhouseDateTime64', () => {
  test('converts an ISO string to UTC with milliseconds', () => {
    expect(toClickhouseDateTime64('2026-12-02T21:57:00.123Z')).toBe('2026-12-02 21:57:00.123')
  })

  test('normalizes ISO strings with an offset to UTC', () => {
    expect(toClickhouseDateTime64('2026-12-02T23:57:00.123+02:00')).toBe('2026-12-02 21:57:00.123')
  })

  test('accepts a Date', () => {
    expect(toClickhouseDateTime64(new Date(Date.UTC(2026, 0, 5, 3, 4, 5, 6)))).toBe('2026-01-05 03:04:05.006')
  })

  test('throws on unparseable input', () => {
    expect(() => toClickhouseDateTime64('not-a-date')).toThrow(RangeError)
  })
})
