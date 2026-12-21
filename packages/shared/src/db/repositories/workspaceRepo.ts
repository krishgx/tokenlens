import { eq, asc, type InferInsertModel } from 'drizzle-orm'
import { db } from '../client.ts'
import { dragonflyClient } from '../../dragonfly/client.ts'
import { workspaces, workspace_members, users } from '../schema.ts'
import type { Workspace, NewWorkspace } from '../schema.ts'
import type { WorkspaceRole } from '../../types.ts'
import type { WorkspaceMembership } from '../../services/workspaceSelection.ts'

/** "Olivia's workspace" from the sign-up name, or "olivia.o's workspace" from the email when no name was given. */
export function defaultWorkspaceName(userEmail: string, userName?: string | null): string {
  const firstName = userName?.trim().split(/\s+/)[0]?.slice(0, 60)
  return `${firstName || userEmail.split('@')[0]}'s workspace`
}

export async function createWithAdmin(
  userId: string,
  userEmail: string,
  userName?: string | null,
): Promise<Workspace> {
  const name = userName?.trim().replace(/\s+/g, ' ') || null
  const workspaceName = defaultWorkspaceName(userEmail, name)
  return db.transaction(async (tx) => {
    const [workspace] = await tx.insert(workspaces).values({ name: workspaceName } satisfies NewWorkspace).returning()
    if (!workspace) throw new Error('Workspace insert returned no rows')
    // Insert shared user row. It may already exist on retry; existing rows are left untouched.
    await tx
      .insert(users)
      .values({ id: userId, email: userEmail, name })
      .onConflictDoNothing()
    await tx.insert(workspace_members).values({
      workspace_id: workspace.id,
      user_id: userId,
      role: 'admin',
    })
    return workspace
  })
}

export async function findByUserId(userId: string): Promise<Workspace | null> {
  const rows = await db
    .select({ workspace: workspaces })
    .from(workspace_members)
    .innerJoin(workspaces, eq(workspace_members.workspace_id, workspaces.id))
    .where(eq(workspace_members.user_id, userId))
    // Users can belong to several workspaces (own + invited) — without an
    // explicit order the session would bind to an arbitrary one.
    .orderBy(asc(workspace_members.created_at))
    .limit(1)
  return rows[0]?.workspace ?? null
}

/**
 * Every workspace the user belongs to, with their role in each, oldest
 * membership first (ties broken by workspace id so the order is stable).
 */
export async function listMembershipsForUser(userId: string): Promise<WorkspaceMembership[]> {
  const rows = await db
    .select({ workspace: workspaces, role: workspace_members.role })
    .from(workspace_members)
    .innerJoin(workspaces, eq(workspace_members.workspace_id, workspaces.id))
    .where(eq(workspace_members.user_id, userId))
    .orderBy(asc(workspace_members.created_at), asc(workspace_members.workspace_id))
  return rows.map((r) => ({ workspace: r.workspace, role: r.role as WorkspaceRole }))
}

export async function findById(id: string): Promise<Workspace | null> {
  const rows = await db.select().from(workspaces).where(eq(workspaces.id, id))
  return rows[0] ?? null
}

export async function updateName(id: string, name: string): Promise<void> {
  await db.update(workspaces).set({ name }).where(eq(workspaces.id, id))
}

export async function updateBudgetCap(id: string, budgetCap: number | null): Promise<void> {
  await db
    .update(workspaces)
    .set({ budget_cap: budgetCap !== null ? String(budgetCap) : null })
    .where(eq(workspaces.id, id))
}

export async function getBudgetCap(workspaceId: string): Promise<number | null> {
  const cached = await dragonflyClient.get(`wscap:${workspaceId}`)
  if (cached !== null) return cached === 'null' ? null : parseFloat(cached)

  const rows = await db.select({ budget_cap: workspaces.budget_cap }).from(workspaces).where(eq(workspaces.id, workspaceId))
  const cap = rows[0]?.budget_cap ? parseFloat(rows[0].budget_cap) : null

  await dragonflyClient.setex(`wscap:${workspaceId}`, 300, cap === null ? 'null' : String(cap))
  return cap
}

export async function invalidateBudgetCapCache(workspaceId: string): Promise<void> {
  await dragonflyClient.del(`wscap:${workspaceId}`)
}

export async function update(
  id: string,
  fields: Partial<Omit<InferInsertModel<typeof workspaces>, 'id' | 'created_at'>>,
): Promise<void> {
  await db.update(workspaces).set(fields).where(eq(workspaces.id, id))
}

export async function findByStripeSubId(subId: string): Promise<Workspace | null> {
  const rows = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.stripe_subscription_id, subId))
    .limit(1)
  return rows[0] ?? null
}

export async function listAllWorkspaceIds(): Promise<string[]> {
  const rows = await db.select({ id: workspaces.id }).from(workspaces)
  return rows.map((r) => r.id)
}
