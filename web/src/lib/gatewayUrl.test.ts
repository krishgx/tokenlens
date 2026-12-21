import { describe, test, expect } from 'bun:test'
import { gatewayBaseUrl } from './gatewayUrl.ts'

describe('gatewayBaseUrl', () => {
  test.each([
    ['http://localhost:8787', 'http://localhost:8787/v1'],
    ['http://localhost:8787/', 'http://localhost:8787/v1'],
    ['http://localhost:8787///', 'http://localhost:8787/v1'],
    ['https://gw.example.com/v1', 'https://gw.example.com/v1'],
    ['https://gw.example.com/v1/', 'https://gw.example.com/v1'],
    ['  https://gw.example.com  ', 'https://gw.example.com/v1'],
  ])('%p becomes %p', (origin, expected) => {
    expect(gatewayBaseUrl(origin)).toBe(expected)
  })

  test.each([[''], ['   '], ['/']])('falls back to the hosted gateway for %p', (origin) => {
    expect(gatewayBaseUrl(origin)).toBe('https://gateway.tokenlens.ai/v1')
  })
})
