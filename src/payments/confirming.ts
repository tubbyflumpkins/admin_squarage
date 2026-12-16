// public: the customer's payment page asks here whether its payment is confirmed yet; it finds the order by the link's token itself, and the middleware counts every request to the pay page, so every way of calling this, against the page's limit
'use server'

import { revalidatePath } from 'next/cache'
import { getPayView } from './queries'

// What the customer's page asks while it says "We are confirming your payment" (ConfirmingRefresh.tsx, the only
// caller). A server action and not Next's router.refresh, because of what a failure does: a refresh that does not
// come back as a good answer (no connection, the page limit's 429, a gateway's 5xx) makes Next leave the page for
// a plain navigation, and the customer who has just paid gets the browser's error in place of "confirming". An
// action that fails only rejects its promise: the page stays exactly as it is, and the next ask tries again.
// The database only: nothing here calls Stripe.

/**
 * True while the order the token finds still waits for its payment's event: unpaid, with a session stored (what
 * the page's confirming words mean). Anything else (paid, a bank payment clearing, refunded, closed, or open with
 * no session, so the form is back) answers false and has Next draw the page again in this same answer
 * (revalidatePath, by the route's pattern, so the token is on no cache tag): the page then no longer asks. A
 * failed read throws (getPayView's fixed words) before anything is drawn again, so the page stays as it is.
 */
export async function stillConfirming(token: string): Promise<boolean> {
  const view = await getPayView(typeof token === 'string' ? token : '')
  const still = view.state === 'open' && view.sessionStored
  if (!still) revalidatePath('/pay/[token]', 'page')
  return still
}
