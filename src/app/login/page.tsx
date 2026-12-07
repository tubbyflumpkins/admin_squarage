import type { Metadata } from 'next'
import Card from '@/kit/Card'
import Logo from '@/kit/Logo'
import PageHeader from '@/kit/PageHeader'
import { safeCallbackUrl } from '@/auth/paths'
import LoginForm from './LoginForm'

export const metadata: Metadata = { title: 'Sign in · Squarage Admin' }

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string | string[] }> }) {
  const { callbackUrl } = await searchParams
  const target = safeCallbackUrl(typeof callbackUrl === 'string' ? callbackUrl : null)
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="flex w-full max-w-sm flex-col gap-10">
        <div className="flex justify-center">
          <Logo instanceId="login" still />
        </div>
        <Card>
          <PageHeader title="Sign in" />
          <LoginForm callbackUrl={target} />
        </Card>
      </div>
    </main>
  )
}
