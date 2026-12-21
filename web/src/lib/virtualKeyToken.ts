// A virtual key's secret token is the `tl-vk-` prefix plus the key's id.
// The gateway also accepts the bare id, but the product always shows the prefix.

export const VIRTUAL_KEY_PREFIX = 'tl-vk-'

/** Placeholder for docs and examples where no real key is known. */
export const VIRTUAL_KEY_PLACEHOLDER = `${VIRTUAL_KEY_PREFIX}…`

export function toVirtualKeyToken(id: string): string {
  return id.startsWith(VIRTUAL_KEY_PREFIX) ? id : `${VIRTUAL_KEY_PREFIX}${id}`
}

/** 'tl-vk-9d34…ca90': enough to recognise a key, never enough to use it. */
export function maskVirtualKeyToken(id: string): string {
  const bare = id.startsWith(VIRTUAL_KEY_PREFIX) ? id.slice(VIRTUAL_KEY_PREFIX.length) : id
  if (bare.length <= 8) return `${VIRTUAL_KEY_PREFIX}…`
  return `${VIRTUAL_KEY_PREFIX}${bare.slice(0, 4)}…${bare.slice(-4)}`
}
