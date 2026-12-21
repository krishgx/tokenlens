// tRPC reports a Zod input failure with the stringified issue array as its
// message. Turn any error into one sentence a person can read.

type ZodIssueLike = { message?: unknown }

function firstIssueMessage(message: string): string | null {
  const trimmed = message.trim()
  if (!trimmed.startsWith('[')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!Array.isArray(parsed)) return null
    for (const issue of parsed as ZodIssueLike[]) {
      if (issue && typeof issue.message === 'string' && issue.message.trim()) return issue.message.trim()
    }
    return null
  } catch {
    return null
  }
}

function looksLikeJson(message: string): boolean {
  const t = message.trim()
  return t.startsWith('[') || t.startsWith('{')
}

/**
 * The first Zod issue's message when the error carries a Zod issue array,
 * otherwise the plain server message, otherwise `fallback`.
 */
export function trpcErrorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  const message =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string'
      ? (err as { message: string }).message
      : ''
  if (!message.trim()) return fallback
  const issue = firstIssueMessage(message)
  if (issue) return issue
  // Never show raw JSON we could not interpret.
  if (looksLikeJson(message)) return fallback
  return message.trim()
}
