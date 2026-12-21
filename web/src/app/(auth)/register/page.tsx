import { readAuthParams, type AuthSearchParams } from '../authParams.ts'
import { RegisterForm } from './RegisterForm.tsx'

export default async function RegisterPage({ searchParams }: { searchParams: Promise<AuthSearchParams> }) {
  return <RegisterForm {...readAuthParams(await searchParams)} />
}
