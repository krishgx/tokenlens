import { describe, test, expect, mock, beforeEach, afterAll, type Mock } from 'bun:test'

// Bun keeps the first mock.module() of a module for every later test file, so
// this session mock exports every name any web source imports from session.ts
// (same list as routers/invite.test.ts). Behaviour is set per test through
// mockImplementation, which works whichever file registered the mock first.
mock.module('../../../../lib/session.ts', () => ({
  getSession: mock(async () => null),
  requireSession: mock(async () => null),
  requireWorkspace: mock(async () => null),
  resolveWorkspaceForUser: mock(async () => null),
  setActiveWorkspaceCookie: mock(async () => {}),
}))

const mockCreateExport = mock(
  async (_workspaceId: string, _filters: unknown, _signal?: AbortSignal) => ({
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('time_utc,request_id\r\n'))
        c.close()
      },
    }),
    matching: 120_000,
    rowCount: 100_000,
    truncated: true,
  }),
)
mock.module('../../../../server/services/requestLogExportService.ts', () => ({
  REQUEST_LOG_EXPORT_MAX_ROWS: 100_000,
  createRequestLogExport: mockCreateExport,
}))

const session = await import('../../../../lib/session.ts')
const getSession = session.getSession as unknown as Mock<() => Promise<unknown>>
const resolveWorkspace = session.resolveWorkspaceForUser as unknown as Mock<(id: string) => Promise<unknown>>
const { GET } = await import('./route.ts')

const WS = '12fefe6f-013d-47d9-a095-b31e2800166e'
const req = (qs: string) => new Request(`http://localhost:3200/api/export/requests${qs}`)

beforeEach(() => {
  mockCreateExport.mockClear()
  getSession.mockImplementation(async () => ({ user: { id: 'user-1' } }))
  resolveWorkspace.mockImplementation(async () => ({ workspace: { id: WS }, role: 'member' }))
})

afterAll(() => {
  getSession.mockImplementation(async () => null)
  resolveWorkspace.mockImplementation(async () => null)
})

describe('GET /api/export/requests', () => {
  test('401 without a session, and never queries', async () => {
    getSession.mockImplementation(async () => null)
    const res = await GET(req('?days=30'))
    expect(res.status).toBe(401)
    expect(mockCreateExport).not.toHaveBeenCalled()
  })

  test('403 when the user has no workspace', async () => {
    resolveWorkspace.mockImplementation(async () => null)
    const res = await GET(req('?days=30'))
    expect(res.status).toBe(403)
    expect(mockCreateExport).not.toHaveBeenCalled()
  })

  test('400 with a readable message for invalid filters', async () => {
    const res = await GET(req('?days=365&status=weird'))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain('days')
    expect(body.error).toContain('status')
    expect(mockCreateExport).not.toHaveBeenCalled()
  })

  test('uses the resolved workspace, never one from the query string', async () => {
    await GET(req(`?days=7&workspaceId=00000000-0000-0000-0000-000000000000`))
    expect(mockCreateExport.mock.calls[0]?.[0]).toBe(WS)
  })

  test('passes the parsed filters through', async () => {
    await GET(req('?days=7&model=gpt-4o&status=blocked&provider=openai&env=prod&userId=acct_1'))
    expect(mockCreateExport.mock.calls[0]?.[1]).toEqual({
      days: 7,
      model: 'gpt-4o',
      status: 'blocked',
      provider: 'openai',
      env: 'prod',
      userId: 'acct_1',
    })
  })

  test('streams CSV with download, cache and truncation headers', async () => {
    const res = await GET(req('?days=30'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="tokenlens-requests-30d-\d{4}-\d{2}-\d{2}\.csv"$/,
    )
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('X-Export-Truncated')).toBe('true')
    expect(res.headers.get('X-Export-Rows')).toBe('100000')
    expect(res.headers.get('X-Export-Matching')).toBe('120000')
    expect(await res.text()).toBe('time_utc,request_id\r\n')
  })

  test('500 with a generic message when the export cannot start', async () => {
    mockCreateExport.mockImplementationOnce(async () => {
      throw new Error('ClickHouse down: secret host details')
    })
    const errSpy = mock(() => {})
    const orig = console.error
    console.error = errSpy
    try {
      const res = await GET(req('?days=7'))
      expect(res.status).toBe(500)
      expect(((await res.json()) as { error: string }).error).not.toContain('secret')
    } finally {
      console.error = orig
    }
  })
})
