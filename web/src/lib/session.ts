import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from './auth.ts'
import {
  ACTIVE_WORKSPACE_COOKIE,
  resolveActiveWorkspace,
  type WorkspaceMembership,
} from '@tokenlens/shared/services/workspaceAccessService'
import type { Workspace, WorkspaceRole } from '@tokenlens/shared'

export async function getSession() {
  try {
    return await auth.api.getSession({ headers: await headers() })
  } catch {
    // Postgres/Dragonfly down or Better Auth query failure — treat as logged out
    // instead of a Next.js 500 overlay.
    return null
  }
}

export async function requireSession() {
  const session = await getSession()
  if (!session) redirect('/login')
  return session
}

/**
 * The workspace this request acts in, and the user's role there. The single
 * entry point for pages and the tRPC context, so both always agree. The cookie
 * only states a preference; membership is re-checked in Postgres every time,
 * and a stale or forged value falls back to the user's oldest membership.
 */
export async function resolveWorkspaceForUser(userId: string): Promise<WorkspaceMembership | null> {
  const preferred = (await cookies()).get(ACTIVE_WORKSPACE_COOKIE)?.value ?? null
  return resolveActiveWorkspace(userId, preferred)
}

/**
 * Remembers the active workspace. Only call after verifying membership; the
 * value is re-verified on every read anyway. Callable from server actions and
 * route handlers only (Next.js forbids setting cookies during render).
 */
export async function setActiveWorkspaceCookie(workspaceId: string): Promise<void> {
  ;(await cookies()).set(ACTIVE_WORKSPACE_COOKIE, workspaceId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  })
}

export async function requireWorkspace(): Promise<{
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>
  workspace: Workspace
  role: WorkspaceRole
}> {
  const session = await requireSession()
  const membership = await resolveWorkspaceForUser(session.user.id)
  if (!membership) redirect('/login')
  return { session, workspace: membership.workspace, role: membership.role }
}
