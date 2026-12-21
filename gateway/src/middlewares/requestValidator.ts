import type { MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { AppError, ValidationError } from '@tokenlens/shared'
import { env } from '../env.ts'

// URL-overriding fields are rejected structurally rather than by scanning the
// raw body for IP substrings — substring scans false-positive on message
// content ("call me at 10.30") while missing encoded addresses. No
// user-controlled value is ever used as a URL: the schema is strict and the
// provider URL is built from DB-sourced config only.
const FORBIDDEN_KEYS = ['base_url', 'api_base', 'baseURL', 'azure_endpoint'] as const

const bodySchema = z
  .object({
    model: z.string().min(1),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant', 'system']),
          content: z.string(),
        }),
      )
      .min(1),
    stream: z.boolean().optional(),
    max_tokens: z.number().int().positive().optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .strict()

// x-tokenlens-config must be a JSON object; null, arrays and primitives are
// rejected, as are non-string tag values. Unknown keys are ignored.
const configSchema = z.object({
  featureTag: z.string().optional(),
  userIdTag: z.string().optional(),
  envTag: z.string().optional(),
})

type TLConfig = z.infer<typeof configSchema>

/**
 * Text chat completions are small: 2 MiB is roughly 500k tokens, beyond any
 * supported model's context window. Larger bodies are rejected before they
 * are buffered in memory or forwarded upstream.
 */
export const MAX_BODY_BYTES = 2 * 1024 * 1024

export class PayloadTooLargeError extends AppError {
  constructor() {
    super(
      `Request body exceeds the ${MAX_BODY_BYTES / (1024 * 1024)} MB limit`,
      'PAYLOAD_TOO_LARGE',
      413,
    )
  }
}

// Content-Length is checked first so honest oversized requests fail without
// reading anything; the byte count while reading enforces the limit when the
// header is absent (chunked) or understates the body.
async function readBodyWithLimit(req: Request): Promise<string> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new PayloadTooLargeError()
  if (!req.body) return ''

  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      throw new PayloadTooLargeError()
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

export const requestValidator: MiddlewareHandler = async (c, next) => {
  const rawBody = await readBodyWithLimit(c.req.raw)

  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    throw new ValidationError('Invalid JSON body')
  }

  if (parsed !== null && typeof parsed === 'object') {
    for (const key of FORBIDDEN_KEYS) {
      if (key in parsed) {
        throw new ValidationError(`Custom ${key} not allowed`)
      }
    }
  }

  const result = bodySchema.safeParse(parsed)
  if (!result.success) {
    throw new ValidationError(result.error.issues[0]?.message ?? 'Invalid request body')
  }

  const body = result.data
  c.set('body', body)
  c.set('isStreaming', body.stream === true)

  // Attribution headers
  const headerFeature = c.req.header('X-TL-Feature')
  const headerUserId = c.req.header('X-TL-User-Id')
  const headerEnv = c.req.header('X-TL-Env')

  // x-tokenlens-config is lower priority — only used when the direct header is absent
  let config: TLConfig = {}
  const configHeader = c.req.header('x-tokenlens-config')
  if (configHeader !== undefined) {
    let rawConfig: unknown
    try {
      rawConfig = JSON.parse(configHeader)
    } catch {
      throw new ValidationError('Invalid x-tokenlens-config JSON')
    }
    const configResult = configSchema.safeParse(rawConfig)
    if (!configResult.success) {
      throw new ValidationError(
        'Invalid x-tokenlens-config: expected a JSON object with optional string featureTag, userIdTag and envTag',
      )
    }
    config = configResult.data
  }

  c.set('featureTag', headerFeature ?? config.featureTag ?? '')
  c.set('userIdTag', headerUserId ?? config.userIdTag ?? '')
  c.set('envTag', headerEnv ?? config.envTag ?? env.GATEWAY_ENV)

  await next()
}
