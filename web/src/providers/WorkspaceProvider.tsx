'use client'

import { createContext, useContext } from 'react'
import type { Workspace, WorkspaceRole } from '@tokenlens/shared'

export type DashboardUser = {
  name: string | null
  email: string
  firstName: string
  initials: string
}

type WorkspaceContextValue = {
  workspace: Workspace
  /** The user's role in the active workspace. For UI hints only; the server enforces permissions. */
  role: WorkspaceRole
  user: DashboardUser
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function WorkspaceProvider({
  workspace,
  role,
  user,
  children,
}: {
  workspace: Workspace
  role: WorkspaceRole
  user: DashboardUser
  children: React.ReactNode
}) {
  return (
    <WorkspaceContext.Provider value={{ workspace, role, user }}>
      {children}
    </WorkspaceContext.Provider>
  )
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}
