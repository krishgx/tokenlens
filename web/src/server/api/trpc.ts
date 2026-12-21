import { initTRPC, TRPCError } from '@trpc/server'
import { getSession, resolveWorkspaceForUser } from '../../lib/session.ts'
import type { Session } from '../../lib/auth.ts'
import type { WorkspaceRole } from '@tokenlens/shared'
import { hasMinimumRole } from '@tokenlens/shared'

type Context = {
  session: Session | null
  workspaceId: string | null
  userRole: WorkspaceRole | null
}

// workspaceId and userRole always describe the ACTIVE workspace, resolved by
// the same function the dashboard pages use, so every role check below applies
// to the workspace the request actually acts in.
export async function createContext(): Promise<Context> {
  const session = await getSession()
  if (!session) return { session: null, workspaceId: null, userRole: null }
  const membership = await resolveWorkspaceForUser(session.user.id)
  return {
    session,
    workspaceId: membership?.workspace.id ?? null,
    userRole: membership?.role ?? null,
  }
}

// Mask internals: unknown errors surface as INTERNAL_SERVER_ERROR with the
// original message attached by tRPC — strip it (and the stack) so repository
// or driver errors never reach the client.
const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    const data = { ...shape.data, stack: undefined }
    if (error.code === 'INTERNAL_SERVER_ERROR') {
      return { ...shape, message: 'Internal server error', data }
    }
    return { ...shape, data }
  },
})

export const router = t.router
export const publicProcedure = t.procedure
export const createCallerFactory = t.createCallerFactory

export const protectedWorkspaceProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.session) {
    throw new TRPCError({ code: 'UNAUTHORIZED' })
  }
  if (!ctx.workspaceId) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'No workspace found for this user' })
  }
  return next({
    ctx: {
      ...ctx,
      session: ctx.session,
      workspaceId: ctx.workspaceId,
    },
  })
})

export const protectedMemberProcedure = protectedWorkspaceProcedure.use(({ ctx, next }) => {
  if (!ctx.userRole || !hasMinimumRole(ctx.userRole, 'member')) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Member role required' })
  }
  return next({ ctx })
})

export const protectedAdminProcedure = protectedWorkspaceProcedure.use(({ ctx, next }) => {
  if (ctx.userRole !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin role required' })
  }
  return next({ ctx })
})
