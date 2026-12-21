import { describe, test, expect } from 'bun:test'
import { trpcErrorMessage } from './trpcErrorMessage.ts'

const zodMessage = JSON.stringify(
  [
    { code: 'custom', message: 'Webhook URLs must use https://', path: ['channel'] },
    { code: 'invalid_string', message: 'Second issue', path: ['name'] },
  ],
  null,
  2,
)

describe('trpcErrorMessage', () => {
  test('returns the first Zod issue message', () => {
    expect(trpcErrorMessage({ message: zodMessage })).toBe('Webhook URLs must use https://')
  })

  test('skips issues without a message', () => {
    const msg = JSON.stringify([{ code: 'custom' }, { code: 'custom', message: 'Name is required' }])
    expect(trpcErrorMessage({ message: msg })).toBe('Name is required')
  })

  test('returns a plain server message as is', () => {
    expect(trpcErrorMessage(new Error('Invite already sent to this email'))).toBe('Invite already sent to this email')
  })

  test.each([
    [null],
    [undefined],
    ['a string'],
    [{}],
    [{ message: '' }],
    [{ message: '   ' }],
    [{ message: 42 }],
  ])('falls back when there is no usable message (%p)', (err) => {
    expect(trpcErrorMessage(err, 'Could not save.')).toBe('Could not save.')
  })

  test.each([['[not json'], ['[]'], ['[{"code":"custom"}]'], ['{"a":1}']])(
    'never shows raw JSON it cannot read (%p)',
    (message) => {
      expect(trpcErrorMessage({ message }, 'Could not save.')).toBe('Could not save.')
    },
  )

  test('has a default fallback', () => {
    expect(trpcErrorMessage(null)).toBe('Something went wrong. Try again.')
  })
})
