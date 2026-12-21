import { describe, test, expect, mock, beforeEach } from 'bun:test'
import { Hono } from 'hono'
import {
  AuthError,
  AppError,
  RateLimitError,
  ValidationError,
  ProviderError,
  BudgetExceededError,
} from '../../../packages/shared/src/errors'
import { calculateCost } from '../../../packages/shared/src/services/costCalculator'
import type { WorkspaceContext } from '../../../packages/shared/src/types'

const mockIngestionAdd = mock(async (_name: string, _data: unknown) => ({} as never))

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
  AuthError,
  AppError,
  RateLimitError,
  ValidationError,
  ProviderError,
  BudgetExceededError,
  calculateCost,
}))

mock.module('@tokenlens/shared/queues/definitions', () => ({
  ingestionQueue: { add: mockIngestionAdd },
}))

// Registry mock must keep all 3 providers — other test files assert on
// Object.keys(providerRegistry) and mock.module leaks across files.
const passthroughProvider = (name: string, chatEndpoint: string) => ({
  name,
  chatEndpoint,
  transformRequest: (body: unknown) => body,
  transformResponse: (body: unknown) => body,
  buildHeaders: (_key: string) => ({ Authorization: 'Bearer test' }),
})

mock.module('../providers/index.ts', () => ({
  providerRegistry: {
    openai: passthroughProvider('openai', '/v1/chat/completions'),
    anthropic: passthroughProvider('anthropic', '/v1/messages'),
    gemini: passthroughProvider('gemini', '/generateContent'),
  },
}))

const { streamHandler } = await import('./stream.ts')

const MOCK_CTX: WorkspaceContext = {
  workspaceId: 'ws-123',
  virtualKeyId: 'tl-vk-abc',
  realApiKey: 'sk-real-key',
  provider: 'openai',
  budgetCap: null,
}

const MOCK_BODY = {
  model: 'gpt-4o-mini',
  messages: [{ role: 'user' as const, content: 'hello' }],
}

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

function makeFetchMock(chunks: string[], ok = true, status = 200) {
  return mock(async () => ({
    ok,
    status,
    body: sseBody(chunks),
    text: async () => '',
  }))
}

function byteBody(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

function makeByteFetchMock(chunks: Uint8Array[]) {
  return mock(async (_url: string, _init: RequestInit) => ({
    ok: true,
    status: 200,
    body: byteBody(chunks),
    text: async () => '',
  }))
}

/** Splits text into chunks of n bytes, so lines (and characters) straddle chunk boundaries. */
function byteChunks(text: string, n: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text)
  const out: Uint8Array[] = []
  for (let i = 0; i < bytes.length; i += n) out.push(bytes.slice(i, i + n))
  return out
}

async function streamAndGetJob(provider: string, chunks: Uint8Array[]) {
  const fetchMock = makeByteFetchMock(chunks)
  globalThis.fetch = fetchMock as unknown as typeof fetch
  const res = await makeApp(provider).request('/v1/chat/completions', { method: 'POST' })
  const bytes = new Uint8Array(await res.arrayBuffer())
  await new Promise((r) => setTimeout(r, 0))
  expect(mockIngestionAdd.mock.calls).toHaveLength(1)
  const job = mockIngestionAdd.mock.calls[0]?.[1] as { tokensIn: number; tokensOut: number; statusCode: number }
  const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>
  return { bytes, job, sentBody }
}

function makeApp(providerName = 'openai') {
  const app = new Hono<{ Variables: Record<string, unknown> }>()
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ code: err.code, error: err.message }, err.status as 400 | 401 | 429 | 502)
    }
    return c.json({ code: 'INTERNAL_ERROR' }, 500)
  })
  app.post('/v1/chat/completions', async (c) => {
    c.set('ctx', { ...MOCK_CTX, provider: providerName })
    c.set('body', MOCK_BODY)
    c.set('isStreaming', true)
    c.set('requestId', 'req-test-123')
    c.set('envTag', 'test')
    c.set('featureTag', 'chat')
    c.set('userIdTag', 'user-456')
    return streamHandler(c as never)
  })
  return app
}

beforeEach(() => {
  mockIngestionAdd.mockClear()
})

describe('streamHandler', () => {
  test('normal SSE chunks pass through verbatim', async () => {
    globalThis.fetch = makeFetchMock([
      'data: {"choices":[{"delta":{"content":"hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
      'data: [DONE]\n\n',
    ]) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    const text = await res.text()

    expect(res.status).toBe(200)
    expect(text).toContain('"hel"')
    expect(text).toContain('data: [DONE]')
  })

  test('mid-stream upstream error event replaced with generic event, detail never reaches client', async () => {
    globalThis.fetch = makeFetchMock([
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
      'data: {"error":{"message":"You exceeded your current quota for org-PLATFORM-SECRET","type":"insufficient_quota"}}\n\n',
    ]) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    const text = await res.text()

    expect(text).not.toContain('org-PLATFORM-SECRET')
    expect(text).not.toContain('insufficient_quota')
    expect(text).toContain('"Upstream provider error"')
  })

  test('assistant content containing the word "error" is NOT filtered', async () => {
    globalThis.fetch = makeFetchMock([
      'data: {"choices":[{"delta":{"content":"an \\"error\\" occurred in your code"}}]}\n\n',
      'data: [DONE]\n\n',
    ]) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    const text = await res.text()

    expect(text).toContain('occurred in your code')
    expect(text).not.toContain('Upstream provider error')
  })

  test('usage chunk captured into ingestion job with tokens', async () => {
    globalThis.fetch = makeFetchMock([
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
      'data: {"usage":{"prompt_tokens":42,"completion_tokens":7}}\n\n',
      'data: [DONE]\n\n',
    ]) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    await res.text()
    await new Promise((r) => setTimeout(r, 0))

    expect(mockIngestionAdd.mock.calls).toHaveLength(1)
    const job = mockIngestionAdd.mock.calls[0]?.[1] as { tokensIn: number; tokensOut: number }
    expect(job.tokensIn).toBe(42)
    expect(job.tokensOut).toBe(7)
  })

  test('error event split across two chunks is still caught', async () => {
    globalThis.fetch = makeFetchMock([
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"error":{"message":"quota for org-',
      'PLATFORM-SECRET"}}\n\n',
    ]) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    const text = await res.text()
    await new Promise((r) => setTimeout(r, 0))

    expect(text).not.toContain('PLATFORM-SECRET')
    expect(text).toContain('"Upstream provider error"')
    expect((mockIngestionAdd.mock.calls[0]?.[1] as { statusCode: number }).statusCode).toBe(502)
  })

  describe('metering per provider (multi-chunk fixtures)', () => {
    // "é" and "€" are multi-byte in UTF-8; 5-byte chunks split them and split
    // every data line across chunk boundaries.
    const OPENAI =
      'data: {"choices":[{"index":0,"delta":{"content":"Café €5"}}],"usage":null}\n\n' +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":6,"total_tokens":17}}\n\n' +
      'data: [DONE]\n\n'
    const ANTHROPIC =
      'event: message_start\n' +
      'data: {"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[],"usage":{"input_tokens":30,"output_tokens":1}}}\n\n' +
      'event: content_block_delta\n' +
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Café €5"}}\n\n' +
      'event: message_delta\n' +
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}\n\n' +
      'event: message_stop\n' +
      'data: {"type":"message_stop"}\n\n'
    const GEMINI =
      'data: {"candidates":[{"content":{"parts":[{"text":"Café"}],"role":"model"}}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":2,"totalTokenCount":10}}\r\n\r\n' +
      'data: {"candidates":[{"content":{"parts":[{"text":" €5"}],"role":"model"},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":5,"totalTokenCount":13}}\r\n\r\n'

    test('OpenAI: include_usage requested upstream, usage metered, bytes unchanged', async () => {
      const { bytes, job, sentBody } = await streamAndGetJob('openai', byteChunks(OPENAI, 5))
      expect(sentBody.stream_options).toEqual({ include_usage: true })
      expect(job).toMatchObject({ tokensIn: 11, tokensOut: 6, statusCode: 200 })
      expect(new TextDecoder().decode(bytes)).toBe(OPENAI)
    })

    test('Anthropic: input from message_start, output from message_delta, no stream_options sent', async () => {
      const { bytes, job, sentBody } = await streamAndGetJob('anthropic', byteChunks(ANTHROPIC, 5))
      expect(sentBody.stream_options).toBeUndefined()
      expect(job).toMatchObject({ tokensIn: 30, tokensOut: 12, statusCode: 200 })
      expect(new TextDecoder().decode(bytes)).toBe(ANTHROPIC)
    })

    test('Gemini: latest usageMetadata metered, CRLF tolerated', async () => {
      const { bytes, job, sentBody } = await streamAndGetJob('gemini', byteChunks(GEMINI, 5))
      expect(sentBody.stream_options).toBeUndefined()
      expect(job).toMatchObject({ tokensIn: 8, tokensOut: 5, statusCode: 200 })
      expect(new TextDecoder().decode(bytes)).toBe(GEMINI)
    })

    test('a data line split across exactly two chunks mid multi-byte character', async () => {
      const line = 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4},"x":"€"}\n\n'
      const bytes = new TextEncoder().encode(line)
      const cut = bytes.indexOf(0xe2) + 1 // inside the 3-byte "€"
      const { bytes: out, job } = await streamAndGetJob('openai', [bytes.slice(0, cut), bytes.slice(cut)])
      expect(job).toMatchObject({ tokensIn: 3, tokensOut: 4 })
      expect(out).toEqual(bytes)
    })
  })

  test('upstream non-OK before streaming — generic 502, no upstream status in body', async () => {
    globalThis.fetch = makeFetchMock([], false, 401) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })

    expect(res.status).toBe(502)
    const body = (await res.json()) as { code: string; error: string }
    expect(body.code).toBe('PROVIDER_ERROR')
    expect(body.error).not.toContain('401')
  })

  test('upstream 429 passes through as 429', async () => {
    globalThis.fetch = makeFetchMock([], false, 429) as unknown as typeof fetch

    const res = await makeApp().request('/v1/chat/completions', { method: 'POST' })
    expect(res.status).toBe(429)
  })
})
