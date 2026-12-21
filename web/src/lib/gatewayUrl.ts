// Base URL clients point their SDK at. NEXT_PUBLIC_* values are inlined into
// client bundles only when referenced literally, so keep the literal below.

export const DEFAULT_GATEWAY_ORIGIN = 'https://gateway.tokenlens.ai'

/** '<origin>/v1' with trailing slashes removed; falls back to the hosted gateway. */
export function gatewayBaseUrl(origin: string | undefined = process.env.NEXT_PUBLIC_GATEWAY_URL): string {
  let base = (origin ?? '').trim().replace(/\/+$/, '')
  if (!base) base = DEFAULT_GATEWAY_ORIGIN
  if (base.endsWith('/v1')) return base
  return `${base}/v1`
}
