import type { Workspace } from '../db/schema.ts'
import type { WorkspaceRole } from '../types.ts'

// Pure selection rules for the active workspace. No database imports, so they
// stay unit-testable without mocking the repositories.

export type WorkspaceMembership = { workspace: Workspace; role: WorkspaceRole }

/** Name of the httpOnly cookie that remembers the user's active workspace. */
export const ACTIVE_WORKSPACE_COOKIE = 'tl_ws'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/**
 * The preferred workspace if the user is a member of it, otherwise the oldest
 * membership, otherwise null. `memberships` must be the user's own
 * memberships, oldest first.
 */
export function pickActiveMembership(
  memberships: WorkspaceMembership[],
  preferredWorkspaceId: string | null,
): WorkspaceMembership | null {
  if (isWorkspaceId(preferredWorkspaceId)) {
    const preferred = preferredWorkspaceId.toLowerCase()
    const match = memberships.find((m) => m.workspace.id.toLowerCase() === preferred)
    if (match) return match
  }
  return memberships[0] ?? null
}
