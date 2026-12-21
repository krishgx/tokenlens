import { readAuthParams, type AuthSearchParams } from '../authParams.ts'
import { LoginForm } from './LoginForm.tsx'

export default async function LoginPage({ searchParams }: { searchParams: Promise<AuthSearchParams> }) {
  return <LoginForm {...readAuthParams(await searchParams)} />
}
