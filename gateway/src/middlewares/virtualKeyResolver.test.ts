import { describe, test, expect, mock, beforeEach } from 'bun:test'
import { Hono } from 'hono'
import { AuthError, AppError, RateLimitError, ValidationError, ProviderError, BudgetExceededError } from '../../../packages/shared/src/errors'
import { calculateCost } from '../../../packages/shared/src/services/costCalculator'

let _cacheData: Record<string, string> = {}
let _dbRow: Record<string, unknown> | null = null

const mockDragonflyGet = mock(async (key: string) => _cacheData[key] ?? null)
const mockDragonflySetex = mock(async (_key: string, _ttl: number, _val: string) => 'OK' as const)
const mockFindById = mock(async (_id: string) => _dbRow)
const mockDecrypt = mock((_ct: string) => 'sk-real-api-key-value')

// Comprehensive mock — covers rateLimiter and requestValidator consumers too
mock.module('@tokenlens/shared', () => ({
  dragonflyClient: {
    get: mockDragonflyGet,
    setex: mockDragonflySetex,
    pipeline: () => ({ zremrangebyscore: mock(() => {}), zadd: mock(() => {}), expire: mock(() => {}), zcard: mock(() => {}), exec: mock(async () => []) }),
  },
  AuthError,
  AppError,
  RateLimitError,
  ValidationError,
  ProviderError,
  BudgetExceededError,
  calculateCost,
}))

mock.module('@tokenlens/shared/keyVault', () => ({ decrypt: mockDecrypt }))
mock.module('@tokenlens/shared/virtualKeyRepo', () => ({ findById: mockFindById }))

const { virtualKeyResolver } = await import('./virtualKeyResolver.ts')

const KEY_ID = '0f8b6d1e-2a3c-4b5d-8e9f-a0b1c2d3e4f5'

const BASE_KEY = {
  id: KEY_ID,
  workspace_id: 'ws-abc',
  name: 'Test Key',
  provider: 'openai',
  encrypted_key: 'enc-data-here',
  budget_cap: '50.00',
  is_active: true,
  created_at: new Date(),
}

const BEARER = `Bearer tl-vk-${KEY_ID}`

function makeApp() {
  const app = new Hono<{ Variables: Record<string, unknown> }>()
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ code: err.code, error: err.message }, err.status as 400 | 401 | 429)
    }
    return c.json({ code: 'INTERNAL_ERROR' }, 500)
  })
  app.use('*', virtualKeyResolver)
  app.post('/test', (c) => c.json({ ctx: c.get('ctx') }))
  return app
}

beforeEach(() => {
  _cacheData = {}
  _dbRow = null
  mockDragonflyGet.mockClear()
  mockDragonflySetex.mockClear()
  mockFindById.mockClear()
  mockDecrypt.mockClear()
})

describe('cache hit path', () => {
  test('next() called and findById NOT called on cache hit', async () => {
    const cached = {
      workspaceId: 'ws-cached',
      virtualKeyId: KEY_ID,
      encryptedKey: 'enc-cached',
      provider: 'openai',
      budgetCap: null,
    }
    _cacheData[`vk:${KEY_ID}`] = JSON.stringify(cached)

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    expect(res.status).toBe(200)
    expect(mockFindById.mock.calls).toHaveLength(0)
    const body = (await res.json()) as { ctx: { workspaceId: string; realApiKey: string } }
    expect(body.ctx.workspaceId).toBe('ws-cached')
  })

  test('cache hit decrypts encryptedKey per request', async () => {
    _cacheData[`vk:${KEY_ID}`] = JSON.stringify({
      workspaceId: 'ws-cached',
      virtualKeyId: KEY_ID,
      encryptedKey: 'enc-cached',
      provider: 'openai',
      budgetCap: null,
    })

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    expect(mockDecrypt).toHaveBeenCalledWith('enc-cached')
    const body = (await res.json()) as { ctx: { realApiKey: string } }
    expect(body.ctx.realApiKey).toBe('sk-real-api-key-value')
  })

  test('legacy cache shape without encryptedKey falls through to DB and rewrites entry', async () => {
    _cacheData[`vk:${KEY_ID}`] = JSON.stringify({
      workspaceId: 'ws-stale',
      virtualKeyId: KEY_ID,
      realApiKey: 'sk-plaintext-legacy',
      provider: 'openai',
      budgetCap: null,
    })
    _dbRow = BASE_KEY

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    expect(res.status).toBe(200)
    expect(mockFindById.mock.calls).toHaveLength(1)
    expect(mockDragonflySetex.mock.calls).toHaveLength(1)
  })
})

describe('cache miss path', () => {
  test('findById called and setex called with TTL 300', async () => {
    _dbRow = BASE_KEY

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    expect(res.status).toBe(200)
    expect(mockFindById.mock.calls).toHaveLength(1)
    expect(mockDragonflySetex.mock.calls).toHaveLength(1)
    const call = mockDragonflySetex.mock.calls[0] as [string, number, string]
    expect(call[1]).toBe(300)
  })

  test('cached payload stores encrypted key, never decrypted plaintext', async () => {
    _dbRow = BASE_KEY

    await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    const payload = (mockDragonflySetex.mock.calls[0] as [string, number, string])[2]
    expect(payload).toContain('enc-data-here')
    expect(payload).not.toContain('sk-real-api-key-value')
    expect(payload).not.toContain('realApiKey')
  })

  test('ctx.provider matches key.provider', async () => {
    _dbRow = { ...BASE_KEY, provider: 'anthropic' }

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    const body = (await res.json()) as { ctx: { provider: string } }
    expect(body.ctx.provider).toBe('anthropic')
  })
})

describe('token formats', () => {
  for (const [label, token] of [
    ['tl-vk-<uuid>', `tl-vk-${KEY_ID}`],
    ['bare <uuid>', KEY_ID],
    ['uppercase uuid', `tl-vk-${KEY_ID.toUpperCase()}`],
  ] as const) {
    test(`${label} resolves to the bare uuid for lookup, cache key and ctx`, async () => {
      _dbRow = { ...BASE_KEY, id: KEY_ID }

      const res = await makeApp().request('/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      expect(res.status).toBe(200)
      expect(mockDragonflyGet).toHaveBeenCalledWith(`vk:${KEY_ID}`)
      expect(mockFindById).toHaveBeenCalledWith(KEY_ID)
      expect((mockDragonflySetex.mock.calls[0] as [string, number, string])[0]).toBe(`vk:${KEY_ID}`)
      const body = (await res.json()) as { ctx: { virtualKeyId: string } }
      expect(body.ctx.virtualKeyId).toBe(KEY_ID)
    })
  }
})

describe('auth failures', () => {
  test('missing Authorization header → 401', async () => {
    const res = await makeApp().request('/test', { method: 'POST' })
    expect(res.status).toBe(401)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('UNAUTHORIZED')
  })

  test('Bearer not starting with tl-vk- → 401, no IO calls', async () => {
    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk-some-random-key' },
    })
    expect(res.status).toBe(401)
    expect(mockDragonflyGet.mock.calls).toHaveLength(0)
    expect(mockFindById.mock.calls).toHaveLength(0)
  })

  for (const token of [
    'tl-vk-deadbeef00',
    'tl-vk-',
    'tl-vk-aabbccdd1122334455667788',
    `tl-vk-${KEY_ID}x`,
    `tl-vk-tl-vk-${KEY_ID}`,
    'not-a-uuid',
  ]) {
    test(`malformed token "${token}" → 401, no IO calls`, async () => {
      const res = await makeApp().request('/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      expect(res.status).toBe(401)
      const body = (await res.json()) as { code: string }
      expect(body.code).toBe('UNAUTHORIZED')
      expect(mockDragonflyGet.mock.calls).toHaveLength(0)
      expect(mockFindById.mock.calls).toHaveLength(0)
    })
  }

  test('valid format but findById returns null → 401', async () => {
    _dbRow = null

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    expect(res.status).toBe(401)
  })
})

describe('security', () => {
  test('ctx.realApiKey is populated from decrypt()', async () => {
    _dbRow = BASE_KEY

    const res = await makeApp().request('/test', {
      method: 'POST',
      headers: { Authorization: BEARER },
    })
    const body = (await res.json()) as { ctx: { realApiKey: string } }
    expect(body.ctx.realApiKey).toBe('sk-real-api-key-value')
  })

  test('realApiKey does not appear in any console.log or console.error call', async () => {
    _dbRow = BASE_KEY
    const consoleSpy = mock((..._args: unknown[]) => {})
    const origLog = console.log
    const origError = console.error
    console.log = consoleSpy as typeof console.log
    console.error = consoleSpy as typeof console.error

    try {
      await makeApp().request('/test', {
        method: 'POST',
        headers: { Authorization: BEARER },
      })
    } finally {
      console.log = origLog
      console.error = origError
    }

    for (const call of consoleSpy.mock.calls) {
      const args = (call as unknown[]).map(String).join(' ')
      expect(args).not.toContain('sk-real-api-key-value')
    }
  })
})
