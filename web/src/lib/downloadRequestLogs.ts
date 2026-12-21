import { requestLogFiltersToSearchParams, type RequestLogFilterInput } from './requestLogFilters.ts'

export type RequestLogDownload = {
  /** Data rows in the downloaded file. */
  rows: number
  /** Rows that matched the filters; larger than `rows` when truncated. */
  matching: number
  truncated: boolean
}

const FALLBACK_NAME = 'tokenlens-requests.csv'

function filenameFrom(disposition: string | null): string {
  const m = disposition && /filename="([^"]+)"/.exec(disposition)
  return m?.[1] ?? FALLBACK_NAME
}

/**
 * Downloads every request log matching `filters` as CSV through the
 * server-side export route, and reports how many rows the file holds.
 * Throws an Error with a user-readable message on failure.
 */
export async function downloadRequestLogsCsv(filters: RequestLogFilterInput): Promise<RequestLogDownload> {
  const url = `/api/export/requests?${requestLogFiltersToSearchParams(filters).toString()}`
  let res: Response
  try {
    res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' })
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.')
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null
    const message =
      typeof body?.error === 'string'
        ? body.error
        : res.status === 401
          ? 'Your session has ended. Sign in again to export.'
          : 'The export failed. Try again in a moment.'
    throw new Error(message)
  }

  let blob: Blob
  try {
    blob = await res.blob()
  } catch {
    throw new Error('The download was interrupted. Try again.')
  }

  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = filenameFrom(res.headers.get('Content-Disposition'))
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Give the browser a moment to start the download before releasing the blob.
  setTimeout(() => URL.revokeObjectURL(href), 10_000)

  const rows = Number(res.headers.get('X-Export-Rows') ?? 0)
  return {
    rows,
    matching: Number(res.headers.get('X-Export-Matching') ?? rows),
    truncated: res.headers.get('X-Export-Truncated') === 'true',
  }
}
