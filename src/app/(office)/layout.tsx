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
      <main className="mx-auto max-w-[1400px] px-6 py-8">{children}</main>
    </ToastProvider>
  )
}
