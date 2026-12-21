// End-to-end logging and spend-accounting contract across budgetEnforcer, the
// proxy/stream handlers and errorHandler. Spend counters live in an in-memory
// ledger and every enqueued job is settled the way the worker settles it:
// adjustSpend(cost(tokens) - reservedCostUsd). After a blocked or failed
// request the ledger must end exactly where it started.
import { describe, test, expect, mock, beforeEach } from 'bun:test'
import { Hono } from 'hono'
import {
  ValidationError,
  AppError,
  AuthError,
  RateLimitError,
  ProviderError,
  BudgetExceededError,
} from '../../packages/shared/src/errors'
import { calculateCost } from '../../packages/shared/src/services/costCalculator'
import type { WorkspaceContext } from '../../packages/shared/src/types'
import type { ModelPricing } from '../../packages/shared/src/db/schema'
import type { IngestionJobData } from '../../packages/shared/src/queues/types'

const ledger = { key: 0, ws: 0 }
let wsCap: number | null = null

const mockReserveSpend = mock(async (_k: string, _w: string, cost: number) => {
  ledger.key += cost
  ledger.ws += cost
  return { keySpend: ledger.key, wsSpend: ledger.ws }
})
const mockAdjustSpend = mock(async (_k: string, _w: string, delta: number) => {
  ledger.key += delta
  ledger.ws += delta
})
const mockReleaseSpend = mock(async (k: string, w: string, cost: number) => {
  if (cost <= 0) return
  await mockAdjustSpend(k, w, -cost)
})
const mockIngestionAdd = mock(async (_name: string, _job: IngestionJobData) => ({ id: 'job-1' }))

mock.module('@tokenlens/shared', () => ({
  dragonflyClient: {
    get: mock(async () => null),
    setex: mock(async () => 'OK' as const),
    pipeline: () => ({
      zremrangebyscore: mock(() => {}),
      zadd: mock(() => {}),
      expire: mock(() => {}),
      zcard: mock(() => {}),
      exec: mock(async () => []),
    }),
  },
  // Every error class gateway code imports must be here: Bun keeps the first
  // mock of a module for later test files.
  calculateCost,
  AppError,
  AuthError,
  RateLimitError,
  ValidationError,
  ProviderError,
  BudgetExceededError,
}))

mock.module('@tokenlens/shared/workspaceRepo', () => ({
  getBudgetCap: mock(async () => wsCap),
}))

mock.module('@tokenlens/shared/services/budgetService', () => ({
  reserveSpend: mockReserveSpend,
  releaseSpend: mockReleaseSpend,
  adjustSpend: mockAdjustSpend,
}))

// input $10/M, output $30/M
const PRICING = {
  id: 'price-1',
  provider: 'openai',
  model_pattern: 'gpt-4o',
  input_price_per_m: '10',
  output_price_per_m: '30',
  updated_at: new Date(),
} as ModelPricing

mock.module('@tokenlens/shared/pricingRepo', () => ({
  findByPattern: mock(async () => PRICING),
}))

mock.module('@tokenlens/shared/queues/definitions', () => ({
  ingestionQueue: { add: mockIngestionAdd },
}))

// Registry mock must keep all 3 providers: other test files assert on
// Object.keys(providerRegistry) and mock.module leaks across files.
const passthroughProvider = (name: string, chatEndpoint: string) => ({
  name,
  chatEndpoint,
  transformRequest: (body: unknown) => body,
  transformResponse: (body: unknown) => body,
  buildHeaders: (_key: string) => ({ Authorization: 'Bearer test' }),
})

mock.module('./providers/index.ts', () => ({
  providerRegistry: {
    openai: passthroughProvider('openai', '/v1/chat/completions'),
    anthropic: passthroughProvider('anthropic', '/v1/messages'),
    gemini: passthroughProvider('gemini', '/generateContent'),
  },
}))

const { budgetEnforcer } = await import('./middlewares/budgetEnforcer.ts')
const { proxyHandler } = await import('./handlers/proxy.ts')
const { streamHandler } = await import('./handlers/stream.ts')
const { errorHandler } = await import('./errorHandler.ts')

const START = { key: 0.5, ws: 2 }

const BASE_CTX: WorkspaceContext = {
  workspaceId: 'ws-test',
  virtualKeyId: 'vk-test',
  realApiKey: 'sk-real-secret',
  provider: 'openai',
  budgetCap: 10,
}

function makeApp(opts: { ctx?: Partial<WorkspaceContext>; stream?: boolean; resolveKey?: boolean } = {}) {
  const app = new Hono<{ Variables: Record<string, unknown> }>()
  app.onError(errorHandler as never)
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-1')
    c.set('body', {
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'hello there' }],
      stream: opts.stream === true,
    })
    c.set('isStreaming', opts.stream === true)
    c.set('envTag', 'production')
    c.set('featureTag', 'chat')
    c.set('userIdTag', 'acct_1')
    // Stand-in for virtualKeyResolver: failing to resolve means no ctx.
    if (opts.resolveKey === false) throw new AuthError('Invalid virtual key')
    c.set('ctx', { ...BASE_CTX, ...opts.ctx })
    return next()
  })
  app.use('*', budgetEnforcer)
  app.post('/v1/chat/completions', (c) =>
    c.get('isStreaming') ? streamHandler(c as never) : proxyHandler(c as never),
  )
  return app
}

function sse(chunks: string[], failAfter = false): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let i = 0
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i++]))
      } else if (failAfter) {
        controller.error(new Error('ECONNRESET'))
      } else {
        controller.close()
      }
    },
  })
}

function mockFetch(res: { ok: boolean; status: number; json?: unknown; body?: ReadableStream<Uint8Array> }) {
  globalThis.fetch = mock(async () => ({
    ok: res.ok,
    status: res.status,
    body: res.body ?? null,
    json: async () => res.json ?? {},
    text: async () => 'upstream detail: org-PLATFORM-SECRET',
  })) as unknown as typeof fetch
}

async function call(app: Hono<never>): Promise<{ res: Response; text: string }> {
  const res = await app.request('/v1/chat/completions', { method: 'POST' })
  return { res, text: await res.text() }
}

/** Wait for fire-and-forget work, then settle every job like the worker does. */
async function settleLikeWorker(): Promise<IngestionJobData[]> {
  await new Promise((r) => setTimeout(r, 5))
  const jobs = mockIngestionAdd.mock.calls.map((call) => call[1])
  for (const job of jobs) {
    const cost = calculateCost(job.tokensIn, job.tokensOut, PRICING)
    await mockAdjustSpend(job.virtualKeyId, job.workspaceId, cost - (job.reservedCostUsd ?? 0))
  }
  return jobs
}

function expectLedgerUnchanged() {
  expect(ledger.key).toBeCloseTo(START.key, 12)
  expect(ledger.ws).toBeCloseTo(START.ws, 12)
}

beforeEach(() => {
  ledger.key = START.key
  ledger.ws = START.ws
  wsCap = null
  mockIngestionAdd.mockReset()
  mockIngestionAdd.mockImplementation(async () => ({ id: 'job-1' }))
  mockReserveSpend.mockClear()
  mockReleaseSpend.mockClear()
  mockAdjustSpend.mockClear()
})

describe('blocked requests', () => {
  test('key cap exceeded: 429, one row with status 429 and zero usage, counters unchanged', async () => {
    const { res } = await call(makeApp({ ctx: { budgetCap: 0.0001 } }) as never)
    expect(res.status).toBe(429)

    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      statusCode: 429,
      tokensIn: 0,
      tokensOut: 0,
      reservedCostUsd: 0,
      workspaceId: 'ws-test',
      virtualKeyId: 'vk-test',
      provider: 'openai',
      model: 'gpt-4o',
      envTag: 'production',
      featureTag: 'chat',
      userIdTag: 'acct_1',
      requestId: 'req-1',
    })
    expect(JSON.stringify(jobs[0])).not.toContain('sk-real-secret')
    expectLedgerUnchanged()
  })

  test('workspace cap exceeded: 429 logged, counters unchanged', async () => {
    wsCap = 1
    const { res } = await call(makeApp({ ctx: { budgetCap: null } }) as never)
    expect(res.status).toBe(429)

    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.statusCode).toBe(429)
    expectLedgerUnchanged()
  })

  test('request rejected before the key resolves is not logged', async () => {
    const { res } = await call(makeApp({ resolveKey: false }) as never)
    expect(res.status).toBe(401)
    expect(await settleLikeWorker()).toHaveLength(0)
  })
})

describe('upstream failures (non-stream)', () => {
  test('upstream 500 → client 502, one row with 502, counters unchanged', async () => {
    mockFetch({ ok: false, status: 500 })
    const { res, text } = await call(makeApp() as never)
    expect(res.status).toBe(502)
    expect(text).not.toContain('org-PLATFORM-SECRET')

    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ statusCode: 502, tokensIn: 0, tokensOut: 0, reservedCostUsd: 0 })
    expect(mockReleaseSpend.mock.calls).toHaveLength(1)
    expectLedgerUnchanged()
  })

  test('upstream 429 → client 429, row stores 429', async () => {
    mockFetch({ ok: false, status: 429 })
    const { res } = await call(makeApp() as never)
    expect(res.status).toBe(429)
    const jobs = await settleLikeWorker()
    expect(jobs.map((j) => j.statusCode)).toEqual([429])
    expectLedgerUnchanged()
  })

  test('network failure → client 502, row stores 502', async () => {
    globalThis.fetch = mock(async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const { res } = await call(makeApp() as never)
    expect(res.status).toBe(502)
    const jobs = await settleLikeWorker()
    expect(jobs.map((j) => j.statusCode)).toEqual([502])
    expectLedgerUnchanged()
  })

  test('enqueue failure never changes the response', async () => {
    mockIngestionAdd.mockImplementation(async () => {
      throw new Error('DragonflyDB unavailable')
    })
    mockFetch({ ok: false, status: 500 })
    const { res, text } = await call(makeApp() as never)
    expect(res.status).toBe(502)
    expect(JSON.parse(text)).toMatchObject({ code: 'PROVIDER_ERROR' })
  })

  test('success: one row with status 200, counters end at metered cost', async () => {
    mockFetch({ ok: true, status: 200, json: { choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } } })
    const { res } = await call(makeApp() as never)
    expect(res.status).toBe(200)
    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.statusCode).toBe(200)
    expect(jobs[0]?.reservedCostUsd).toBeGreaterThan(0)
    const actual = calculateCost(100, 50, PRICING)
    expect(ledger.key).toBeCloseTo(START.key + actual, 12)
    expect(ledger.ws).toBeCloseTo(START.ws + actual, 12)
  })
})

describe('upstream failures (stream)', () => {
  test('non-OK before streaming → 502, one row, counters unchanged', async () => {
    mockFetch({ ok: false, status: 503 })
    const { res } = await call(makeApp({ stream: true }) as never)
    expect(res.status).toBe(502)
    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ statusCode: 502, reservedCostUsd: 0 })
    expectLedgerUnchanged()
  })

  test('mid-stream error event → row with 502 carrying the reservation, counters unchanged', async () => {
    mockFetch({
      ok: true,
      status: 200,
      body: sse([
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"error":{"message":"quota for org-PLATFORM-SECRET"}}\n\n',
      ]),
    })
    const { res, text } = await call(makeApp({ stream: true }) as never)
    expect(res.status).toBe(200)
    expect(text).not.toContain('org-PLATFORM-SECRET')

    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.statusCode).toBe(502)
    // Handler returned normally, so budgetEnforcer kept the reservation and
    // the worker is the one that releases it.
    expect(jobs[0]?.reservedCostUsd).toBeGreaterThan(0)
    expect(mockReleaseSpend.mock.calls).toHaveLength(0)
    expectLedgerUnchanged()
  })

  test('upstream connection drops mid-stream → 502 row, generic error event, counters unchanged', async () => {
    mockFetch({
      ok: true,
      status: 200,
      body: sse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], true),
    })
    const { text } = await call(makeApp({ stream: true }) as never)
    expect(text).toContain('Upstream provider error')

    const jobs = await settleLikeWorker()
    expect(jobs.map((j) => j.statusCode)).toEqual([502])
    expectLedgerUnchanged()
  })

  test('completed stream → one 200 row with metered usage', async () => {
    mockFetch({
      ok: true,
      status: 200,
      body: sse([
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"usage":{"prompt_tokens":20,"completion_tokens":10}}\n\n',
        'data: [DONE]\n\n',
      ]),
    })
    await call(makeApp({ stream: true }) as never)
    const jobs = await settleLikeWorker()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ statusCode: 200, tokensIn: 20, tokensOut: 10 })
    expect(ledger.key).toBeCloseTo(START.key + calculateCost(20, 10, PRICING), 12)
  })
})
