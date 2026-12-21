/**
 * Incremental token meter for provider SSE streams.
 *
 * Fed decoded text as it arrives, it buffers partial lines across chunk
 * boundaries and reads usage from every complete `data:` line. Understood
 * shapes (cumulative counters, so the max seen is the latest value):
 * - OpenAI: `{"usage":{"prompt_tokens":n,"completion_tokens":m}}` on the final
 *   chunk (only sent when the request has stream_options.include_usage).
 * - Anthropic: `message_start` carries `message.usage.input_tokens`, later
 *   `message_delta` events carry cumulative `usage.output_tokens`.
 * - Gemini: `usageMetadata.promptTokenCount` / `candidatesTokenCount` (plus
 *   `thoughtsTokenCount`, billed as output) on data chunks.
 * A body that never contains an SSE data line (Gemini answering a stream
 * request with one plain JSON document) is parsed as JSON once it ends.
 */

export interface StreamUsage {
  tokensIn: number
  tokensOut: number
}

/** A single line longer than this is not a usage or error event; it is skipped. */
const MAX_LINE_CHARS = 1024 * 1024
/** Plain-JSON (non-SSE) bodies are kept up to this size for the end-of-stream parse. */
const MAX_RAW_BODY_CHARS = 4 * 1024 * 1024

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0

export class StreamUsageMeter {
  private partial = ''
  private skippingLongLine = false
  private sawDataLine = false
  private raw = ''
  private rawOverflow = false
  private tokensIn = 0
  private tokensOut = 0

  /**
   * Feeds the next piece of decoded text. Returns true when a complete line
   * in it (or completed by it) is an upstream error event.
   */
  push(text: string): boolean {
    if (!this.sawDataLine && !this.rawOverflow) {
      if (this.raw.length + text.length <= MAX_RAW_BODY_CHARS) this.raw += text
      else {
        this.raw = ''
        this.rawOverflow = true
      }
    }

    let errorEvent = false
    let start = 0
    let nl = text.indexOf('\n')
    while (nl !== -1) {
      const piece = text.slice(start, nl)
      if (this.skippingLongLine) {
        this.skippingLongLine = false
      } else if (this.handleLine(this.partial + piece)) {
        errorEvent = true
      }
      this.partial = ''
      start = nl + 1
      nl = text.indexOf('\n', start)
    }
    if (!this.skippingLongLine) {
      this.partial += text.slice(start)
      if (this.partial.length > MAX_LINE_CHARS) {
        this.partial = ''
        this.skippingLongLine = true
      }
    }
    return errorEvent
  }

  /** Flushes a final unterminated line and, for non-SSE bodies, parses the whole body. */
  end(): StreamUsage {
    if (this.partial && !this.skippingLongLine) this.handleLine(this.partial)
    this.partial = ''
    if (!this.sawDataLine && !this.rawOverflow && this.raw.trim()) {
      try {
        const doc = JSON.parse(this.raw) as unknown
        for (const item of Array.isArray(doc) ? doc : [doc]) this.readUsage(item)
      } catch {}
    }
    this.raw = ''
    return this.usage
  }

  get usage(): StreamUsage {
    return { tokensIn: this.tokensIn, tokensOut: this.tokensOut }
  }

  /** Returns true when the line is an upstream error event. */
  private handleLine(rawLine: string): boolean {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.startsWith('data:')) return false
    this.sawDataLine = true
    this.raw = ''
    const payload = line.slice(line.startsWith('data: ') ? 6 : 5).trim()
    if (payload === '' || payload === '[DONE]') return false
    // Cheap prefilter: most content deltas carry neither key.
    const mayHaveUsage = payload.includes('sage')
    const mayHaveError = payload.includes('"error"')
    if (!mayHaveUsage && !mayHaveError) return false
    let data: unknown
    try {
      data = JSON.parse(payload)
    } catch {
      return false
    }
    if (!isObject(data)) return false
    this.readUsage(data)
    // Only a top-level "error" key marks an error event; assistant content
    // that merely contains the word sits under choices/candidates/delta.
    return 'error' in data
  }

  private readUsage(data: unknown): void {
    if (!isObject(data)) return
    // OpenAI final chunk, and Anthropic message_delta (output_tokens only).
    if (isObject(data.usage)) {
      const u = data.usage
      this.tokensIn = Math.max(this.tokensIn, num(u.prompt_tokens), num(u.input_tokens))
      this.tokensOut = Math.max(this.tokensOut, num(u.completion_tokens), num(u.output_tokens))
    }
    // Anthropic message_start.
    if (isObject(data.message) && isObject(data.message.usage)) {
      const u = data.message.usage
      this.tokensIn = Math.max(this.tokensIn, num(u.input_tokens))
      this.tokensOut = Math.max(this.tokensOut, num(u.output_tokens))
    }
    // Gemini.
    if (isObject(data.usageMetadata)) {
      const u = data.usageMetadata
      this.tokensIn = Math.max(this.tokensIn, num(u.promptTokenCount))
      this.tokensOut = Math.max(
        this.tokensOut,
        num(u.candidatesTokenCount) + num(u.thoughtsTokenCount),
      )
    }
  }
}

/**
 * OpenAI only reports usage on a stream when asked. Applied to the already
 * transformed upstream body; any client-supplied stream_options are kept.
 */
export function withStreamUsageRequested(body: unknown): unknown {
  if (!isObject(body)) return body
  const existing = isObject(body.stream_options) ? body.stream_options : {}
  return { ...body, stream_options: { ...existing, include_usage: true } }
}
