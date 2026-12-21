import { describe, test, expect } from 'bun:test'
import { maskVirtualKeyToken, toVirtualKeyToken, VIRTUAL_KEY_PLACEHOLDER } from './virtualKeyToken.ts'

const ID = '9d34b2e1-7c4a-4f0e-9a6b-3e2f1d0cca90'

describe('toVirtualKeyToken', () => {
  test('prefixes the key id', () => {
    expect(toVirtualKeyToken(ID)).toBe(`tl-vk-${ID}`)
  })

  test('does not double the prefix', () => {
    expect(toVirtualKeyToken(`tl-vk-${ID}`)).toBe(`tl-vk-${ID}`)
  })
})

describe('maskVirtualKeyToken', () => {
  test('keeps the first and last four characters of the id', () => {
    expect(maskVirtualKeyToken(ID)).toBe('tl-vk-9d34…ca90')
  })

  test('accepts an already prefixed token', () => {
    expect(maskVirtualKeyToken(`tl-vk-${ID}`)).toBe('tl-vk-9d34…ca90')
  })

  test('reveals nothing for very short ids', () => {
    expect(maskVirtualKeyToken('abc')).toBe('tl-vk-…')
  })
})

test('placeholder uses the tl-vk- prefix', () => {
  expect(VIRTUAL_KEY_PLACEHOLDER).toBe('tl-vk-…')
})
