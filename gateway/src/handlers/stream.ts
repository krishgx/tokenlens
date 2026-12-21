import type { Context } from 'hono'
import { stream } from 'hono/streaming'
import { ProviderError } from '@tokenlens/shared'
import type { GatewayVariables } from '../types.ts'
import { providerRegistry } from '../providers/index.ts'
import { buildIngestionJob, enqueueIngestion, logFailedRequest } from './ingestionJob.ts'
import { StreamUsageMeter, withStreamUsageRequested } from './streamUsage.ts'

type GatewayContext = Context<{ Variables: GatewayVariables }>

const GENERIC_STREAM_ERROR_EVENT =
  'data: {"error":{"message":"Upstream provider error","code":"PROVIDER_ERROR"}}\n\n'

/** nginx convention for "client closed request"; counted as failed on the dashboard. */
export const CLIENT_CLOSED_REQUEST = 499

export async function streamHandler(c: GatewayContext): Promise<Response> {
  const ctx = c.get('ctx')
  const body = c.get('body')
  const provider = providerRegistry[ctx.provider]
  if (!provider) throw new ProviderError(`Unknown provider: ${ctx.provider}`, 400)

  // OpenAI streams carry no usage unless the request asks for it.
  const transformedBody =
    ctx.provider === 'openai'
      ? withStreamUsageRequested(provider.transformRequest(body))
      : provider.transformRequest(body)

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
    console.error(`[stream] ${ctx.provider} upstream fetch failed: ${(err as Error).name}`)
    logFailedRequest(c, 502, Date.now() - startTime)
    throw new ProviderError('Upstream provider request failed', 502)
  }

  if (!providerRes.ok || !providerRes.body) {
    await providerRes.text()
    // The upstream status describes the platform's provider account, not the
    // client's virtual key, so pass through only 429 (backoff signal), map the rest to 502.
    console.error(`[stream] ${ctx.provider} upstream returned ${providerRes.status}`)
    const status = providerRes.status === 429 ? 429 : 502
    logFailedRequest(c, status, Date.now() - startTime)
    throw new ProviderError('Upstream provider request failed', status)
  }

  const upstreamBody = providerRes.body

  return stream(c, async (s) => {
    const reader = upstreamBody.getReader()
    // Streaming decode keeps multi-byte characters split across chunks intact
    // for the meter; the client always gets the original bytes.
    const decoder = new TextDecoder()
    const meter = new StreamUsageMeter()
    // The 200 headers are already sent, so a failure from here on can only be
    // signalled in-band; the log row records what the client actually got.
    let statusCode = providerRes.status
    try {
      while (true) {
        if (s.aborted) {
          statusCode = CLIENT_CLOSED_REQUEST
          await reader.cancel().catch(() => {})
          break
        }
        const { done, value } = await reader.read()
        if (done) break
        if (meter.push(decoder.decode(value, { stream: true }))) {
          // Upstream error events carry quota/account detail about the platform's
          // provider key, so replace with a generic event and end the stream.
          statusCode = 502
          await s.write(GENERIC_STREAM_ERROR_EVENT)
          await reader.cancel().catch(() => {})
          break
        }
        await s.write(value)
      }
    } catch (err) {
      // Upstream connection dropped mid-stream (or the client went away).
      statusCode = s.aborted ? CLIENT_CLOSED_REQUEST : 502
      console.error(`[stream] ${ctx.provider} stream interrupted: ${(err as Error).name}`)
      if (!s.aborted) await s.write(GENERIC_STREAM_ERROR_EVENT)
    } finally {
      // The handler returned normally, so budgetEnforcer keeps the reservation
      // and this job carries it: the worker reconciles it to the metered cost
      // (zero when usage never arrived), success or failure alike.
      meter.push(decoder.decode())
      const tokenUsage = meter.end()
      enqueueIngestion(
        c,
        buildIngestionJob(
          ctx,
          body,
          { usage: { prompt_tokens: tokenUsage.tokensIn, completion_tokens: tokenUsage.tokensOut } },
          Date.now() - startTime,
          statusCode,
          c,
        ),
      )
    }
  })
}
