import { formatMoney } from '@/kit/money'
import { orderDigits } from '@/orders/order'

// Stripe payments' types and constants. Pure and client-safe: no database, no Stripe.

/**
 * What handling a Stripe event did, as stripe_events.outcome records it (varchar(40), no check: a new one needs no
 * migration). The webhook's (webhook.ts, statements.ts):
 * - `paid`: the order is paid by Stripe; `paid_differs`: paid, but Stripe took other than the order's total (the
 *   Money card says so);
 * - `pending`: a bank payment started, the order is clearing; `failed`: the bank payment the order held failed,
 *   so it is no longer clearing (unpaid again, or still paid if it was marked paid by hand meanwhile);
 *   `expired`: the order's stored session expired and is forgotten;
 * - `refunded`: what Stripe refunded is on the order; `disputed`: a dispute, and a task for it;
 * - `refund_ahead`: a refund whose payment no order holds yet, though the charge names an order or a checkout of ours
 *   still waiting for it (the paid event has not been recorded): the amount is kept and a task raised, and the paid
 *   batch that later puts the payment on its order applies it there (statements.ts, "A refund ahead of its order");
 * - a dispute closed (`charge.dispute.closed`): `dispute_lost` (a task naming what Stripe took back), `dispute_won`,
 *   `dispute_closed` (an inquiry closed with no chargeback); each finishes the order's open dispute task;
 * - `already_paid`: this payment is already on the order (the other event of one payment, or a bank payment
 *   that began after it was paid): nothing changed;
 * - a payment where it should not be, recorded on the order with a refund task: `paid_by_hand` (paid another way),
 *   `paid_twice` (Stripe paid it already, by another payment), `cancelled`, `no_items` (an unpaid order with no
 *   line, which cannot be paid);
 * - `no_order`: no order to match (never one, or deleted); `stale`: older than what the order already holds;
 *   `ignored`: nothing to do;
 * - `no_checkout`: a website checkout's event naming a checkout that does not exist (src/store/paidCheckout.ts); a paid one raises a task;
 * - `unreadable`: a paid session of a website checkout whose core (id, payment intent, amount) could not be read; `unreadable_checkout`:
 *   a paid session whose checkout row cannot be used (unreadable, no order id, no lines, or a link's until its task); both raise a task;
 * - `live_outside_production` / `test_in_production`: a live event outside production, or a test one in it:
 *   recorded, and no order is touched.
 */
export const OUTCOMES = [
  'paid', 'paid_differs', 'pending', 'failed', 'expired', 'refunded', 'disputed', 'already_paid', 'paid_by_hand', 'paid_twice',
  'cancelled', 'no_items', 'no_order', 'stale', 'ignored', 'live_outside_production', 'test_in_production', 'no_checkout',
  'unreadable', 'unreadable_checkout', 'dispute_lost', 'dispute_won', 'dispute_closed', 'refund_ahead',
] as const
export type Outcome = (typeof OUTCOMES)[number]

/** The least Stripe charges in US dollars: 50 cents. An order totalling less has no payment link. */
export const MIN_CHARGE_CENTS = 50

/** A payment link's token: 22 url-safe characters (16 random bytes, base64url), as labs' share tokens are. */
export const PAY_TOKEN = /^[A-Za-z0-9_-]{22}$/

/** A new payment link's token: 16 random bytes from the platform's secure source, base64url without padding. */
export function newPayToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * What the customer's page is told by the address it is sent back to (`?note=`): `back` from Stripe's form (its
 * return_url, after paying or after a payment method's own site): "Thank you. We are confirming your payment."
 * while the order holds a session; `retry`, an old address from before the form was on the page: "That did not
 * work. Reload the page to try again.". Words only: the page never decides anything from it.
 */
export const PAY_NOTES = ['back', 'retry'] as const
export type PayNote = (typeof PAY_NOTES)[number]

/** A payment link's address on this site, from its token: the customer's page (/pay/[token]), with a note for it. */
export function payPath(token: string, note?: PayNote): string {
  return note ? `/pay/${token}?note=${note}` : `/pay/${token}`
}

/** A payment link's whole address on the payment link base (payBaseUrl): what an admin copies, and Stripe returns to. */
export function payAddress(baseUrl: string, token: string, note?: PayNote): string {
  return new URL(payPath(token, note), baseUrl).toString()
}

/**
 * The tasks the webhook adds for a person, in the order's project, each at most once per order: the title is
 * this and the order's number as it is written everywhere, at least four digits ("...order #0012"). A payment Stripe took where it should not have, a bank payment that failed, a
 * dispute (open while the dispute is: it is the order's only mark of one, and the dispute's closing finishes it), a
 * dispute lost, a payment that was refunded before it was recorded on the order.
 */
export const PERSON_TASKS = {
  refund: 'Refund a Stripe payment: order #',
  failed: 'A bank payment failed: order #',
  dispute: 'Stripe dispute: order #',
  dispute_lost: 'Stripe dispute lost: order #',
  refunded_ahead: 'Refunded in Stripe before its payment was recorded: order #',
} as const

/** A person's task for an order: "Refund a Stripe payment: order #0012" (personTitle writes the same in SQL, src/payments/statements.ts). */
export function personTaskTitle(kind: keyof typeof PERSON_TASKS, orderNumber: number): string {
  return `${PERSON_TASKS[kind]}${orderDigits(orderNumber)}`
}

/** The task for a dispute that found no order holding its payment: names the payment by its last six characters, never a customer. */
export function orphanDisputeTitle(paymentIntentId: string): string {
  return `Stripe dispute with no order. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`
}

/**
 * The task for a refund that came before its payment was recorded on any order (`refund_ahead`): in no project, by the
 * payment's last six characters, never a customer. Finished when the payment's order is made and takes the refund.
 * Its notes hold the payment's whole id (refundAheadNotes), and that is what it is matched by.
 */
export function refundAheadTitle(paymentIntentId: string): string {
  return `A Stripe refund came before its payment was recorded. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`
}

/**
 * The notes of that task: the payment's whole id in Stripe, which the owner can search for there. The task is found
 * by its title AND these notes, never by the title alone: two payments can end in the same six characters.
 */
export function refundAheadNotes(paymentIntentId: string): string {
  return `The payment in Stripe: ${paymentIntentId}`
}

/** The id a refund kept ahead of its order is held under in stripe_events: one row per payment (never a Stripe event's own id, which starts `evt_`). */
export const REFUND_AHEAD_PREFIX = 'refund-ahead:'
export function refundAheadId(paymentIntentId: string): string {
  return `${REFUND_AHEAD_PREFIX}${paymentIntentId}`.slice(0, 255)
}

/** The task for a lost dispute that found no order holding its payment: as orphanDisputeTitle, by the payment's last six characters. */
export function orphanDisputeLostTitle(paymentIntentId: string): string {
  return `Stripe dispute lost with no order. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`
}

/**
 * A lost dispute's task's notes: the amount the bank took back (the dispute's `amount`), the only place it is kept
 * (an order has no column for it). Null amount: the event carried none.
 */
export function disputeLostNotes(amountCents: number | null): string {
  const took = amountCents === null ? 'Stripe took the disputed amount back.' : `Stripe took ${formatMoney(amountCents, { cents: 'always' })} back.`
  return `The dispute is closed and lost. ${took} Stripe has the details.`
}

/**
 * The task for events that come at another API version than the app is pinned to (an endpoint made at the account's
 * default, say): the handler reads fields where the pinned version puts them, so an order made from such an event can
 * lack its address. Fixed words (no version but the one to set), so it is found again: at most one a day.
 */
export function apiVersionTitle(live: boolean, expected: string): string {
  return live
    ? `Stripe is sending events at another version than admin expects. Set the live endpoint to ${expected}.`
    : `Stripe is sending test events at another version than admin expects. Set the sandbox endpoint or the listener to ${expected}.`
}
