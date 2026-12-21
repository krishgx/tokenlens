import { describe, test, expect } from 'bun:test'
import { StreamUsageMeter, withStreamUsageRequested } from './streamUsage.ts'

/** Feeds text through the meter in the given pieces; returns the final usage. */
function meter(pieces: string[]) {
  const m = new StreamUsageMeter()
  const errors = pieces.map((p) => m.push(p))
  return { usage: m.end(), errors }
}

/** Splits a string into pieces of n characters, so lines land across chunk boundaries. */
function every(text: string, n: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n))
  return out
}

const OPENAI_STREAM =
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":""}}],"usage":null}\n\n' +
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hello"}}],"usage":null}\n\n' +
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\n\n' +
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":13,"completion_tokens":7,"total_tokens":20}}\n\n' +
  'data: [DONE]\n\n'

const ANTHROPIC_STREAM =
  'event: message_start\n' +
  'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-3-5-sonnet","stop_reason":null,"usage":{"input_tokens":25,"output_tokens":1}}}\n\n' +
  'event: content_block_start\n' +
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
  'event: ping\n' +
  'data: {"type": "ping"}\n\n' +
  'event: content_block_delta\n' +
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi there"}}\n\n' +
  'event: content_block_stop\n' +
  'data: {"type":"content_block_stop","index":0}\n\n' +
  'event: message_delta\n' +
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":15}}\n\n' +
  'event: message_stop\n' +
  'data: {"type":"message_stop"}\n\n'

const GEMINI_STREAM =
  'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}],"role":"model"}}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":1,"totalTokenCount":10}}\r\n\r\n' +
  'data: {"candidates":[{"content":{"parts":[{"text":"lo"}],"role":"model"},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":4,"totalTokenCount":13}}\r\n\r\n'

describe('StreamUsageMeter', () => {
  test('OpenAI final usage chunk (include_usage)', () => {
    expect(meter([OPENAI_STREAM]).usage).toEqual({ tokensIn: 13, tokensOut: 7 })
  })

  test('Anthropic: input from message_start, output from the last message_delta', () => {
    expect(meter([ANTHROPIC_STREAM]).usage).toEqual({ tokensIn: 25, tokensOut: 15 })
  })

  test('Gemini usageMetadata with CRLF line endings, latest values win', () => {
    expect(meter([GEMINI_STREAM]).usage).toEqual({ tokensIn: 9, tokensOut: 4 })
  })

  test('Gemini thinking tokens count as output', () => {
    const s =
      'data: {"candidates":[],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3,"thoughtsTokenCount":20}}\n\n'
    expect(meter([s]).usage).toEqual({ tokensIn: 5, tokensOut: 23 })
  })

  test.each([1, 3, 7, 64])('lines split across %i-character chunks are still metered', (n) => {
    expect(meter(every(OPENAI_STREAM, n)).usage).toEqual({ tokensIn: 13, tokensOut: 7 })
    expect(meter(every(ANTHROPIC_STREAM, n)).usage).toEqual({ tokensIn: 25, tokensOut: 15 })
    expect(meter(every(GEMINI_STREAM, n)).usage).toEqual({ tokensIn: 9, tokensOut: 4 })
  })

  test('tolerates comments, blank lines, invalid JSON, data: without a space, and no trailing newline', () => {
    const s =
      ': keep-alive comment\n\n' +
      'data: {not json "usage"\n\n' +
      'event: something\n' +
      'data:{"usage":{"prompt_tokens":4,"completion_tokens":2}}'
    expect(meter([s]).usage).toEqual({ tokensIn: 4, tokensOut: 2 })
  })

  test('stream without usage meters zero', () => {
    const s = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    expect(meter([s]).usage).toEqual({ tokensIn: 0, tokensOut: 0 })
  })

  test('Gemini plain JSON body (no SSE lines) is parsed at the end', () => {
    const doc = JSON.stringify(
      { candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 2 } },
      null,
      2,
    )
    expect(meter(every(doc, 10)).usage).toEqual({ tokensIn: 6, tokensOut: 2 })
    expect(meter([`[${doc}]`]).usage).toEqual({ tokensIn: 6, tokensOut: 2 })
  })

  describe('error events', () => {
    test('top-level "error" key is reported on the push that completes the line', () => {
      const { errors } = meter([
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"error":{"message":"quota exce',
        'eded"}}\n\n',
      ])
      expect(errors).toEqual([false, false, true])
    })

    test('Anthropic error event is detected', () => {
      const { errors } = meter([
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
      ])
      expect(errors).toEqual([true])
    })

    test('assistant content containing "error" is not an error event', () => {
      const { errors } = meter(['data: {"choices":[{"delta":{"content":"an \\"error\\" occurred"}}]}\n\n'])
      expect(errors).toEqual([false])
    })
  })
})

describe('withStreamUsageRequested', () => {
  test('adds include_usage', () => {
    expect(withStreamUsageRequested({ model: 'm', stream: true })).toEqual({
      model: 'm',
      stream: true,
      stream_options: { include_usage: true },
    })
  })

  test('keeps other stream_options and forces include_usage on', () => {
    expect(
      withStreamUsageRequested({ stream_options: { include_usage: false, other: 1 } }),
    ).toEqual({ stream_options: { include_usage: true, other: 1 } })
  })
})
