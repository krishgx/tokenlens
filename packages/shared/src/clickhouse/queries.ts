import { clickhouseClient } from './client.ts'

type DailySpendRow = { day: string; total_cost: string; request_count: string }
type TopModelRow = { model: string; provider: string; total_cost: string; request_count: string }
type SummaryRow = {
  is_current: string | number
  total_cost: string
  total_requests: string
  avg_latency_ms: string
  p95_latency_ms: string
  unique_models: string
  tokens_in: string
  tokens_out: string
  error_count: string
  blocked_count: string
}
type DailyModelRow = { day: string; model: string; provider: string; total_cost: string; request_count: string }
type ModelComparisonRow = {
  model: string
  provider: string
  total_cost: string
  prior_cost: string
  request_count: string
  prior_requests: string
  tokens_in: string
  tokens_out: string
}
type TagRow = { tag: string; total_cost: string; request_count: string }
type RequestStatsRow = { total: string; failed: string; blocked: string; p50: string; p95: string; total_cost: string }
type VolumeRow = { start: string; ok: string; bad: string }
type RequestLogRow = {
  request_id: string
  provider: string
  model: string
  tokens_in: string
  tokens_out: string
  cost_usd: string
  latency_ms: string
  status_code: string
  env_tag: string
  feature_tag: string
  user_id_tag: string
  created_at: string
}
type CountRow = { total: string }
type CustomerCostRow = {
  user_id_tag: string
  total_cost: string
  request_count: string
  avg_cost_per_req: string
  avg_latency_ms: string
  top_model: string
  prior_cost: string
}

type RequestLogFilters = {
  days: number
  model?: string | undefined
  provider?: string | undefined
  userId?: string | undefined
  env?: string | undefined
  status?: 'ok' | 'failed' | 'blocked' | undefined
}

export async function getDailySpend(
  workspaceId: string,
  days: number
): Promise<Array<{ day: string; totalCost: number; requestCount: number }>> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        toDate(created_at) AS day,
        sum(cost_usd)      AS total_cost,
        count()            AS request_count
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {days: UInt32} DAY
      GROUP BY day
      ORDER BY day ASC
    `,
    query_params: { workspaceId, days },
    format: 'JSONEachRow',
  })
  const rows = await result.json<DailySpendRow>()
  return rows.map((r) => ({
    day: r.day,
    totalCost: Number(r.total_cost),
    requestCount: Number(r.request_count),
  }))
}

export async function getTopModels(
  workspaceId: string,
  days: number
): Promise<Array<{ model: string; provider: string; totalCost: number; requestCount: number }>> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        model,
        provider,
        sum(cost_usd) AS total_cost,
        count()       AS request_count
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {days: UInt32} DAY
      GROUP BY model, provider
      ORDER BY total_cost DESC
      LIMIT 10
    `,
    query_params: { workspaceId, days },
    format: 'JSONEachRow',
  })
  const rows = await result.json<TopModelRow>()
  return rows.map((r) => ({
    model: r.model,
    provider: r.provider,
    totalCost: Number(r.total_cost),
    requestCount: Number(r.request_count),
  }))
}

export type SummaryStats = {
  totalCost: number
  totalRequests: number
  avgLatencyMs: number
  p95LatencyMs: number
  uniqueModels: number
  tokensIn: number
  tokensOut: number
  /** Non-2xx responses other than budget blocks (429). */
  errorCount: number
  /** Requests the gateway refused with 429 before the provider call. */
  blockedCount: number
}

const EMPTY_SUMMARY: SummaryStats = {
  totalCost: 0,
  totalRequests: 0,
  avgLatencyMs: 0,
  p95LatencyMs: 0,
  uniqueModels: 0,
  tokensIn: 0,
  tokensOut: 0,
  errorCount: 0,
  blockedCount: 0,
}

/**
 * Totals for the trailing `days` window, plus the same totals for the
 * equal-length window right before it so callers can show period deltas
 * without a second round trip.
 */
export async function getSummaryStats(
  workspaceId: string,
  days: number
): Promise<SummaryStats & { prior: SummaryStats }> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        created_at >= now() - INTERVAL {days: UInt32} DAY AS is_current,
        sum(cost_usd)                                   AS total_cost,
        count()                                         AS total_requests,
        -- Latency covers served requests only: blocked (429, latency 0) and
        -- failed rows would drag the figures down.
        avgIf(latency_ms, status_code < 400)            AS avg_latency_ms,
        quantileIf(0.95)(latency_ms, status_code < 400) AS p95_latency_ms,
        uniq(model)                                     AS unique_models,
        sum(tokens_in)                                  AS tokens_in,
        sum(tokens_out)                                 AS tokens_out,
        countIf(status_code >= 400 AND status_code != 429) AS error_count,
        countIf(status_code = 429)                      AS blocked_count
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {window: UInt32} DAY
      GROUP BY is_current
    `,
    query_params: { workspaceId, days, window: days * 2 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<SummaryRow>()
  const toStats = (row: SummaryRow | undefined): SummaryStats =>
    row
      ? {
          totalCost: Number(row.total_cost),
          totalRequests: Number(row.total_requests),
          avgLatencyMs: Number(row.avg_latency_ms) || 0,
          p95LatencyMs: Number(row.p95_latency_ms) || 0,
          uniqueModels: Number(row.unique_models),
          tokensIn: Number(row.tokens_in),
          tokensOut: Number(row.tokens_out),
          errorCount: Number(row.error_count),
          blockedCount: Number(row.blocked_count),
        }
      : { ...EMPTY_SUMMARY }
  const current = toStats(rows.find((r) => Number(r.is_current) === 1))
  const prior = toStats(rows.find((r) => Number(r.is_current) === 0))
  return { ...current, prior }
}

/** Daily spend split by model, for stacked charts. Days with no traffic are omitted. */
export async function getDailySpendByModel(
  workspaceId: string,
  days: number
): Promise<Array<{ day: string; model: string; provider: string; totalCost: number; requestCount: number }>> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        toDate(created_at) AS day,
        model,
        provider,
        sum(cost_usd)      AS total_cost,
        count()            AS request_count
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {days: UInt32} DAY
      GROUP BY day, model, provider
      ORDER BY day ASC
    `,
    query_params: { workspaceId, days },
    format: 'JSONEachRow',
  })
  const rows = await result.json<DailyModelRow>()
  return rows.map((r) => ({
    day: r.day,
    model: r.model,
    provider: r.provider,
    totalCost: Number(r.total_cost),
    requestCount: Number(r.request_count),
  }))
}

/** Per-model totals for the window and the equal-length window before it. */
export async function getModelComparison(
  workspaceId: string,
  days: number
): Promise<
  Array<{
    model: string
    provider: string
    totalCost: number
    priorCost: number
    requestCount: number
    priorRequests: number
    tokensIn: number
    tokensOut: number
  }>
> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        model,
        provider,
        sumIf(cost_usd, created_at >= now() - INTERVAL {days: UInt32} DAY)  AS total_cost,
        sumIf(cost_usd, created_at <  now() - INTERVAL {days: UInt32} DAY)  AS prior_cost,
        countIf(created_at >= now() - INTERVAL {days: UInt32} DAY)          AS request_count,
        countIf(created_at <  now() - INTERVAL {days: UInt32} DAY)          AS prior_requests,
        sumIf(tokens_in, created_at >= now() - INTERVAL {days: UInt32} DAY) AS tokens_in,
        sumIf(tokens_out, created_at >= now() - INTERVAL {days: UInt32} DAY) AS tokens_out
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {window: UInt32} DAY
      GROUP BY model, provider
      ORDER BY total_cost DESC
      LIMIT 50
    `,
    query_params: { workspaceId, days, window: days * 2 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<ModelComparisonRow>()
  return rows.map((r) => ({
    model: r.model,
    provider: r.provider,
    totalCost: Number(r.total_cost),
    priorCost: Number(r.prior_cost),
    requestCount: Number(r.request_count),
    priorRequests: Number(r.prior_requests),
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
  }))
}

export type TagDimension = 'feature' | 'env'

/** Spend grouped by the X-TL-Feature or X-TL-Env tag. Untagged rows come back as ''. */
export async function getSpendByTag(
  workspaceId: string,
  days: number,
  dimension: TagDimension
): Promise<Array<{ tag: string; totalCost: number; requestCount: number }>> {
  // Column names cannot be bound as parameters; map from a closed set instead.
  const column = dimension === 'feature' ? 'feature_tag' : 'env_tag'
  const result = await clickhouseClient.query({
    query: `
      SELECT
        ${column}     AS tag,
        sum(cost_usd) AS total_cost,
        count()       AS request_count
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND created_at >= now() - INTERVAL {days: UInt32} DAY
      GROUP BY tag
      ORDER BY total_cost DESC
      LIMIT 20
    `,
    query_params: { workspaceId, days },
    format: 'JSONEachRow',
  })
  const rows = await result.json<TagRow>()
  return rows.map((r) => ({
    tag: r.tag,
    totalCost: Number(r.total_cost),
    requestCount: Number(r.request_count),
  }))
}

function buildConditions(
  workspaceId: string,
  filters: RequestLogFilters
): { conditions: string[]; params: Record<string, unknown> } {
  const conditions = [
    'workspace_id = {workspaceId: String}',
    'created_at >= now() - INTERVAL {days: UInt32} DAY',
  ]
  const params: Record<string, unknown> = { workspaceId, days: filters.days }
  if (filters.model) {
    conditions.push('model = {model: String}')
    params.model = filters.model
  }
  if (filters.provider) {
    conditions.push('provider = {provider: String}')
    params.provider = filters.provider
  }
  if (filters.userId) {
    conditions.push('user_id_tag = {userId: String}')
    params.userId = filters.userId
  }
  if (filters.env) {
    conditions.push('env_tag = {env: String}')
    params.env = filters.env
  }
  if (filters.status === 'ok') conditions.push('status_code < 400')
  if (filters.status === 'failed') conditions.push('status_code >= 400 AND status_code != 429')
  if (filters.status === 'blocked') conditions.push('status_code = 429')
  return { conditions, params }
}

/** Aggregate stats for whatever the request log is currently filtered to. */
export async function getRequestStats(
  workspaceId: string,
  filters: RequestLogFilters
): Promise<{
  total: number
  failed: number
  blocked: number
  p50LatencyMs: number
  p95LatencyMs: number
  totalCost: number
}> {
  const { conditions, params } = buildConditions(workspaceId, filters)
  const result = await clickhouseClient.query({
    query: `
      SELECT
        count()                                            AS total,
        countIf(status_code >= 400 AND status_code != 429) AS failed,
        countIf(status_code = 429)                         AS blocked,
        -- Latency covers served requests only (see getSummaryStats).
        quantileIf(0.5)(latency_ms, status_code < 400)     AS p50,
        quantileIf(0.95)(latency_ms, status_code < 400)    AS p95,
        sum(cost_usd)                                      AS total_cost
      FROM request_logs
      WHERE ${conditions.join('\n        AND ')}
    `,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<RequestStatsRow>()
  const r = rows[0]
  return {
    total: Number(r?.total ?? 0),
    failed: Number(r?.failed ?? 0),
    blocked: Number(r?.blocked ?? 0),
    p50LatencyMs: Number.isFinite(Number(r?.p50)) ? Number(r?.p50 ?? 0) : 0,
    p95LatencyMs: Number.isFinite(Number(r?.p95)) ? Number(r?.p95 ?? 0) : 0,
    totalCost: Number(r?.total_cost ?? 0),
  }
}

/**
 * Request volume in fixed buckets across the filtered window, split into
 * succeeded and failed-or-blocked. Bucket size scales with the window so the
 * chart stays around 30 to 60 bars.
 */
export async function getRequestVolume(
  workspaceId: string,
  filters: RequestLogFilters
): Promise<{ bucketSeconds: number; buckets: Array<{ start: string; ok: number; bad: number }> }> {
  const { conditions, params } = buildConditions(workspaceId, filters)
  const bucketSeconds = filters.days <= 1 ? 1800 : filters.days <= 7 ? 4 * 3600 : 86400
  params.bucket = bucketSeconds
  const result = await clickhouseClient.query({
    query: `
      SELECT
        toStartOfInterval(created_at, INTERVAL {bucket: UInt32} SECOND) AS start,
        countIf(status_code < 400)  AS ok,
        countIf(status_code >= 400) AS bad
      FROM request_logs
      WHERE ${conditions.join('\n        AND ')}
      GROUP BY start
      ORDER BY start ASC
    `,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<VolumeRow>()
  return {
    bucketSeconds,
    buckets: rows.map((r) => ({ start: r.start, ok: Number(r.ok), bad: Number(r.bad) })),
  }
}

export async function getRequestLogs(
  workspaceId: string,
  filters: RequestLogFilters & { limit: number; offset: number }
): Promise<
  Array<{
    requestId: string
    provider: string
    model: string
    tokensIn: number
    tokensOut: number
    costUsd: number
    latencyMs: number
    statusCode: number
    envTag: string
    featureTag: string
    userIdTag: string
    createdAt: string
  }>
> {
  const { conditions, params } = buildConditions(workspaceId, filters)
  params.limit = filters.limit
  params.offset = filters.offset

  const result = await clickhouseClient.query({
    query: `
      SELECT
        request_id, provider, model,
        tokens_in, tokens_out, cost_usd,
        latency_ms, status_code,
        env_tag, feature_tag, user_id_tag,
        created_at
      FROM request_logs
      WHERE ${conditions.join('\n        AND ')}
      ORDER BY created_at DESC
      LIMIT {limit: UInt32}
      OFFSET {offset: UInt32}
    `,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<RequestLogRow>()
  return rows.map((r) => ({
    requestId: r.request_id,
    provider: r.provider,
    model: r.model,
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    costUsd: Number(r.cost_usd),
    latencyMs: Number(r.latency_ms),
    statusCode: Number(r.status_code),
    envTag: r.env_tag,
    featureTag: r.feature_tag,
    userIdTag: r.user_id_tag,
    createdAt: r.created_at,
  }))
}

export async function getRequestLogCount(
  workspaceId: string,
  filters: RequestLogFilters
): Promise<number> {
  const { conditions, params } = buildConditions(workspaceId, filters)

  const result = await clickhouseClient.query({
    query: `
      SELECT count() AS total
      FROM request_logs
      WHERE ${conditions.join('\n        AND ')}
    `,
    query_params: params,
    format: 'JSONEachRow',
  })
  const rows = await result.json<CountRow>()
  return Number(rows[0]?.total ?? 0)
}

export type RequestLogExportRow = {
  requestId: string
  provider: string
  model: string
  tokensIn: number
  tokensOut: number
  costUsd: number
  latencyMs: number
  statusCode: number
  envTag: string
  featureTag: string
  userIdTag: string
  /** UTC, as ClickHouse prints DateTime64(3, 'UTC'): 'YYYY-MM-DD HH:mm:ss.SSS'. */
  createdAt: string
}

/**
 * Streams every request log matching `filters` (newest first, at most
 * `maxRows`) in the batches ClickHouse sends them, so a large export never
 * sits in memory as a whole. Uses the same WHERE builder as getRequestLogs and
 * getRequestLogCount, so an export always matches what the table shows.
 *
 * The query is sent before this resolves, so connection and query errors
 * reject here rather than mid-stream. Ending iteration early (break, return,
 * or `abortSignal`) closes the ClickHouse response.
 */
export async function streamRequestLogsForExport(
  workspaceId: string,
  filters: RequestLogFilters,
  options: { maxRows: number; abortSignal?: AbortSignal }
): Promise<AsyncGenerator<RequestLogExportRow[], void, undefined>> {
  const { conditions, params } = buildConditions(workspaceId, filters)
  params.maxRows = options.maxRows

  const resultSet = await clickhouseClient.query({
    query: `
      SELECT
        request_id, provider, model,
        tokens_in, tokens_out, cost_usd,
        latency_ms, status_code,
        env_tag, feature_tag, user_id_tag,
        created_at
      FROM request_logs
      WHERE ${conditions.join('\n        AND ')}
      ORDER BY created_at DESC
      LIMIT {maxRows: UInt32}
    `,
    query_params: params,
    format: 'JSONEachRow',
    ...(options.abortSignal ? { abort_signal: options.abortSignal } : {}),
  })

  async function* batches(): AsyncGenerator<RequestLogExportRow[], void, undefined> {
    try {
      for await (const chunk of resultSet.stream()) {
        yield (chunk as Array<{ json<T>(): T }>).map((row) => {
          const r = row.json<RequestLogRow>()
          return {
            requestId: r.request_id,
            provider: r.provider,
            model: r.model,
            tokensIn: Number(r.tokens_in),
            tokensOut: Number(r.tokens_out),
            costUsd: Number(r.cost_usd),
            latencyMs: Number(r.latency_ms),
            statusCode: Number(r.status_code),
            envTag: r.env_tag,
            featureTag: r.feature_tag,
            userIdTag: r.user_id_tag,
            createdAt: r.created_at,
          }
        })
      }
    } finally {
      resultSet.close()
    }
  }
  return batches()
}

export async function getPerCustomerCost(
  workspaceId: string,
  days: number
): Promise<
  Array<{
    userIdTag: string
    totalCost: number
    requestCount: number
    avgCostPerReq: number
    avgLatencyMs: number
    topModel: string
    /** Spend in the equal-length window before this one; 0 means the tag is new. */
    priorCost: number
  }>
> {
  const result = await clickhouseClient.query({
    query: `
      SELECT
        user_id_tag,
        sumIf(cost_usd, is_current)       AS total_cost,
        countIf(is_current)               AS request_count,
        avgIf(cost_usd, is_current)       AS avg_cost_per_req,
        avgIf(latency_ms, is_current AND status_code < 400) AS avg_latency_ms,
        topKIf(1)(model, is_current)[1]   AS top_model,
        sumIf(cost_usd, NOT is_current)   AS prior_cost
      FROM (
        SELECT *, created_at >= now() - INTERVAL {days: UInt32} DAY AS is_current
        FROM request_logs
        WHERE workspace_id = {workspaceId: String}
          AND created_at >= now() - INTERVAL {window: UInt32} DAY
          AND user_id_tag != ''
      )
      GROUP BY user_id_tag
      HAVING request_count > 0
      ORDER BY total_cost DESC
      LIMIT 50
    `,
    query_params: { workspaceId, days, window: days * 2 },
    format: 'JSONEachRow',
  })
  const rows = await result.json<CustomerCostRow>()
  return rows.map((r) => ({
    userIdTag: r.user_id_tag,
    totalCost: Number(r.total_cost),
    requestCount: Number(r.request_count),
    avgCostPerReq: Number(r.avg_cost_per_req),
    // A customer with only failed or blocked requests has no latency (NaN/null).
    avgLatencyMs: Number(r.avg_latency_ms) || 0,
    topModel: r.top_model,
    priorCost: Number(r.prior_cost),
  }))
}
