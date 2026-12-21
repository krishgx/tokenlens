import { DEFAULT_CALLBACK_PATH, safeCallbackPath } from '../../lib/safeCallbackPath.ts'

export type AuthSearchParams = Record<string, string | string[] | undefined>

/** Where to go after auth, plus an optional email to prefill (from invite links). */
export type AuthParams = { callbackPath: string; email: string }

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v
}

export function readAuthParams(sp: AuthSearchParams): AuthParams {
  const email = first(sp['email'])?.trim() ?? ''
  return {
    callbackPath: safeCallbackPath(first(sp['callbackUrl'])),
    email: email.length <= 254 ? email : '',
  }
}

/** Link to the other auth page that keeps the callback and email along. */
export function authHref(path: '/login' | '/register', params: AuthParams): string {
  const qs = new URLSearchParams()
  if (params.callbackPath !== DEFAULT_CALLBACK_PATH) qs.set('callbackUrl', params.callbackPath)
  if (params.email) qs.set('email', params.email)
  const query = qs.toString()
  return query ? `${path}?${query}` : path
}
