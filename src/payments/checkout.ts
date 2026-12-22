import 'server-only'
import type { SQL } from 'drizzle-orm'
import { db } from '@/db'
import { getStripeSettings } from '@/settings/queries'
import type { Refusal } from './limits'
import { readPayOrder, type PayRead } from './queries'
import { fingerprinted, type Fingerprintable } from './fingerprint'
import { refusalOf } from './refusal'
import { linkProblem } from './rules'
import { sessionRequest } from './session'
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

/** A session just made: its id and the client secret the page mounts it with (an office order's on the website's page says more: MadeSession). */
export type Made = { id: string; clientSecret: string }

/** The three calls the checkout makes of Stripe, for a request of the kind `R`: the pay page's Payments, or an office order's on the website's page (OrderPayments). */
export type SessionPayments<R, M extends Made = Made> = {
  createSession(request: R): Promise<M>
  readSession(id: string): Promise<StoredSession>
  expireSession(id: string): Promise<'expired' | 'complete' | 'gone'>
}

/** What a request must say for a stored session to be handed back for it (reusable). */
export type ReusableRequest = Fingerprintable & { return_url: string; automatic_tax?: { enabled: true } }

/** sessionFor's answer: as CheckoutAnswer, with when the session expires (seconds since 1970). */
export type SessionAnswer = { clientSecret: string; reused: boolean; expiresAt: number } | { problem: CheckoutProblem } | { refused: Refusal }

/** What sessionFor needs: the checkout's own dependencies, with the request it makes handed in. */
export type SessionDeps<R, M extends Made = Made> = Pick<CheckoutDeps, 'read' | 'settings' | 'store' | 'mayMakeSession' | 'now'> & {
  payments: SessionPayments<R, M> | null
  /**
   * Whether a session just made may be kept and handed out, judged from what Stripe said it made. False: the
   * session is closed, nothing is kept on the order and the answer is `retry`. Left out: every session is kept.
   */
  keep?: (made: M, read: PayRead, settings: { tax: boolean; pickupLocation: string | null }) => boolean
  /** The API version requests are made at, for the fingerprint: STRIPE_API_VERSION when left out. */
  apiVersion?: string
  /** The session request for the order as it was read, not yet fingerprinted. Throws when none can be built (nothing is sent). */
  build: (read: PayRead, settings: { tax: boolean; pickupLocation: string | null }) => R
}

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

const CLOSED = { problem: 'closed' } as const
const CONFIRMING = { problem: 'confirming' } as const
const RETRY = { problem: 'retry' } as const

const named = (sessionId: string) => `…${sessionId.slice(-6)}`
const why = (error: unknown) => (error instanceof Error ? error.name : 'unknown error')

/** Expires a session this checkout made and will not keep. Best effort: a failure is logged, never thrown. */
async function letGo(stripe: Pick<Payments, 'expireSession'>, sessionId: string, number: number) {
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
function reusable(found: StoredSession, request: ReusableRequest, now: Date): found is StoredSession & { clientSecret: string; expiresAt: number } {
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
  const answer = await sessionFor(token, {
    ...deps,
    build: ({ order }, settings) => {
      if (!deps.baseUrl) throw new Error('No base address: NEXTAUTH_URL is unset.')
      return sessionRequest(order, settings, { baseUrl: deps.baseUrl, token, now: deps.now })
    },
  })
  return 'clientSecret' in answer ? { clientSecret: answer.clientSecret, reused: answer.reused } : answer
}

/**
 * The order's one open session, for whichever page asks: the pay page (checkout, above) and the website's page
 * for an office order (src/store/payOrder.ts) differ only in the request they build (`deps.build`) and the Stripe
 * calls that go with it. Everything that keeps an order to one session is here, once: the read by the token, the
 * rule of who may pay (linkProblem), the stored session read at Stripe, reuse only of a session made from this
 * very request, the old one closed before a new one is made, and the new one kept only if the order is as it was
 * read. A session of the other page's kind is never handed back (its fingerprint and its return address differ,
 * and it has no client secret this page could mount): it is closed and replaced, so an order never has two.
 */
export async function sessionFor<R extends ReusableRequest, M extends Made = Made>(token: string, deps: SessionDeps<R, M>): Promise<SessionAnswer> {
  const stripe = deps.payments
  if (!stripe) return CLOSED
  const [read, settings] = await Promise.all([deps.read(token), deps.settings()])
  if (!read) return CLOSED
  const { order, marker, sessionId } = read
  if (linkProblem(order, settings) !== null) return CLOSED

  let request: R
  try {
    request = fingerprinted(deps.build(read, settings), deps.apiVersion ?? STRIPE_API_VERSION)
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
        return still.length === 1 ? { clientSecret: found.clientSecret, reused: true, expiresAt: found.expiresAt } : RETRY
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

  let made: M
  try {
    made = await stripe.createSession(request)
  } catch (error) {
    // What kind of refusal (Stripe's error type, code, param, HTTP status), never Stripe's message or the request
    console.error(`Pay: order #${order.number}: no Stripe session was made: ${refusalOf(error)}`)
    return RETRY
  }

  // What Stripe made is not what the order charges: no one is handed it, and it is not left open
  if (deps.keep && !deps.keep(made, read, settings)) {
    console.error(`Pay: order #${order.number}: Stripe made session ${named(made.id)} with what is not the order's amounts, so it is closed`)
    await letGo(stripe, made.id, order.number)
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
  return { clientSecret: made.clientSecret, reused: false, expiresAt: request.expires_at }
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
