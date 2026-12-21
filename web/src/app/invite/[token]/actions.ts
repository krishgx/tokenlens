'use server'

import { redirect } from 'next/navigation'
import { acceptInvite } from '@tokenlens/shared/services/workspaceAccessService'
import { getSession, setActiveWorkspaceCookie } from '../../../lib/session.ts'

export type AcceptInviteState = { error: string } | null

/**
 * Joins the invited workspace, makes it the active one and opens the
 * dashboard. Server actions are public POST endpoints, so the session, the
 * invite and the email match are all re-checked here, never trusted from the
 * page that rendered the button.
 */
export async function acceptInviteAction(
  _prev: AcceptInviteState,
  formData: FormData,
): Promise<AcceptInviteState> {
  const token = formData.get('token')
  if (typeof token !== 'string') return { error: 'This invite is invalid or has expired.' }

  const session = await getSession()
  if (!session) redirect(`/login?callbackUrl=${encodeURIComponent(`/invite/${token}`)}`)

  let result: Awaited<ReturnType<typeof acceptInvite>>
  try {
    result = await acceptInvite(token, { id: session.user.id, email: session.user.email })
  } catch {
    return { error: 'Something went wrong joining the workspace. Please try again.' }
  }

  if (!result.ok) {
    return {
      error:
        result.reason === 'wrong_email'
          ? 'This invite was sent to a different email address.'
          : 'This invite is invalid or has expired.',
    }
  }

  await setActiveWorkspaceCookie(result.workspaceId)
  redirect('/dashboard')
}
