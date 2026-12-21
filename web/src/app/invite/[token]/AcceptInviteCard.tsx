'use client'

import { useActionState } from 'react'
import { acceptInviteAction, type AcceptInviteState } from './actions.ts'

const ROLE_LABEL: Record<string, string> = { admin: 'an admin', member: 'a member', viewer: 'a viewer' }

// Matches the inline look of the rest of the invite page (it renders outside
// the dashboard shell, so the .dash-* tokens are not in scope here).
export function AcceptInviteCard({
  token,
  workspaceName,
  role,
  email,
}: {
  token: string
  workspaceName: string
  role: string
  email: string
}) {
  const [state, formAction, pending] = useActionState<AcceptInviteState, FormData>(acceptInviteAction, null)

  return (
    <form action={formAction}>
      <input type="hidden" name="token" value={token} />
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: '50%',
          background: '#EDE9FF',
          color: '#5A4EC7',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 20px',
          fontSize: 22,
          fontWeight: 600,
        }}
        aria-hidden
      >
        {workspaceName.trim().charAt(0).toUpperCase() || 'W'}
      </div>

      <h1
        style={{
          fontSize: 20,
          fontWeight: 600,
          color: '#1C1B22',
          letterSpacing: '-0.01em',
          marginBottom: 8,
          overflowWrap: 'anywhere',
        }}
      >
        Join {workspaceName}
      </h1>

      <p style={{ fontSize: 14, color: '#474553', marginBottom: 8 }}>
        You&apos;ve been invited to join as {ROLE_LABEL[role] ?? role}.
      </p>

      <p style={{ fontSize: 12, color: '#787585', lineHeight: 1.6, marginBottom: 28 }}>
        Signed in as <strong style={{ color: '#474553' }}>{email}</strong>.
      </p>

      {state?.error && (
        <p
          role="alert"
          style={{
            fontSize: 12.5,
            color: '#B42318',
            background: '#FEF2F2',
            borderRadius: 8,
            padding: '8px 12px',
            marginBottom: 16,
            lineHeight: 1.5,
          }}
        >
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        aria-busy={pending}
        style={{
          display: 'block',
          width: '100%',
          padding: '10px 24px',
          borderRadius: 8,
          border: 'none',
          background: '#5A4EC7',
          color: '#fff',
          fontSize: 13,
          fontWeight: 500,
          fontFamily: 'inherit',
          cursor: pending ? 'default' : 'pointer',
          opacity: pending ? 0.7 : 1,
        }}
      >
        {pending ? 'Joining…' : 'Accept invite'}
      </button>
    </form>
  )
}
