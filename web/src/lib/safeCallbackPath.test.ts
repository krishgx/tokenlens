import { describe, test, expect } from 'bun:test'
import { safeCallbackPath } from './safeCallbackPath.ts'

describe('safeCallbackPath', () => {
  test.each([
    ['/invite/abc123'],
    ['/dashboard'],
    ['/dashboard/settings?tab=team'],
    ['/invite/abc#top'],
    ['/'],
  ])('accepts same-origin path %p', (path) => {
    expect(safeCallbackPath(path)).toBe(path)
  })

  test.each([
    [undefined],
    [null],
    [''],
    ['dashboard'],
    ['https://evil.com'],
    ['//evil.com'],
    ['///evil.com'],
    ['/\\evil.com'],
    ['\\\\evil.com'],
    ['/invite//x'],
    ['javascript:alert(1)'],
    ['/javascript:alert(1)'],
    ['/redirect?to=https://evil.com'],
    ['/\t/evil.com'],
    ['/\n/evil.com'],
    ['/a\u0000b'],
    ['/a\u007Fb'],
    [`/${'a'.repeat(2048)}`],
  ])('rejects %p and falls back to /dashboard', (raw) => {
    expect(safeCallbackPath(raw)).toBe('/dashboard')
  })
})
