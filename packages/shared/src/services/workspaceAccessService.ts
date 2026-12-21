import * as workspaceRepo from '../db/repositories/workspaceRepo.ts'
import * as workspaceMemberRepo from '../db/repositories/workspaceMemberRepo.ts'
import * as inviteRepo from '../db/repositories/inviteRepo.ts'
import { isWorkspaceId, pickActiveMembership, type WorkspaceMembership } from './workspaceSelection.ts'

// Which workspace a request acts in. The dashboard remembers the user's choice
// in a cookie, but that value is untrusted input: every request re-checks
// membership in Postgres here, so pages (session.ts) and the API (tRPC
// context) resolve the same workspace and role through one code path.

export {
  ACTIVE_WORKSPACE_COOKIE,
  isWorkspaceId,
  pickActiveMembership,
  type WorkspaceMembership,
} from './workspaceSelection.ts'

/** The workspace a user is acting in, plus their role there. */
export async function resolveActiveWorkspace(
  userId: string,
  preferredWorkspaceId: string | null,
): Promise<WorkspaceMembership | null> {
  const memberships = await workspaceRepo.listMembershipsForUser(userId)
  return pickActiveMembership(memberships, preferredWorkspaceId)
}

export async function listUserWorkspaces(userId: string): Promise<WorkspaceMembership[]> {
  return workspaceRepo.listMembershipsForUser(userId)
}

/** True only when `workspaceId` is a well-formed id the user is currently a member of. */
export async function isMemberOf(userId: string, workspaceId: unknown): Promise<boolean> {
  if (!isWorkspaceId(workspaceId)) return false
  return (await workspaceMemberRepo.getRoleForUser(workspaceId, userId)) !== null
}

export type AcceptInviteResult =
  | { ok: true; workspaceId: string }
  | { ok: false; reason: 'invalid' | 'wrong_email' }

/**
 * Joins the user to the invite's workspace. The token alone never grants
 * membership: the signed-in account's email must match the invite. Repeating
 * an accept (double submit, two tabs) succeeds as long as the user ended up a
 * member, so it never surfaces as an error.
 */
export async function acceptInvite(
  token: string,
  user: { id: string; email: string },
): Promise<AcceptInviteResult> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 200) {
    return { ok: false, reason: 'invalid' }
  }
  const invite = await inviteRepo.findByToken(token)
  if (!invite) return { ok: false, reason: 'invalid' }
  if (user.email.toLowerCase() !== invite.email.toLowerCase()) {
    return { ok: false, reason: 'wrong_email' }
  }

  const alreadyMember = () => isMemberOf(user.id, invite.workspace_id)

  if (invite.accepted_at !== null) {
    return (await alreadyMember())
      ? { ok: true, workspaceId: invite.workspace_id }
      : { ok: false, reason: 'invalid' }
  }
  if (invite.expires_at < new Date()) return { ok: false, reason: 'invalid' }

  try {
    const { workspaceId } = await inviteRepo.accept(token, user.id)
    return { ok: true, workspaceId }
  } catch (err) {
    // Lost a race with a concurrent accept of the same invite.
    if (await alreadyMember()) return { ok: true, workspaceId: invite.workspace_id }
    if (err instanceof Error && err.message === 'Invite invalid or expired') {
      return { ok: false, reason: 'invalid' }
    }
    throw err
  }
}
