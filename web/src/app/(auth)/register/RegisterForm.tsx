'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { IconAlertCircle } from '@tabler/icons-react'
import { signUp } from '../../../lib/auth-client.ts'
import { GoogleButton } from '../GoogleButton.tsx'
import { authHref, type AuthParams } from '../authParams.ts'

export function RegisterForm({ callbackPath, email: initialEmail }: AuthParams) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error: err } = await signUp.email({ name: name.trim(), email, password })
    setLoading(false)
    if (err) {
      setError(err.message ?? 'Registration failed')
      return
    }
    router.push(callbackPath)
  }

  return (
    <>
      <h1 className="auth-title">Create your workspace</h1>
      <p className="auth-sub">The Starter plan is free up to 50,000 requests a month. No card needed.</p>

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
          <label htmlFor="name">Name</label>
          <input
            id="name"
            type="text"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="auth-field">
          <label htmlFor="email">Work email</label>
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
            autoComplete="new-password"
            required
            minLength={8}
            aria-describedby="password-hint"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div id="password-hint" className="auth-hint">
            At least 8 characters.
          </div>
        </div>
        <button type="submit" className="auth-btn auth-btn-primary" disabled={loading}>
          {loading ? 'Creating workspace…' : 'Create workspace'}
        </button>
      </form>

      <p className="auth-alt">
        Already have an account? <Link href={authHref('/login', { callbackPath, email })}>Sign in</Link>
      </p>
    </>
  )
}
