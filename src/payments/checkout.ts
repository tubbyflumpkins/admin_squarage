import 'server-only'
import type { SQL } from 'drizzle-orm'
import { db } from '@/db'
import { getStripeSettings } from '@/settings/queries'
import type { PayNote } from './payment'
import { readPayOrder, type PayRead } from './queries'
import { refusalOf } from './refusal'
import { linkProblem } from './rules'
import { sessionRequest } from './session'
import { storeSession } from './statements'
import { siteBaseUrl } from './site'
import { payments, taxPickupLocation, type Payments } from './stripe'

// What the customer's Pay button does (POST /pay/[token]/checkout). The Neon HTTP driver holds no lock across
// the call to Stripe, so it is compare-and-set: read the order by its token, with its marker (updated_at) and
// its stored session; close that session; make a new one at Stripe; keep it only if the order is still as it
// was read (storeSession, one statement). If anything moved in between, the new session is expired and the
// customer is sent back to the page to press Pay again. Never log the token or a session's address; an order
// is named by its number, a session by its id's last 6 characters.

/** Where the customer goes: on to Stripe's page at `stripe`, or back to the link's page with a note for it (or none). */
export type CheckoutAnswer = { stripe: string } | { page: PayNote | null }

export type CheckoutDeps = {
  payments: Payments | null
  read: (token: string) => Promise<PayRead | null>
  /** The tax switch, and the studio's tax location for a pickup (taxPickupLocation). */
  settings: () => Promise<{ tax: boolean; pickupLocation: string | null }>
  /** Sends one statement; its rows. */
  store: (statement: SQL) => Promise<unknown[]>
  /** This site's address, for Stripe to send the customer back to (siteBaseUrl: NEXTAUTH_URL). */
  baseUrl: string | undefined
  now: Date
}

/** Stripe's hosted Checkout, and nowhere else: https on checkout.stripe.com. The customer is sent only there. */
export function isCheckoutAddress(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.hostname === 'checkout.stripe.com' && parsed.port === '' && parsed.username === '' && parsed.password === ''
  } catch {
    return false
  }
}

const BACK: CheckoutAnswer = { page: 'back' }
const RETRY: CheckoutAnswer = { page: 'retry' }
/** Nothing to pay here: the page itself says why (paid, clearing, or the calm closed words). */
const PAGE: CheckoutAnswer = { page: null }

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
 * The checkout for the order whose link is `token`. Payments off, no order, or an order linkProblem refuses
 * (paid, cancelled, clearing, nothing to pay): back to the page, which says why. The stored session complete at
 * Stripe (someone is paying): back with `back` ("we are confirming your payment"). Stripe not answering, a
 * session that cannot be made, an address that is not Stripe's Checkout, or an order that changed after it
 * was read: back with `retry`, and the order as it was. Only a session kept on the order sends the customer on.
 */
export async function checkout(token: string, deps: CheckoutDeps): Promise<CheckoutAnswer> {
  const stripe = deps.payments
  if (!stripe) return PAGE
  const [read, settings] = await Promise.all([deps.read(token), deps.settings()])
  if (!read) return PAGE
  const { order, marker, sessionId } = read
  if (linkProblem(order, settings) !== null) return PAGE

  if (sessionId !== null) {
    try {
      if ((await stripe.expireSession(sessionId)) === 'complete') return BACK
    } catch (error) {
      console.error(`Pay: order #${order.number}: Stripe did not close session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
  }

  let made: { id: string; url: string }
  try {
    if (!deps.baseUrl) throw new Error('No NEXTAUTH_URL: there is no address for Stripe to send the customer back to.')
    made = await stripe.createSession(sessionRequest(order, settings, { baseUrl: deps.baseUrl, token, now: deps.now }))
  } catch (error) {
    // What kind of refusal (Stripe's error type, code, param, HTTP status), never Stripe's message or the request
    console.error(`Pay: order #${order.number}: no Stripe session was made: ${refusalOf(error)}`)
    return RETRY
  }

  if (!isCheckoutAddress(made.url)) {
    console.error(`Pay: order #${order.number}: Stripe's session ${named(made.id)} is not on Stripe's Checkout`)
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
  return { stripe: made.url }
}

/** The checkout's dependencies on this server: its Stripe, its database, NEXTAUTH_URL, the clock. */
export function liveCheckoutDeps(): CheckoutDeps {
  return {
    payments: payments(),
    read: readPayOrder,
    settings: async () => ({ ...(await getStripeSettings()), pickupLocation: taxPickupLocation() }),
    store: async (statement) => {
      if (!db) throw new Error('No database: the order cannot be saved.')
      return (await db.execute(statement)).rows
    },
    baseUrl: siteBaseUrl(),
    now: new Date(),
  }
}
