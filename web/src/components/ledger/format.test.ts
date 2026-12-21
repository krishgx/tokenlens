import { describe, test, expect } from 'bun:test'
import { moneyAxis, niceScale, utcDate } from './format.ts'

describe('niceScale + moneyAxis', () => {
  test.each([
    [0, ['$0', '$1']],
    [0.4, ['$0', '$0.10', '$0.20', '$0.30', '$0.40']],
    [1, ['$0', '$0.25', '$0.50', '$0.75', '$1']],
    [3, ['$0', '$1', '$2', '$3']],
    [100, ['$0', '$25', '$50', '$75', '$100']],
    [12_345, ['$0', '$5K', '$10K', '$15K']],
  ])('max %p labels as %p', (value, labels) => {
    const { ticks } = niceScale(value)
    expect(ticks.map(moneyAxis)).toEqual(labels)
  })

  test.each([0, 0.004, 0.4, 1, 1.1, 3, 9.5, 100, 999, 1_234, 12_345, 250_000])(
    'labels for max %p are distinct, ascending, and cover the value',
    (value) => {
      const { max, ticks } = niceScale(value)
      const labels = ticks.map(moneyAxis)
      expect(new Set(labels).size).toBe(labels.length)
      for (let i = 1; i < ticks.length; i++) expect(ticks[i]!).toBeGreaterThan(ticks[i - 1]!)
      expect(max).toBeGreaterThanOrEqual(value)
    },
  )
})

describe('moneyAxis', () => {
  test.each([
    [0, '$0'],
    [0.001, '$0.001'],
    [0.5, '$0.50'],
    [2.5, '$2.50'],
    [7.5, '$7.50'],
    [900, '$900'],
    [1500, '$1.5K'],
    [1250, '$1.25K'],
    [20_000, '$20K'],
  ])('%p → %p', (n, label) => {
    expect(moneyAxis(n)).toBe(label)
  })
})

describe('utcDate', () => {
  test('formats on the UTC day, whatever the local time zone', () => {
    expect(utcDate('2026-12-02T23:30:00Z')).toBe('Dec 2, 2026')
    expect(utcDate(new Date(Date.UTC(2026, 11, 3, 0, 15)))).toBe('Dec 3, 2026')
  })

  test('reports an unparseable date as Unknown', () => {
    expect(utcDate('not a date')).toBe('Unknown')
  })
})
