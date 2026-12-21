import {
  getRequestLogCount,
  streamRequestLogsForExport,
} from '@tokenlens/shared/clickhouse/queries'
import type { RequestLogFilters } from '../../lib/requestLogFilters.ts'
import { requestLogCsvHeader, requestLogCsvLine } from './requestLogCsv.ts'

/** Hard ceiling per export; larger results are cut to the newest rows. */
export const REQUEST_LOG_EXPORT_MAX_ROWS = 100_000

export type RequestLogExport = {
  /** CSV bytes, produced batch by batch as ClickHouse sends rows. */
  body: ReadableStream<Uint8Array>
  /** Rows matching the filters at the time of the count. */
  matching: number
  /** Rows the file will contain (matching, capped). */
  rowCount: number
  /** True when matching rows exceeded the cap and the file holds only the newest ones. */
  truncated: boolean
}

/**
 * Starts a CSV export of the workspace's request logs. Resolves once the count
 * is known and the ClickHouse query is running, so the caller can still answer
 * with an error status if either fails. `workspaceId` must come from the
 * server-side workspace resolver, never from client input.
 */
export async function createRequestLogExport(
  workspaceId: string,
  filters: RequestLogFilters,
  abortSignal?: AbortSignal,
): Promise<RequestLogExport> {
  const [countResult, streamResult] = await Promise.allSettled([
    getRequestLogCount(workspaceId, filters),
    streamRequestLogsForExport(workspaceId, filters, {
      maxRows: REQUEST_LOG_EXPORT_MAX_ROWS,
      ...(abortSignal ? { abortSignal } : {}),
    }),
  ])
  if (countResult.status === 'rejected') {
    if (streamResult.status === 'fulfilled') await streamResult.value.return(undefined)
    throw countResult.reason
  }
  if (streamResult.status === 'rejected') throw streamResult.reason

  const matching = countResult.value
  const batches = streamResult.value
  const encoder = new TextEncoder()

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(requestLogCsvHeader()))
    },
    async pull(controller) {
      try {
        const { value, done } = await batches.next()
        if (done) {
          controller.close()
          return
        }
        if (value.length > 0) controller.enqueue(encoder.encode(value.map(requestLogCsvLine).join('')))
      } catch (err) {
        console.error('[export] request log stream failed', err)
        controller.error(err)
      }
    },
    async cancel() {
      await batches.return(undefined)
    },
  })

  return {
    body,
    matching,
    rowCount: Math.min(matching, REQUEST_LOG_EXPORT_MAX_ROWS),
    truncated: matching > REQUEST_LOG_EXPORT_MAX_ROWS,
  }
}
