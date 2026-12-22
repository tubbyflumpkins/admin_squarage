// public: a customer's payment link; it finds the order by the token itself and shows no customer detail
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { PAY_NOTES, payPath, type PayNote } from '@/payments/payment'
import PayForm from '@/payments/PayForm'
import PayPage from '@/payments/PayPage'
import { getPayView } from '@/payments/queries'
import { arrivedThrough, payRedirect } from '@/payments/site'
import { embeddedStandIn, publishableKey } from '@/payments/stripe'

// Outside the office: the root layout only, no bar, no session. With the pay link base set this page is only a
// redirect to the website's own page for the link (see below); what follows is the page while it is not set. A token that finds nothing (never existed,
// replaced, malformed), a cancelled order, payments off and a publishable key missing or of the other mode all
// answer 404 with the same calm words (the not-found beside this file), so a link checker learns nothing. An open
// order shows Stripe's payment form under it (PayForm, which asks POST <this path>/checkout for its client
// secret as it mounts; the only page that uses it). The middleware counts every request to it, whatever its method (60 a minute per address);
// next.config.ts sends no referrer and no index for /pay; the page is dynamic, so it is never stored.

export const dynamic = 'force-dynamic'

// The function limit, in seconds. The page reads the order and the publishable key (an environment value) and calls
// no outside service; the form's session is made by ./checkout, with its own limit.
export const maxDuration = 30

export const metadata: Metadata = {
  title: 'Squarage',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function PayLinkPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ note?: string | string[] }> }) {
  const [{ token }, { note }] = await Promise.all([params, searchParams])
  // Once the pay link base is set (PAY_LINK_BASE: the studio's website), a customer pays there and never on this
  // server: any link opened here goes to the same token on the base (a 307; nothing is read first, so a known and an
  // unknown token are sent alike). Unset, the page is exactly as it was (payRedirect, src/payments/site.ts).
  const onTheSite = payRedirect(token, arrivedThrough(await headers()))
  if (onTheSite !== null) redirect(onTheSite)
  const view = await getPayView(token)
  if (view.state === 'closed') notFound()
  const said = PAY_NOTES.find((one) => one === note) ?? null
  const path = payPath(token)
  const form = view.state === 'open' ? <PayForm endpoint={`${path}/checkout`} publishableKey={publishableKey()} standIn={embeddedStandIn()} /> : null
  return <PayPage view={view} note={said as PayNote | null} form={form} pagePath={path} />
}
