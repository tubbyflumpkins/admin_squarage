import { Suspense } from 'react'
import { getSessionUser, redirectToLogin } from '@/auth/access'
import { ToastProvider } from '@/kit/Toast'
import Navigation from '@/shell/Navigation'

/** Every page of the office: the bar on top, the page beneath. Signed out, off to /login. */
export default async function OfficeLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  // The middleware sends a request with no token to /login itself. A token the session read refuses (its user
  // gone, or cut off by a password change) gets here: off to /login, carrying the path, as requireSection does
  if (!user) return redirectToLogin()
  return (
    <ToastProvider>
      <Navigation user={user} />
      {/* The Suspense is for React's replay bug before 19.3 (Next 15.5 bundles 19.2): when <main>'s own child is not
          ready while the page hydrates, React retries <main>, cannot find it again, and redraws the whole page (#418).
          With the Suspense as its child, <main> never waits. Remove it on Next 16.2 or later. */}
      <main className="mx-auto max-w-[1400px] px-6 py-8">
        <Suspense>{children}</Suspense>
      </main>
    </ToastProvider>
  )
}
