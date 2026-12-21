import type { Context } from 'hono'
import { ProviderError } from '@tokenlens/shared'
import type { GatewayVariables } from '../types.ts'
import { providerRegistry } from '../providers/index.ts'
import { buildIngestionJob, enqueueIngestion, logFailedRequest } from './ingestionJob.ts'

type GatewayContext = Context<{ Variables: GatewayVariables }>

export async function proxyHandler(c: GatewayContext): Promise<Response> {
  const ctx = c.get('ctx')
  const body = c.get('body')
  const provider = providerRegistry[ctx.provider]
  if (!provider) throw new ProviderError(`Unknown provider: ${ctx.provider}`, 400)

  const transformedBody = provider.transformRequest(body)

  const providerUrl = provider.buildUrl
    ? provider.buildUrl(body.model, ctx.realApiKey)
    : `https://api.${ctx.provider}.com${provider.chatEndpoint}`
  const headers = provider.buildHeaders(ctx.realApiKey)

  const startTime = Date.now()

  let providerRes: Response
  try {
    providerRes = await fetch(providerUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(transformedBody),
    })
  } catch (err) {
    // Network-level failure (DNS, connection reset, TLS): same generic 502 as
    // an upstream error status. Only the error name is logged, never the URL.
    console.error(`[proxy] ${ctx.provider} upstream fetch failed: ${(err as Error).name}`)
    logFailedRequest(c, 502, Date.now() - startTime)
    throw new ProviderError('Upstream provider request failed', 502)
  }

  if (!providerRes.ok) {
    await providerRes.text()
    // The upstream status describes the platform's provider account, not the
    // client's virtual key, so pass through only 429 (backoff signal), map the rest to 502.
    console.error(`[proxy] ${ctx.provider} upstream returned ${providerRes.status}`)
    const status = providerRes.status === 429 ? 429 : 502
    logFailedRequest(c, status, Date.now() - startTime)
    throw new ProviderError('Upstream provider request failed', status)
  }

  const responseJson = await providerRes.json() as Record<string, unknown>
  const normalized = provider.transformResponse(responseJson)

  const latencyMs = Date.now() - startTime

  // Success: the job carries the reservation and the worker reconciles it to
  // the metered cost.
  enqueueIngestion(c, buildIngestionJob(ctx, body, normalized, latencyMs, providerRes.status, c))

  return c.json(normalized, 200)
}
