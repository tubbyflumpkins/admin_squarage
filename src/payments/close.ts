import 'server-only'
import { postgresCodeOf } from '@/lib/action'
import { storedSessionOf } from './queries'
import { payments, type Payments } from './stripe'

// Closing the order's open Checkout Session before an order write, so a customer can never pay a total the
// order no longer has. Stripe is asked first; the write that follows carries sessionGuard (statements.ts), so
// a session stored in between (the customer's page asking for its form) stops the write instead of being left open.

export const PAYING = 'This order is being paid right now. Try again in a minute.'
export const STRIPE_UNREACHABLE = 'Stripe could not be reached. Try again.'
export const ORDER_CHANGED = 'This order changed. Try again.'
export const OPEN_WITHOUT_KEY = 'Payments are not connected, and this order has an open Stripe checkout.'

/**
 * What closing the order's session found: `none` (it had none, or the order is gone), `closed` (Stripe expired
 * it, or had already, or has no such session), `paying` (Stripe says it is complete: a payment is landing),
 * `unreachable` (Stripe did not answer) or `not_connected` (a session is stored, but there is no Stripe key to
 * close it with). The id is the session it read, for the write to be conditioned on.
 */
export type ClosedSession = { outcome: 'none'; sessionId: null } | { outcome: 'closed' | 'paying' | 'unreachable' | 'not_connected'; sessionId: string }

/** A session named by its id's last 6 characters, as the logs name one. */
const named = (sessionId: string) => `…${sessionId.slice(-6)}`

/**
 * Reads the order's stored session and, if there is one, asks Stripe to expire it. Asks Stripe nothing when
 * there is none. With payments off (`payments` null) a session was never made, so the answer is `none`; one
 * stored all the same (the key since taken away) cannot be closed, so it is `not_connected`, never `none`: the
 * write must not go ahead with a session the webhook may still pay. Clears nothing: the caller's write does.
 */
export async function closeOpenSession(orderId: string, stripe: Payments | null): Promise<ClosedSession> {
  const sessionId = (await storedSessionOf(orderId))?.sessionId ?? null
  if (sessionId === null) return { outcome: 'none', sessionId: null }
  if (!stripe) return { outcome: 'not_connected', sessionId }
  try {
    const answer = await stripe.expireSession(sessionId)
    return { outcome: answer === 'complete' ? 'paying' : 'closed', sessionId }
  } catch (error) {
    console.error(`Stripe did not close session ${named(sessionId)}: ${error instanceof Error ? error.name : 'unknown error'}`)
    return { outcome: 'unreachable', sessionId }
  }
}

/**
 * closeOpenSession through this server's Stripe, as an action wants it: the session to condition its write on
 * (`closed`, null when there was none), or the refusal to answer with, having written nothing.
 */
export async function closeFirst(orderId: string): Promise<{ closed: string | null } | { refusal: string }> {
  const { outcome, sessionId } = await closeOpenSession(orderId, payments())
  if (outcome === 'paying') return { refusal: PAYING }
  if (outcome === 'unreachable') return { refusal: STRIPE_UNREACHABLE }
  if (outcome === 'not_connected') return { refusal: OPEN_WITHOUT_KEY }
  return { closed: sessionId }
}

/** The Postgres code sessionUnchanged fails its transaction with (division_by_zero): no order write divides otherwise. */
const GUARD_STOPPED = '22012'

/**
 * Sends a transaction that carries sessionGuard for `closed`. Its answer, or null when the guard stopped it
 * (it failed with GUARD_STOPPED: the stored session was no longer `closed`), so nothing was written and the
 * action says ORDER_CHANGED. Any other failure, a lost answer included (it may have committed), is thrown on.
 */
export async function sendGuarded<Answer>(send: () => Promise<Answer>): Promise<Answer | null> {
  try {
    return await send()
  } catch (error) {
    if (postgresCodeOf(error) === GUARD_STOPPED) return null
    throw error
  }
}
