import { env } from '../env.ts'
import type { WorkspaceRole } from '@tokenlens/shared'

// inviterName and workspaceName are user-controlled, so escape them so a crafted
// profile or workspace name can't inject markup into email sent from our domain.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildInviteEmailHtml(opts: {
  inviterName: string
  workspaceName: string
  role: WorkspaceRole
  inviteUrl: string
}): string {
  return `<!DOCTYPE html>
<html>
<body style="font-family: sans-serif; max-width: 480px; margin: 40px auto; color: #111;">
  <h2 style="font-size: 20px; margin-bottom: 8px;">You've been invited</h2>
  <p style="color: #555; margin-bottom: 24px;">
    <strong>${escapeHtml(opts.inviterName)}</strong> invited you to join
    <strong>${escapeHtml(opts.workspaceName)}</strong> on TokenLens as <strong>${opts.role}</strong>.
  </p>
  <a href="${opts.inviteUrl}"
     style="display: inline-block; background: #4f46e5; color: #fff; padding: 12px 24px;
            border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px;">
    Accept Invitation
  </a>
  <p style="margin-top: 24px; color: #888; font-size: 13px;">
    This invitation expires in 48 hours.
  </p>
  <p style="color: #aaa; font-size: 12px;">
    If you didn't expect this, you can safely ignore this email.
  </p>
</body>
</html>`
}

/** The public link an invitee opens to accept. Also shown to admins so they can share it by hand. */
export function buildInviteUrl(token: string): string {
  return `${env.BETTER_AUTH_URL.replace(/\/+$/, '')}/invite/${encodeURIComponent(token)}`
}

/** Email delivery is optional: without a Resend key, invites are shared by link only. */
export function isInviteEmailConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY?.trim())
}

export async function sendInviteEmail(opts: {
  toEmail: string
  inviterName: string
  workspaceName: string
  role: WorkspaceRole
  inviteUrl: string
}): Promise<void> {
  const apiKey = env.RESEND_API_KEY?.trim()
  if (!apiKey) throw new Error('Invite email is not configured: RESEND_API_KEY is not set')

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'invites@tokenlens.dev',
      to: [opts.toEmail],
      subject: `${opts.inviterName} invited you to ${opts.workspaceName} on TokenLens`,
      html: buildInviteEmailHtml(opts),
    }),
  })

  if (!res.ok) {
    throw new Error(`Failed to send invite email: Resend returned ${res.status}`)
  }
}
