import { describe, test, expect, mock, beforeEach, afterEach } from 'bun:test'
import { ClickhouseWriter } from './writer.ts'
import type { RequestLogRow } from './client.ts'

function row(id: string): RequestLogRow {
  return {
    request_id: id,
    workspace_id: 'ws-1',
    virtual_key_id: 'vkh_1',
    provider: 'openai',
    model: 'gpt-4o-mini',
    env_tag: 'test',
    feature_tag: '',
    user_id_tag: '',
    tokens_in: 1,
    tokens_out: 1,
    cost_usd: 0,
    latency_ms: 1,
    status_code: 200,
    created_at: '2026-12-02 21:57:00.123',
  }
}

const ids = (rows: RequestLogRow[]) => rows.map((r) => r.request_id)

let written: string[]
let origWarn: typeof console.warn
let origError: typeof console.error
let errorSpy: ReturnType<typeof mock>

beforeEach(() => {
  written = []
  origWarn = console.warn
  origError = console.error
  errorSpy = mock((..._args: unknown[]) => {})
  console.warn = mock(() => {}) as typeof console.warn
  console.error = errorSpy as typeof console.error
})

afterEach(() => {
  console.warn = origWarn
  console.error = origError
})

function makeWriter(insert: (rows: RequestLogRow[]) => Promise<void>, maxAttempts = 3) {
  return new ClickhouseWriter({ insert, flushIntervalMs: 0, maxAttempts })
}

describe('ClickhouseWriter', () => {
  test('writes buffered rows on flush', async () => {
    const insert = mock(async (rows: RequestLogRow[]) => {
      written.push(...ids(rows))
    })
    const w = makeWriter(insert)
    w.add(row('a'))
    w.add(row('b'))
    await w.flush()
    expect(written).toEqual(['a', 'b'])
    expect(w.pendingRowCount).toBe(0)
    await w.flush()
    expect(insert).toHaveBeenCalledTimes(1)
  })

  test('flushes early when batchSize is reached', async () => {
    const insert = mock(async (rows: RequestLogRow[]) => {
      written.push(...ids(rows))
    })
    const w = new ClickhouseWriter({ insert, flushIntervalMs: 0, batchSize: 2 })
    w.add(row('a'))
    expect(insert).toHaveBeenCalledTimes(0)
    w.add(row('b'))
    await w.flush()
    expect(written).toEqual(['a', 'b'])
  })

  test('failed batch is retried on a later flush and then succeeds', async () => {
    let calls = 0
    const insert = mock(async (rows: RequestLogRow[]) => {
      calls += 1
      if (calls === 1) throw new Error('clickhouse down')
      written.push(...ids(rows))
    })
    const w = makeWriter(insert)
    w.add(row('a'))
    await w.flush()
    expect(written).toEqual([])
    expect(w.pendingRowCount).toBe(1)
    await w.flush()
    expect(written).toEqual(['a'])
    expect(w.pendingRowCount).toBe(0)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('gives up after maxAttempts and logs the row count and error', async () => {
    const boom = new Error('Cannot parse input')
    const insert = mock(async () => {
      throw boom
    })
    const w = makeWriter(insert, 3)
    w.add(row('bad'))
    await w.flush()
    await w.flush()
    expect(errorSpy).not.toHaveBeenCalled()
    await w.flush()
    expect(insert).toHaveBeenCalledTimes(3)
    expect(w.pendingRowCount).toBe(0)
    expect(errorSpy).toHaveBeenCalledTimes(1)
    const [message, err] = errorSpy.mock.calls[0] as [string, unknown]
    expect(message).toContain('DROPPING 1 row')
    expect(err).toBe(boom)
    await w.flush()
    expect(insert).toHaveBeenCalledTimes(3)
  })

  test('rows added during a failing flush are still written', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const insert = mock(async (rows: RequestLogRow[]) => {
      if (rows.some((r) => r.request_id === 'bad')) {
        await gate
        throw new Error('Cannot parse input')
      }
      written.push(...ids(rows))
    })
    const w = makeWriter(insert, 1)
    w.add(row('bad'))
    const first = w.flush()
    w.add(row('good'))
    release()
    await first
    await w.flush()
    expect(written).toEqual(['good'])
    expect(w.pendingRowCount).toBe(0)
    expect(errorSpy).toHaveBeenCalledTimes(1)
  })

  test('a bad row only drops itself, not the good rows batched with it', async () => {
    const insert = mock(async (rows: RequestLogRow[]) => {
      if (rows.some((r) => r.request_id === 'bad')) throw new Error('Cannot parse input')
      written.push(...ids(rows))
    })
    const w = makeWriter(insert, 2)
    for (const id of ['a', 'b', 'bad', 'c']) w.add(row(id))
    await w.close()
    expect(written.sort()).toEqual(['a', 'b', 'c'])
    expect(errorSpy).toHaveBeenCalledTimes(1)
  })

  test('concurrent flush calls never insert the same rows twice', async () => {
    const insert = mock(async (rows: RequestLogRow[]) => {
      await new Promise((r) => setTimeout(r, 5))
      written.push(...ids(rows))
    })
    const w = makeWriter(insert)
    w.add(row('a'))
    const p1 = w.flush()
    const p2 = w.flush()
    w.add(row('b'))
    await Promise.all([p1, p2])
    expect(written).toEqual(['a', 'b'])
  })

  test('close() writes everything buffered and never rejects', async () => {
    const insert = mock(async (rows: RequestLogRow[]) => {
      written.push(...ids(rows))
    })
    const w = new ClickhouseWriter({ insert, flushIntervalMs: 50 })
    w.add(row('a'))
    await w.close()
    expect(written).toEqual(['a'])
  })
})
