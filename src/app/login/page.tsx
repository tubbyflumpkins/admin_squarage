import type { Metadata } from 'next'
import Card from '@/kit/Card'
import Logo from '@/kit/Logo'
import Notice from '@/kit/Notice'
import PageHeader from '@/kit/PageHeader'
import { redirect, unstable_rethrow } from 'next/navigation'
import { getSessionUser } from '@/auth/access'
import { safeCallbackUrl } from '@/auth/paths'
import LoginForm from './LoginForm'

export const metadata: Metadata = { title: 'Sign in · Squarage Admin' }

/** The query flag the change-password form signs out to (`?password=changed`); it picks this fixed line, nothing else. */
const PASSWORD_CHANGED = 'Password changed. Sign in with the new one.'

async function signedIn(): Promise<boolean> {
  try {
    return (await getSessionUser()) !== null
  } catch (error) {
    // Next's own control flow (a bailout to dynamic rendering, say) is thrown on, never taken for signed out
    unstable_rethrow(error)
    // The row could not be read: show the form, as for anyone signed out
    return false
  }
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ callbackUrl?: string | string[]; password?: string | string[] }> }) {
  const { callbackUrl, password } = await searchParams
  const target = safeCallbackUrl(typeof callbackUrl === 'string' ? callbackUrl : null)
  // Signed in for real (the row read, not just the token): on to the page asked for. A token whose user is
  // gone, or no database, shows the form; the middleware lets /login through, so this never loops
  if (await signedIn()) redirect(target)
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="flex w-full max-w-sm flex-col gap-10">
        <div className="flex justify-center">
          <Logo instanceId="login" still />
        </div>
        <Card>
          <PageHeader title="Sign in" />
          {password === 'changed' && <Notice tone="ok">{PASSWORD_CHANGED}</Notice>}
          <LoginForm callbackUrl={target} />
        </Card>
      </div>
    </main>
  )
}
