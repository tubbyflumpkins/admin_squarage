import { redirect } from 'next/navigation'
import { getSessionUser } from '@/auth/access'
import { ToastProvider } from '@/kit/Toast'
import Navigation from '@/shell/Navigation'

/** Every page of the office: the bar on top, the page beneath. Signed out, off to /login. */
export default async function OfficeLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  // The middleware has already sent signed-out requests to /login with their callbackUrl; this is the fallback
  if (!user) redirect('/login')
  return (
    <ToastProvider>
      <Navigation user={user} />
      <main className="mx-auto max-w-[1400px] px-6 py-8">{children}</main>
    </ToastProvider>
  )
}
