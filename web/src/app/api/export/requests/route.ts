import { getSession, resolveWorkspaceForUser } from '../../../../lib/session.ts'
import { parseRequestLogFilterParams } from '../../../../lib/requestLogFilters.ts'
import { createRequestLogExport } from '../../../../server/services/requestLogExportService.ts'
import { requestLogExportFilename } from '../../../../server/services/requestLogCsv.ts'

// Per-user, per-request data: never prerender or cache.
export const dynamic = 'force-dynamic'

function jsonError(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * GET /api/export/requests?days=30&model=&provider=&userId=&env=&status=
 *
 * Streams a CSV of every request log in the caller's ACTIVE workspace that
 * matches the Requests page filters (at most REQUEST_LOG_EXPORT_MAX_ROWS,
 * newest first). Same access as cost.getRequestLogs: any workspace member.
 * Response headers X-Export-Rows, X-Export-Matching and X-Export-Truncated
 * tell the UI whether the file was cut at the cap.
 */
export async function GET(req: Request): Promise<Response> {
  const session = await getSession()
  if (!session) return jsonError(401, 'Sign in to export request logs.')

  // The workspace always comes from the server-side resolver (membership is
  // re-checked in Postgres), never from the query string.
  const membership = await resolveWorkspaceForUser(session.user.id)
  if (!membership) return jsonError(403, 'No workspace found for this account.')

  const parsed = parseRequestLogFilterParams(new URL(req.url).searchParams)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ')
    return jsonError(400, `Invalid export filters. ${detail}`)
  }

  let result
  try {
    result = await createRequestLogExport(membership.workspace.id, parsed.data, req.signal)
  } catch (err) {
    console.error('[export] request log export failed', err)
    return jsonError(500, 'The export failed. Try again in a moment.')
  }

  return new Response(result.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${requestLogExportFilename(parsed.data.days)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Export-Rows': String(result.rowCount),
      'X-Export-Matching': String(result.matching),
      'X-Export-Truncated': String(result.truncated),
    },
  })
}
