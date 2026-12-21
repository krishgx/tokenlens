import type { Context } from 'hono'
import type { WorkspaceContext } from '@tokenlens/shared'
import { ingestionQueue } from '@tokenlens/shared/queues/definitions'
import type { GatewayVariables } from '../types.ts'
import type { IngestionJobData } from '@tokenlens/shared/queues/types'

type ParsedBody = GatewayVariables['body']
type GatewayContext = Context<{ Variables: GatewayVariables }>

export function buildIngestionJob(
  ctx: WorkspaceContext,
  body: ParsedBody,
  response: { usage?: { prompt_tokens?: number; completion_tokens?: number } },
  latencyMs: number,
  statusCode: number,
  c: GatewayContext,
): IngestionJobData {
  return {
    requestId: c.get('requestId'),
    virtualKeyId: ctx.virtualKeyId,
    workspaceId: ctx.workspaceId,
    provider: ctx.provider,
    model: body.model,
    envTag: c.get('envTag'),
    featureTag: c.get('featureTag'),
    userIdTag: c.get('userIdTag'),
    tokensIn: response.usage?.prompt_tokens ?? 0,
    tokensOut: response.usage?.completion_tokens ?? 0,
    latencyMs,
    statusCode,
    createdAt: new Date().toISOString(),
    reservedCostUsd: c.get('reservedCostUsd'),
  }
}

/**
 * Fire-and-forget enqueue of the request's log row. At most one job per
 * request: the first caller wins, so a handler that logged its own failure and
 * the error handler that sees the same failure cannot both write a row.
 * Enqueue failures are reported and swallowed; logging never changes the
 * HTTP response.
 */
export function enqueueIngestion(c: GatewayContext, job: IngestionJobData): void {
  if (c.get('ingestionEnqueued')) return
  c.set('ingestionEnqueued', true)
  try {
    ingestionQueue
      .add('ingest', job)
      .catch((err: Error) => console.error('Ingestion enqueue failed:', err.message))
  } catch (err) {
    console.error('Ingestion enqueue failed:', (err as Error).message)
  }
}

/**
 * Log a request that ended in an error response (budget block, upstream
 * failure, internal error) with zero tokens. Only attributable requests are
 * logged: before virtualKeyResolver sets ctx there is no workspace to log to.
 *
 * Spend contract: a request that ends by throwing has its reservation refunded
 * by budgetEnforcer (on c.error, or before throwing BudgetExceededError), so
 * this job carries reservedCostUsd 0 and the worker's adjustSpend(cost - 0)
 * is a no-op. Carrying the reservation here as well would refund it twice.
 */
export function logFailedRequest(c: GatewayContext, statusCode: number, latencyMs = 0): void {
  const ctx = c.get('ctx') as WorkspaceContext | undefined
  const body = c.get('body') as ParsedBody | undefined
  if (!ctx || !body) return
  enqueueIngestion(c, {
    ...buildIngestionJob(ctx, body, {}, latencyMs, statusCode, c),
    reservedCostUsd: 0,
  })
}
