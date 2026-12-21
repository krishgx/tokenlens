import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import {
  protectedWorkspaceProcedure,
  protectedAdminProcedure,
  protectedMemberProcedure,
  router,
} from '../trpc.ts'
import { findById, updateName, updateBudgetCap, invalidateBudgetCapCache } from '@tokenlens/shared/workspaceRepo'
import * as workspaceMemberRepo from '@tokenlens/shared/workspaceMemberRepo'
import { isMemberOf, listUserWorkspaces } from '@tokenlens/shared/services/workspaceAccessService'
import { ValidationError } from '@tokenlens/shared'
import { setActiveWorkspaceCookie } from '../../../lib/session.ts'

// Business-rule rejections from the repo layer (ValidationError) become 400s;
// anything else stays an opaque 500 via the errorFormatter.
function rethrowAsTRPC(err: unknown): never {
  if (err instanceof ValidationError) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: err.message })
  }
  throw err
}

export const workspaceRouter = router({
  /** Every workspace the signed-in user belongs to, oldest membership first. */
  listMine: protectedWorkspaceProcedure.query(async ({ ctx }) => {
    const memberships = await listUserWorkspaces(ctx.session.user.id)
    return memberships.map(({ workspace, role }) => ({
      id: workspace.id,
      name: workspace.name,
      role,
      active: workspace.id === ctx.workspaceId,
    }))
  }),

  /** Makes another of the user's workspaces active for later requests. */
  switch: protectedWorkspaceProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await isMemberOf(ctx.session.user.id, input.workspaceId))) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not a member of that workspace' })
      }
      await setActiveWorkspaceCookie(input.workspaceId)
      return { workspaceId: input.workspaceId }
    }),

  getSettings: protectedWorkspaceProcedure.query(async ({ ctx }) => {
    const workspace = await findById(ctx.workspaceId)
    if (!workspace) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace not found' })
    const members = await workspaceMemberRepo.listMembers(ctx.workspaceId)
    return {
      id: workspace.id,
      name: workspace.name,
      plan: workspace.plan ?? 'free',
      budgetCap: workspace.budget_cap ? parseFloat(workspace.budget_cap) : null,
      createdAt: workspace.created_at,
      memberCount: members.length,
    }
  }),

  updateName: protectedAdminProcedure
    .input(z.object({ name: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      await updateName(ctx.workspaceId, input.name)
    }),

  updateBudgetCap: protectedAdminProcedure
    .input(z.object({ budgetCap: z.number().positive().max(1_000_000).nullable() }))
    .mutation(async ({ ctx, input }) => {
      await updateBudgetCap(ctx.workspaceId, input.budgetCap)
      await invalidateBudgetCapCache(ctx.workspaceId)
    }),

  listMembers: protectedMemberProcedure.query(({ ctx }) =>
    workspaceMemberRepo.listMembers(ctx.workspaceId)
  ),

  updateMemberRole: protectedAdminProcedure
    .input(
      z.object({
        userId: z.string().uuid(),
        newRole: z.enum(['member', 'viewer']),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await workspaceMemberRepo
        .updateRole(ctx.workspaceId, input.userId, input.newRole, ctx.session.user.id)
        .catch(rethrowAsTRPC)
    }),

  removeMember: protectedAdminProcedure
    .input(z.object({ userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await workspaceMemberRepo
        .removeMember(ctx.workspaceId, input.userId, ctx.session.user.id)
        .catch(rethrowAsTRPC)
    }),
})
