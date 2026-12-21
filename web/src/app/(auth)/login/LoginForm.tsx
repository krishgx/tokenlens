'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { IconAlertCircle } from '@tabler/icons-react'
import { signIn } from '../../../lib/auth-client.ts'
import { GoogleButton } from '../GoogleButton.tsx'
import { authHref, type AuthParams } from '../authParams.ts'

export function LoginForm({ callbackPath, email: initialEmail }: AuthParams) {
  const router = useRouter()
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error: err } = await signIn.email({ email, password })
    setLoading(false)
    if (err) {
      setError(err.message ?? 'Sign in failed')
      return
    }
    router.push(callbackPath)
  }

  return (
    <>
      <h1 className="auth-title">Sign in to your workspace</h1>
      <p className="auth-sub">Your caps, keys and spend, right where you left them.</p>

      <GoogleButton callbackURL={callbackPath} />
      <div className="auth-or">or with email</div>

      {error && (
        <p className="auth-error" role="alert">
          <IconAlertCircle size={16} stroke={2} aria-hidden />
          <span>{error}</span>
        </p>
      )}

      <form className="auth-form" onSubmit={handleSubmit}>
        <div className="auth-field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <button type="submit" className="auth-btn auth-btn-primary" disabled={loading}>
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>

      <p className="auth-alt">
        No account yet? <Link href={authHref('/register', { callbackPath, email })}>Create one</Link>
      </p>
    </>
  )
}
