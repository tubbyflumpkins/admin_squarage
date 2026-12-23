import { formatMoney } from '@/kit/money'
import { orderNumber, type Order } from '@/orders/order'
import { LINK_CLEARING, stripeHolds } from './rules'

// A refund asked for from admin: which orders get one, what may be typed, the key that makes a double press one
// refund, and Stripe's refusals in plain words. Pure and client-safe: the dialog and the action read the same
// rules. Admin only ASKS Stripe for a refund (refundOrder, actions.ts); the webhook's `charge.refunded` stays the
// one writer of `refunded_cents` (refundBatch, statements.ts), so a refund is never counted twice.

const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/** What the refund rules read of an order. */
export type RefundOrder = Pick<Order, 'paidVia' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents'>

export const REFUND_NONE = 'Stripe holds no payment for this order.'
export const REFUND_ALL_DONE = 'This payment is refunded in full.'

/**
 * Why an order gets no Refund, or null when it does. The one rule: no bank payment is clearing (the payment
 * stored would be the one on its way), and Stripe holds money on the order's stored payment (stripeHolds: it
 * took some and has not refunded all of it). How the order itself was paid does not matter: an order Stripe
 * paid, a cancelled one (cancelling refunds nothing), and every stray payment, which is money Stripe took on an
 * order paid by hand (that customer paid twice), on a cancelled order never paid, or on one with no items. In
 * each, Stripe holds a real person's money and the order holds that payment's id.
 */
export function refundProblem(order: RefundOrder): string | null {
  if (order.paymentPendingAt !== null) return LINK_CLEARING
  if ((order.stripePaidCents ?? 0) <= 0) return REFUND_NONE
  return stripeHolds(order) ? null : REFUND_ALL_DONE
}

/**
 * Whether the money a refund gives back is a stray payment's: Stripe's payment is not how the order was paid
 * (paid by hand, or not paid). Its words then name Stripe's payment, so nothing reads as refunding the cash.
 */
export const refundIsStray = (order: Pick<Order, 'paidVia'>): boolean => order.paidVia !== 'stripe'

/**
 * What a page offers of a refund: what is left and whether the payment is a stray one, or null when it offers
 * none: the order gets no Refund, or payments are not connected (`connected`: the action would only refuse). The
 * order's Receipt card and the Orders list both ask here.
 */
export function refundOffer(order: RefundOrder, connected: boolean): { leftCents: number; stray: boolean } | null {
  const leftCents = connected ? refundLeft(order) : null
  return leftCents === null ? null : { leftCents, stray: refundIsStray(order) }
}

/** What is left to refund of the order's Stripe payment, in cents; null when the order gets no Refund (refundProblem). */
export function refundLeft(order: RefundOrder): number | null {
  return refundProblem(order) === null ? (order.stripePaidCents ?? 0) - (order.refundedCents ?? 0) : null
}

export const REFUND_NO_AMOUNT = 'Type an amount to refund.'
/** The amount field holds text that is no amount ("5,50", "1.105", "-5"): nothing may be sent while it does. */
export const REFUND_UNREADABLE = 'That is not an amount.'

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
export type RefundRefusal = 'already_refunded' | 'disputed' | 'balance' | 'too_much' | 'not_refundable' | 'approval' | 'permission' | 'key' | 'no_payment' | 'busy' | 'other'

/**
 * Stripe took the ask and holds it for a reviewer: an approval rule covers "Refund is created" (Stripe's default
 * for an agent-tagged API key; docs.stripe.com/account/approvals). No refund exists yet. Approved in Stripe's
 * Dashboard, "the action completes automatically": the refund is made and `charge.refunded` records it as any
 * other. Denied, or not reviewed in 14 days, nothing happens. Not an error of anybody's, so it is said calmly.
 */
export const REFUND_HELD = 'Stripe is holding this refund for approval. Approve it in Stripe, under Settings, Approvals. It shows here once Stripe confirms it.'

/** Each refusal as a person is told it. */
export const REFUND_REFUSED: Record<RefundRefusal, string> = {
  already_refunded: 'Stripe says this payment is already refunded.',
  disputed: 'This payment is disputed. Stripe will not refund it while the dispute is open.',
  balance: 'The Stripe balance is too low for this refund. Add funds in Stripe, then try again.',
  too_much: 'Stripe says that is more than is left to refund.',
  not_refundable: 'Stripe cannot refund this payment.',
  approval: REFUND_HELD,
  permission: 'The Stripe key is not allowed to refund. It needs the Refunds: Write permission.',
  key: 'Stripe did not accept the key. Nothing was refunded.',
  no_payment: 'Stripe has no such payment. Nothing was refunded.',
  busy: 'This refund is already being sent. Look at the order in a moment.',
  other: 'Stripe refused this refund. Look at the payment in Stripe.',
}

/** The order is not as the page that asked showed it: what is left to refund moved (a refund recorded meanwhile). */
export const REFUND_CHANGED = 'This order changed. Look at it again.'
export const REFUND_GONE = 'That order is gone.'
/** A failure that is not Stripe's (the order could not be read, say): no refund was asked for. Never "did not save". */
export const REFUND_FAILED = 'The refund could not be sent. Try again.'
/** The browser's call never came back: the action may have run. */
export const REFUND_UNREACHED = 'No answer came back. The refund may still have gone through. Look at the order before trying again.'

/**
 * Whether a refusal means the order is not what the asking page showed (it changed, is gone, holds nothing to
 * refund any more, or a bank payment is clearing). The dialog's numbers are then old: it closes and the page says
 * the words, so the next refund starts from what the order holds now.
 */
export function refundStale(message: string): boolean {
  return message === REFUND_CHANGED || message === REFUND_GONE || message === REFUND_NONE || message === REFUND_ALL_DONE || message === LINK_CLEARING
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

const APPROVAL = 'approval_required'
/**
 * What Stripe answers a second identical ask while an approval request waits (seen on the live account,
 * 2026-12-22): HTTP 400, `invalid_request_error`, NO code, and these words. With no code there is nothing else to
 * know it by, so this one refusal is matched by its message, narrowly: the status, no code, and this phrase. If
 * Stripe rewords it the answer falls to `other` ("Stripe refused this refund. Look at the payment in Stripe."),
 * which sends the person to the right place all the same.
 */
const APPROVAL_WAITING = /already an approval request waiting/i

/**
 * Which refusal a failed refund call was, or null when it was none: Stripe did not answer, failed (5xx), asked
 * to slow down, or the error is not Stripe's, so nobody knows what became of the refund. Read from the fields the
 * SDK's error carries, by their names (as refusal.ts: nothing here imports `stripe`), never its message (but for
 * APPROVAL_WAITING). First of all Stripe's `approval_required`, wherever the SDK carries it (its code, its raw
 * code, its raw type) and whatever the status: the refund is held for a reviewer, and the status it came with on
 * the live key reads as a missing permission. Then a 4xx is a refusal: 409 or an idempotency error is the same
 * refund already on its way, 401 the key, 403 its permission, then Stripe's code (docs.stripe.com/error-codes),
 * an `amount` it would not take, and anything else.
 */
export function refundRefusalOf(error: unknown): RefundRefusal | null {
  if (!(error instanceof Error)) return null
  const fields = error as Error & { type?: unknown; rawType?: unknown; code?: unknown; param?: unknown; statusCode?: unknown; raw?: unknown }
  const raw = (typeof fields.raw === 'object' && fields.raw !== null ? fields.raw : {}) as { code?: unknown; type?: unknown }
  if ([fields.code, fields.rawType, raw.code, raw.type].includes(APPROVAL)) return 'approval'
  const status = typeof fields.statusCode === 'number' ? fields.statusCode : null
  if (status === 409 || fields.type === 'StripeIdempotencyError' || fields.rawType === 'idempotency_error') return 'busy'
  if (status === 401 || fields.type === 'StripeAuthenticationError') return 'key'
  if (status === 403 || fields.type === 'StripePermissionError') return 'permission'
  if (status === null || status < 400 || status > 404) return null
  const known = typeof fields.code === 'string' ? CODES[fields.code] : undefined
  if (known) return known
  if (status === 400 && typeof fields.code !== 'string' && APPROVAL_WAITING.test(error.message)) return 'approval'
  if (status === 404) return 'no_payment'
  return fields.param === 'amount' ? 'too_much' : 'other'
}

/**
 * The dialog's title: "Refund $1.10 on order #0021?", or without the amount while none that can be refunded is
 * typed. A stray payment's names Stripe's payment: "Refund $1.10 of the Stripe payment on order #0021?".
 */
export function refundTitle(number: number, amountCents: number | null, stray = false): string {
  const order = `on order ${orderNumber(number)}?`
  if (stray) return amountCents === null ? `Refund the Stripe payment ${order}` : `Refund ${money(amountCents)} of the Stripe payment ${order}`
  return amountCents === null ? `Refund order ${orderNumber(number)}?` : `Refund ${money(amountCents)} ${order}`
}
/** The dialog's button: "Refund $1.10". */
export const refundButton = (amountCents: number | null): string => (amountCents === null ? 'Refund' : `Refund ${money(amountCents)}`)
/** Where the money goes, and that there is no way back. */
export const refundUndone = (stray: boolean): string =>
  stray ? 'It goes back to the way Stripe was paid. The order stays as it is. This cannot be undone.' : 'It goes back to the way the customer paid. This cannot be undone.'
/** The Orders list's choice, in the money tag's menu: of the order's own payment, and of a stray one. */
export const REFUND_CHOICE = 'Refund...'
export const REFUND_STRAY_CHOICE = 'Refund Stripe payment...'
/** Under the amount: the most that may be typed. */
export const refundUpTo = (leftCents: number): string => `Up to ${money(leftCents)} can be refunded.`
/** How a refund's ask ended when it was not refused: sent now, one Stripe already had (its replay), or held for approval. */
export type RefundHow = 'sent' | 'already' | 'held'

/**
 * Said once Stripe took the refund, until the webhook has recorded it. `already`: Stripe only repeated its
 * answer to this very refund (asked before, and not yet recorded here), so no second one was made. `held`:
 * Stripe keeps it for a reviewer (REFUND_HELD), and makes it once it is approved there.
 */
export const refundSentLine = (amountCents: number, how: RefundHow = 'sent'): string =>
  how === 'held'
    ? REFUND_HELD
    : how === 'already'
      ? `Stripe already has this refund of ${money(amountCents)}. It shows here once Stripe confirms it.`
      : `Refund of ${money(amountCents)} sent. It shows here once Stripe confirms it.`
