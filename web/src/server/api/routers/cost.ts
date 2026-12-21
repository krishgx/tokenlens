import { z } from 'zod'
import { protectedWorkspaceProcedure, router } from '../trpc.ts'
import * as clickhouseQueries from '@tokenlens/shared/clickhouse/queries'
import { requestLogFilters as logFilters } from '../../../lib/requestLogFilters.ts'

const daysInput = z.object({ days: z.number().int().min(1).max(90).default(7) })

export const costRouter = router({
  getDailySpend: protectedWorkspaceProcedure
    .input(daysInput)
    .query(({ ctx, input }) => clickhouseQueries.getDailySpend(ctx.workspaceId, input.days)),

  getDailySpendByModel: protectedWorkspaceProcedure
    .input(daysInput)
    .query(({ ctx, input }) => clickhouseQueries.getDailySpendByModel(ctx.workspaceId, input.days)),

  getTopModels: protectedWorkspaceProcedure
    .input(daysInput)
    .query(({ ctx, input }) => clickhouseQueries.getTopModels(ctx.workspaceId, input.days)),

  getModelComparison: protectedWorkspaceProcedure
    .input(daysInput)
    .query(({ ctx, input }) => clickhouseQueries.getModelComparison(ctx.workspaceId, input.days)),

  getSpendByTag: protectedWorkspaceProcedure
    .input(daysInput.extend({ dimension: z.enum(['feature', 'env']) }))
    .query(({ ctx, input }) =>
      clickhouseQueries.getSpendByTag(ctx.workspaceId, input.days, input.dimension),
    ),

  getSummaryStats: protectedWorkspaceProcedure
    .input(daysInput)
    .query(({ ctx, input }) => clickhouseQueries.getSummaryStats(ctx.workspaceId, input.days)),

  getRequestLogs: protectedWorkspaceProcedure
    .input(
      logFilters.extend({
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [rows, total] = await Promise.all([
        clickhouseQueries.getRequestLogs(ctx.workspaceId, input),
        clickhouseQueries.getRequestLogCount(ctx.workspaceId, input),
      ])
      return { rows, total }
    }),

  getRequestStats: protectedWorkspaceProcedure
    .input(logFilters)
    .query(async ({ ctx, input }) => {
      const [stats, volume] = await Promise.all([
        clickhouseQueries.getRequestStats(ctx.workspaceId, input),
        clickhouseQueries.getRequestVolume(ctx.workspaceId, input),
      ])
      return { ...stats, volume }
    }),

  getPerCustomerCost: protectedWorkspaceProcedure
    .input(z.object({ days: z.number().int().min(1).max(90).default(30) }))
    .query(({ ctx, input }) => clickhouseQueries.getPerCustomerCost(ctx.workspaceId, input.days)),
})
