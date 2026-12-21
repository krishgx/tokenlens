export const DEFAULT_CALLBACK_PATH = '/dashboard'

// Any ASCII control character (including tab, CR, LF) or DEL. Browsers strip
// some of these while parsing URLs, which can turn "/\t/evil.com" into "//evil.com".
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/
// A URL scheme such as "javascript:" or "https:" anywhere in the value.
const SCHEME = /[a-z][a-z0-9+.-]*:/i

/**
 * Returns `raw` only when it is a same-origin relative path that is safe to
 * redirect to after sign-in; otherwise returns `/dashboard`.
 *
 * Accepted: starts with exactly one "/", and contains no "//", no backslash,
 * no control characters and no URL scheme.
 */
export function safeCallbackPath(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return DEFAULT_CALLBACK_PATH
  if (!raw.startsWith('/')) return DEFAULT_CALLBACK_PATH
  if (raw.includes('//') || raw.includes('\\')) return DEFAULT_CALLBACK_PATH
  if (CONTROL_CHARS.test(raw) || SCHEME.test(raw)) return DEFAULT_CALLBACK_PATH
  return raw
}
