import { Suspense } from 'react'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { requireWorkspace } from '../../lib/session.ts'
import { WorkspaceProvider } from '../../providers/WorkspaceProvider.tsx'
import { TRPCProvider } from '../../trpc/provider.tsx'
import { DashboardShell } from '../../components/DashboardShell.tsx'
import { ThemeScript } from '../../components/ThemeScript.tsx'
import { ThemeProvider } from '../../providers/ThemeProvider.tsx'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { workspace, role, session } = await requireWorkspace()
  const name = session.user.name ?? null
  const email = session.user.email
  const firstName = name?.split(' ')[0] || email.split('@')[0] || 'there'
  const initials = name
    ? name
        .split(' ')
        .map((w) => w[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : email.slice(0, 2).toUpperCase()

  return (
    <Suspense fallback={null}>
      <ThemeScript />
      <NuqsAdapter>
        <TRPCProvider>
          <ThemeProvider>
            <WorkspaceProvider workspace={workspace} role={role} user={{ name, email, firstName, initials }}>
              <DashboardShell>{children}</DashboardShell>
            </WorkspaceProvider>
          </ThemeProvider>
        </TRPCProvider>
      </NuqsAdapter>
    </Suspense>
  )
}
