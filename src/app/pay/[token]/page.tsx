// public: a customer's payment link; it finds the order by the token itself and shows no customer detail
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PAY_NOTES, payPath, type PayNote } from '@/payments/payment'
import PayPage from '@/payments/PayPage'
import { getPayView } from '@/payments/queries'

// Outside the office: the root layout only, no bar, no session. A token that finds nothing (never existed,
// replaced, malformed), a cancelled order and payments off all answer 404 with the same calm words (the
// not-found beside this file), so a link checker learns nothing. The middleware counts each view (60 a minute
// per address); next.config.ts sends no referrer and no index for /pay; the page is dynamic, so it is never stored.

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Squarage',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function PayLinkPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ note?: string | string[] }> }) {
  const [{ token }, { note }] = await Promise.all([params, searchParams])
  const view = await getPayView(token)
  if (view.state === 'closed') notFound()
  const said = PAY_NOTES.find((one) => one === note) ?? null
  return <PayPage view={view} note={said as PayNote | null} action={`${payPath(token)}/checkout`} />
}
