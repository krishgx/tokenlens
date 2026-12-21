import { z } from 'zod'

/**
 * The filters the Requests page supports. One schema for the tRPC log
 * procedures and the CSV export route, so they can never accept different
 * input. Zod only: safe to import from client and server code.
 */
export const requestLogFilters = z.object({
  days: z.number().int().min(1).max(90).default(7),
  model: z.string().optional(),
  provider: z.enum(['openai', 'anthropic', 'gemini']).optional(),
  userId: z.string().optional(),
  env: z.string().max(64).optional(),
  status: z.enum(['ok', 'failed', 'blocked']).optional(),
})

export type RequestLogFilterInput = z.input<typeof requestLogFilters>
export type RequestLogFilters = z.output<typeof requestLogFilters>

const FILTER_KEYS = ['days', 'model', 'provider', 'userId', 'env', 'status'] as const

/** Filters as URL query parameters. Empty values are left out. */
export function requestLogFiltersToSearchParams(filters: RequestLogFilterInput): URLSearchParams {
  const params = new URLSearchParams()
  for (const key of FILTER_KEYS) {
    const value = filters[key]
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  }
  return params
}

/**
 * Parses URL query parameters with the same schema the tRPC procedures use.
 * `days` is the only numeric filter; a non-numeric value fails validation.
 * Unknown parameters are ignored, as tRPC ignores unknown input keys.
 */
export function parseRequestLogFilterParams(params: URLSearchParams) {
  const raw: Record<string, unknown> = {}
  for (const key of FILTER_KEYS) {
    const value = params.get(key)
    if (value === null || value === '') continue
    raw[key] = key === 'days' ? Number(value) : value
  }
  return requestLogFilters.safeParse(raw)
}
