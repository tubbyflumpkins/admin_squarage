import { formatMoney } from '@/kit/money'
import { orderNumber, type Order } from '@/orders/order'
import { LINK_CLEARING, stripeHolds } from './rules'

// A refund asked for from admin: which orders get one, what may be typed, the key that makes a double press one
// refund, and Stripe's refusals in plain words. Pure and client-safe: the dialog and the action read the same
// rules. Admin only ASKS Stripe for a refund (refundOrder, actions.ts); the webhook's `charge.refunded` stays the
// one writer of `refunded_cents` (refundBatch, statements.ts), so a refund is never counted twice.

const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/** What the refund rules read of an order. */
export type RefundOrder = Pick<Order, 'paidDay' | 'paidVia' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents'>

export const REFUND_NOT_STRIPE = 'This order was not paid through Stripe.'
export const REFUND_ALL_DONE = 'This payment is refunded in full.'

/**
 * Why an order gets no Refund, or null when it does: it is paid, Stripe paid it (`paid_via` stripe: never an
 * order paid by hand, even one Stripe also took a stray payment for), no bank payment is clearing (the payment
 * stored would be the one on its way), and Stripe still holds money of it (stripeHolds: not refunded in full). A
 * cancelled order Stripe paid still gets one: cancelling refunds nothing.
 */
export function refundProblem(order: RefundOrder): string | null {
  if (order.paymentPendingAt !== null) return LINK_CLEARING
  if (order.paidDay === null || order.paidVia !== 'stripe' || order.stripePaidCents === null) return REFUND_NOT_STRIPE
  return stripeHolds(order) ? null : REFUND_ALL_DONE
}

/** What is left to refund of the order's Stripe payment, in cents; null when the order gets no Refund (refundProblem). */
export function refundLeft(order: RefundOrder): number | null {
  return refundProblem(order) === null ? (order.stripePaidCents ?? 0) - (order.refundedCents ?? 0) : null
}

export const REFUND_NO_AMOUNT = 'Type an amount to refund.'

/** Why this amount may not be refunded, or null: whole cents, more than nothing, no more than is left. */
export function refundAmountProblem(leftCents: number, amountCents: number | null): string | null {
  if (amountCents === null || !Number.isInteger(amountCents) || amountCents <= 0) return REFUND_NO_AMOUNT
  return amountCents > leftCents ? `Only ${money(leftCents)} is left to refund.` : null
}

/**
 * How many keys one refund may use (refundKey's `attempt`, 0 and up): the first, and one more each time Stripe
 * only repeats a refusal it gave earlier (sendRefund, actions.ts).
 */
export const REFUND_KEYS = 4

/**
 * The idempotency key a refund is sent with: the payment, what the order had recorded as refunded when the
 * server read it, and the amount asked. A double press, or a retry after no answer, reads the same three and so
 * sends the same key: Stripe makes one refund and answers the second with the first's answer. A later part
 * refund has another key, because the first one, once the webhook recorded it, moved what was refunded so far.
 * (The same amount asked twice before the first is recorded is taken as a double press.) `attempt` is 0 unless
 * Stripe repeats an old refusal for this key (it keeps an answer for a day): then the next one is tried, never
 * past a key that could have made a refund.
 */
export function refundKey(of: { paymentIntentId: string; refundedCents: number; amountCents: number }, attempt = 0): string {
  return `admin-refund:${of.paymentIntentId}:${of.refundedCents}:${of.amountCents}:${attempt}`
}

/** A refusal of Stripe's: the refund was not made, and asking again the same way would not make it. */
export type RefundRefusal = 'already_refunded' | 'disputed' | 'balance' | 'too_much' | 'not_refundable' | 'permission' | 'key' | 'no_payment' | 'busy' | 'other'

/** Each refusal as a person is told it. */
export const REFUND_REFUSED: Record<RefundRefusal, string> = {
  already_refunded: 'Stripe says this payment is already refunded.',
  disputed: 'This payment is disputed. Stripe will not refund it while the dispute is open.',
  balance: 'The Stripe balance is too low for this refund. Add funds in Stripe, then try again.',
  too_much: 'Stripe says that is more than is left to refund.',
  not_refundable: 'Stripe cannot refund this payment.',
  permission: 'The Stripe key is not allowed to refund. It needs the Refunds: Write permission.',
  key: 'Stripe did not accept the key. Nothing was refunded.',
  no_payment: 'Stripe has no such payment. Nothing was refunded.',
  busy: 'This refund is already being sent. Look at the order in a moment.',
  other: 'Stripe refused this refund. Look at the payment in Stripe.',
}

/** Stripe gave no answer, or failed: whether the refund was made is not known. */
export const REFUND_NO_ANSWER = 'Stripe did not answer. The refund may still have gone through. Look at the order in a minute before trying again.'
/** Stripe repeats a failure it answered this very refund with earlier (it keeps an answer for a day). */
export const REFUND_FAILED_BEFORE = 'Stripe failed on this refund earlier and repeats that answer for a day. Look at the payment in Stripe.'
/** Stripe made the refund and it did not go through (its status: failed, cancelled, or waiting on the customer). */
export const REFUND_NOT_THROUGH = 'Stripe made the refund but it did not go through. Look at the payment in Stripe.'

const CODES: Record<string, RefundRefusal> = {
  charge_already_refunded: 'already_refunded',
  charge_disputed: 'disputed',
  refund_disputed_payment: 'disputed',
  balance_insufficient: 'balance',
  insufficient_funds: 'balance',
  amount_too_large: 'too_much',
  charge_not_refundable: 'not_refundable',
  resource_missing: 'no_payment',
}

/**
 * Which refusal a failed refund call was, or null when it was none: Stripe did not answer, failed (5xx), asked
 * to slow down, or the error is not Stripe's, so nobody knows what became of the refund. Read from the fields the
 * SDK's error carries, by their names (as refusal.ts: nothing here imports `stripe`), never its message. A 4xx
 * is a refusal: 409 or an idempotency error is the same refund already on its way, 401 the key, 403 its
 * permission, then Stripe's code (docs.stripe.com/error-codes), an `amount` it would not take, and anything else.
 */
export function refundRefusalOf(error: unknown): RefundRefusal | null {
  if (!(error instanceof Error)) return null
  const fields = error as Error & { type?: unknown; rawType?: unknown; code?: unknown; param?: unknown; statusCode?: unknown }
  const status = typeof fields.statusCode === 'number' ? fields.statusCode : null
  if (status === 409 || fields.type === 'StripeIdempotencyError' || fields.rawType === 'idempotency_error') return 'busy'
  if (status === 401 || fields.type === 'StripeAuthenticationError') return 'key'
  if (status === 403 || fields.type === 'StripePermissionError') return 'permission'
  if (status === null || status < 400 || status > 404) return null
  const known = typeof fields.code === 'string' ? CODES[fields.code] : undefined
  if (known) return known
  if (status === 404) return 'no_payment'
  return fields.param === 'amount' ? 'too_much' : 'other'
}

/** The dialog's title: "Refund $1.10 on order #0021?", or without the amount while none that can be refunded is typed. */
export const refundTitle = (number: number, amountCents: number | null): string =>
  amountCents === null ? `Refund order ${orderNumber(number)}?` : `Refund ${money(amountCents)} on order ${orderNumber(number)}?`
/** The dialog's button: "Refund $1.10". */
export const refundButton = (amountCents: number | null): string => (amountCents === null ? 'Refund' : `Refund ${money(amountCents)}`)
export const REFUND_UNDONE = 'It goes back to the way the customer paid. This cannot be undone.'
/** Under the amount: what Stripe took and what of it can still be refunded. */
export const refundLeftLine = (takenCents: number, refundedCents: number): string =>
  refundedCents > 0 ? `Stripe took ${money(takenCents)}. ${money(refundedCents)} is refunded, ${money(takenCents - refundedCents)} is left.` : `Stripe took ${money(takenCents)}. All of it can be refunded.`
/** Said once Stripe took the refund, until the webhook has recorded it. */
export const refundSentLine = (amountCents: number): string => `Refund of ${money(amountCents)} sent. It shows here once Stripe confirms it.`
