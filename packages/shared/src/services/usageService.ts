import { clickhouseClient } from '../clickhouse/client.ts'

type CountRow = { cnt: string }

/**
 * Requests served this month, the figure the free tier quota is measured in.
 * Blocked (429) and failed (4xx/5xx) calls are logged too but never reached a
 * successful completion, so they must not use up quota.
 */
export async function getMonthlyRequestCount(workspaceId: string): Promise<number> {
  const result = await clickhouseClient.query({
    query: `
      SELECT count() AS cnt
      FROM request_logs
      WHERE workspace_id = {workspaceId: String}
        AND toYYYYMM(created_at) = toYYYYMM(now())
        AND status_code < 400
    `,
    query_params: { workspaceId },
    format: 'JSONEachRow',
  })
  const rows = await result.json<CountRow>()
  return Number(rows[0]?.cnt ?? 0)
}
