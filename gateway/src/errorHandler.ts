import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { AppError } from '@tokenlens/shared'
import type { GatewayVariables } from './types.ts'
import { logFailedRequest } from './handlers/ingestionJob.ts'

type GatewayContext = Context<{ Variables: GatewayVariables }>

/**
 * Gateway-wide error response. Every attributable request that ends in an
 * error (budget block, upstream failure, internal error) is also logged here,
 * so the dashboard shows it; requests rejected before the virtual key resolves
 * have no workspace and stay unlogged (logFailedRequest checks for ctx).
 */
export function errorHandler(err: Error, c: GatewayContext): Response {
  const requestId = c.get('requestId') ?? 'unknown'
  const status = err instanceof AppError ? err.status : 500

  logFailedRequest(c, status)

  if (err instanceof AppError) {
    return c.json({ error: err.message, code: err.code, requestId }, status as ContentfulStatusCode)
  }
  console.error(err)
  return c.json({ error: 'Internal server error', code: 'INTERNAL_ERROR', requestId }, 500)
}
