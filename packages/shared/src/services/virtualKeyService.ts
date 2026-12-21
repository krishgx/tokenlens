import * as virtualKeyRepo from '../db/repositories/virtualKeyRepo.ts'

// Dashboard-facing key mutations. The gateway caches each key's context in
// DragonflyDB (vk:{id}, TTL 300s), so every change that affects whether or how
// a key may be used must drop that entry, or the change would lag by minutes.

type SafeVirtualKey = NonNullable<Awaited<ReturnType<typeof virtualKeyRepo.updateBudget>>>

/** Deactivates the key. Returns false if no active key with that id exists in the workspace. */
export async function deleteVirtualKey(id: string, workspaceId: string): Promise<boolean> {
  const deleted = await virtualKeyRepo.softDelete(id, workspaceId)
  if (deleted) await virtualKeyRepo.invalidateCachedContext(id)
  return deleted
}

/** Sets or clears the key's budget cap. Returns null if the key is not in the workspace. */
export async function updateVirtualKeyBudget(
  id: string,
  workspaceId: string,
  budgetCap: number | null,
): Promise<SafeVirtualKey | null> {
  const updated = await virtualKeyRepo.updateBudget(id, workspaceId, budgetCap)
  if (updated) await virtualKeyRepo.invalidateCachedContext(id)
  return updated
}
