import 'server-only'
import type { SQL } from 'drizzle-orm'
import { db } from '@/db'
import { getStripeSettings } from '@/settings/queries'
import type { Refusal } from './limits'
import { readPayOrder, type PayRead } from './queries'
import { fingerprinted } from './fingerprint'
import { refusalOf } from './refusal'
import { linkProblem } from './rules'
import { sessionRequest, type SessionRequest } from './session'
import { sessionStill, storeSession } from './statements'
import { payBaseUrl } from './site'
import { payments, publishableKeyProblem, STRIPE_API_VERSION, taxPickupLocation, type Payments, type StoredSession } from './stripe'

// What the customer's page asks for when it loads (POST /pay/[token]/checkout): the client secret of the order's
// one open embedded Checkout Session, which the page mounts Stripe's form with. The Neon HTTP driver holds no lock
// across a call to Stripe, so it is compare-and-set: read the order by its token, with its marker (updated_at)
// and its stored session. A stored session still open, made for the order as it is now, is handed back again
// (reuse: no new session, nothing written, not counted against the link's hourly limit). Otherwise: close the
// stored session, make a new one at Stripe, and keep it only if the order is still as it was read (storeSession,
// one statement); if anything moved in between, the new session is expired and the page says to reload. Stripe's
// own `checkout.session.expired` for the session closed here may land on the webhook before the new one is kept,
// or after: storeSession keeps it either way, and the event never clears the new one (expiredBatch). Never
// log the token or a client secret; an order is named by its number, a session by its id's last 6 characters.

/** Why there is no form to show, for the page's words: nothing to pay here now, a payment being confirmed, or try again. */
export type CheckoutProblem = 'closed' | 'confirming' | 'retry'

/**
 * What the page is answered: the client secret to mount the form with (`reused` when it is the order's open
 * session handed back again), a problem, or the link's hourly limit of new sessions met.
 */
export type CheckoutAnswer = { clientSecret: string; reused: boolean } | { problem: CheckoutProblem } | { refused: Refusal }

export type CheckoutDeps = {
  payments: Payments | null
  read: (token: string) => Promise<PayRead | null>
  /** The tax switch, and the studio's tax location for a pickup (taxPickupLocation). */
  settings: () => Promise<{ tax: boolean; pickupLocation: string | null }>
  /** Sends one statement; its rows. */
  store: (statement: SQL) => Promise<unknown[]>
  /** The base Stripe sends the customer back to (payBaseUrl: PAY_LINK_BASE, else NEXTAUTH_URL). */
  baseUrl: string | undefined
  /** Null if a new session may be made for this link (it is counted: payLimits().newSession), or the refusal. */
  mayMakeSession: () => Refusal | null
  now: Date
}

/** A stored session is handed back again only with at least this long left before Stripe expires it: 30 minutes. */
export const REUSE_MIN_SECONDS = 30 * 60

const CLOSED: CheckoutAnswer = { problem: 'closed' }
const CONFIRMING: CheckoutAnswer = { problem: 'confirming' }
const RETRY: CheckoutAnswer = { problem: 'retry' }

const named = (sessionId: string) => `…${sessionId.slice(-6)}`
const why = (error: unknown) => (error instanceof Error ? error.name : 'unknown error')

/** Expires a session this checkout made and will not keep. Best effort: a failure is logged, never thrown. */
async function letGo(stripe: Payments, sessionId: string, number: number) {
  try {
    await stripe.expireSession(sessionId)
  } catch (error) {
    console.error(`Pay: order #${number}: session ${named(sessionId)} was not kept and could not be expired: ${why(error)}`)
  }
}

/**
 * Whether a stored session may be handed back for `request` (fingerprinted): open, embedded (it has a client
 * secret), built from this very request at the API version requests are made at now (its fingerprint equals the
 * one computed now: a deploy that changed sessionRequest, a changed pickup location, a bump of STRIPE_API_VERSION,
 * or any change to what is sent makes it unfit; a session with no fingerprint, made before them, is unfit too),
 * returning the customer to the same address, with Stripe Tax as the switch is now, and not about to expire. An
 * unfit one is closed and replaced, as an order change would be.
 */
function reusable(found: StoredSession, request: SessionRequest, now: Date): found is StoredSession & { clientSecret: string } {
  return (
    found.status === 'open' &&
    found.clientSecret !== null &&
    found.fingerprint !== null &&
    found.fingerprint === request.metadata.request_fingerprint &&
    found.returnUrl === request.return_url &&
    found.automaticTax === (request.automatic_tax?.enabled === true) &&
    found.expiresAt !== null &&
    found.expiresAt - now.getTime() / 1000 >= REUSE_MIN_SECONDS
  )
}

/**
 * The checkout for the order whose link is `token`. Payments off, no order, or an order linkProblem refuses
 * (paid, cancelled, clearing, nothing to pay): `closed`. The stored session complete at Stripe (someone is
 * paying): `confirming`. The stored session open and made for the order as it is (reusable, and the order
 * unchanged since it was read: sessionStill): its client secret again. Otherwise a new session, if the link's
 * hourly limit allows (else `refused`). Stripe not answering, a session that cannot be made, or an order that
 * changed after it was read: `retry`, and the order as it was.
 */
export async function checkout(token: string, deps: CheckoutDeps): Promise<CheckoutAnswer> {
  const stripe = deps.payments
  if (!stripe) return CLOSED
  const [read, settings] = await Promise.all([deps.read(token), deps.settings()])
  if (!read) return CLOSED
  const { order, marker, sessionId } = read
  if (linkProblem(order, settings) !== null) return CLOSED

  let request: SessionRequest
  try {
    if (!deps.baseUrl) throw new Error('No base address: NEXTAUTH_URL is unset.')
    request = fingerprinted(sessionRequest(order, settings, { baseUrl: deps.baseUrl, token, now: deps.now }), STRIPE_API_VERSION)
  } catch (error) {
    console.error(`Pay: order #${order.number}: no session request could be built: ${why(error)}`)
    return RETRY
  }

  if (sessionId !== null) {
    let found: StoredSession
    try {
      found = await stripe.readSession(sessionId)
    } catch (error) {
      console.error(`Pay: order #${order.number}: Stripe did not answer for session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
    if (found.status === 'complete') return CONFIRMING
    if (reusable(found, request, deps.now)) {
      try {
        const still = await deps.store(sessionStill(order.id, { token, marker, read: sessionId }))
        return still.length === 1 ? { clientSecret: found.clientSecret, reused: true } : RETRY
      } catch (error) {
        console.error(`Pay: order #${order.number}: the order could not be read again: ${why(error)}`)
        return RETRY
      }
    }
  }

  const refused = deps.mayMakeSession()
  if (refused) return { refused }

  if (sessionId !== null) {
    try {
      if ((await stripe.expireSession(sessionId)) === 'complete') return CONFIRMING
    } catch (error) {
      console.error(`Pay: order #${order.number}: Stripe did not close session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
  }

  let made: { id: string; clientSecret: string }
  try {
    made = await stripe.createSession(request)
  } catch (error) {
    // What kind of refusal (Stripe's error type, code, param, HTTP status), never Stripe's message or the request
    console.error(`Pay: order #${order.number}: no Stripe session was made: ${refusalOf(error)}`)
    return RETRY
  }

  let kept: boolean
  try {
    kept = (await deps.store(storeSession(order.id, { token, marker, read: sessionId }, made.id))).length === 1
  } catch (error) {
    // The answer may be lost after it committed: expiring the session makes either way safe
    console.error(`Pay: order #${order.number}: the session could not be kept: ${why(error)}`)
    kept = false
  }
  if (!kept) {
    await letGo(stripe, made.id, order.number)
    return RETRY
  }
  return { clientSecret: made.clientSecret, reused: false }
}

/**
 * The checkout's dependencies on this server: its Stripe (none while the publishable key is missing or of the
 * other mode: the page could not mount the form), its database, the payment link base, the link's limit, the clock.
 */
export function liveCheckoutDeps(mayMakeSession: () => Refusal | null): CheckoutDeps {
  return {
    payments: publishableKeyProblem() === null ? payments() : null,
    read: readPayOrder,
    settings: async () => ({ ...(await getStripeSettings()), pickupLocation: taxPickupLocation() }),
    store: async (statement) => {
      if (!db) throw new Error('No database: the order cannot be saved.')
      return (await db.execute(statement)).rows
    },
    baseUrl: payBaseUrl(),
    mayMakeSession,
    now: new Date(),
  }
}
