import type { Metadata } from 'next'
import Image from 'next/image'
import Card from '@/kit/Card'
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
        <Image src="/images/logo_main.png" alt="Squarage" width={4761} height={1193} priority className="mx-auto h-auto w-48" />
        <Card>
          <PageHeader title="Sign in" />
          <LoginForm callbackUrl={target} />
        </Card>
      </div>
    </main>
  )
}
