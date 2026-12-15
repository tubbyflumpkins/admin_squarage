import { sql, type SQL } from 'drizzle-orm'
import { linesOf } from '@/orders/statements'
import { MIN_CHARGE_CENTS } from './payment'
import { LINK_MAX_CENTS } from './rules'
import { STRIPE_LINES_MAX } from './session'

// The SQL of the payment link and of the order's one open Checkout Session. Pure: no database, so the browser
// specs send these straight to the tests' database, as they do the orders' statements.
//
// The Neon HTTP driver holds no lock across the call to Stripe, so an order write that must first close the
// order's open session is compare-and-set: closeOpenSession (close.ts) reads the stored session and asks Stripe
// to expire it; then the write's own transaction carries sessionGuard, right after the order's lock. If the
// stored session is no longer the one that was closed (a customer pressed Pay in between), the guard fails the
// whole transaction and nothing is written; the action says "This order changed. Try again."

/**
 * Fails the transaction it is in (a division by zero, on purpose) when the order's stored session is no
 * longer `closed` (null: there was none). The order's row is locked before it, so it cannot change after this.
 * An order that is gone has no row, so this passes, and the write after it finds nothing, as it would anyway.
 */
export function sessionUnchanged(orderId: string, closed: string | null): SQL {
  return sql`select 1 / (case when o.stripe_session_id is not distinct from ${closed}::text then 1 else 0 end) as unchanged from orders o where o.id = ${orderId}`
}

/**
 * The closed session forgotten, and the order marked changed (`updated_at`): the marker the checkout compares
 * before it stores a new session, so one built from the order as it was is never kept. It runs whether or
 * not the write after it takes: the session it forgets was closed at Stripe either way.
 */
export function clearSession(orderId: string): SQL {
  return sql`update orders set stripe_session_id = null, updated_at = now() where id = ${orderId}`
}

/** What a write that closed the order's session carries, right after the order's lock: the check, then the clear. */
export function sessionGuard(orderId: string, closed: string | null): [SQL, SQL] {
  return [sessionUnchanged(orderId, closed), clearSession(orderId)]
}

/**
 * A new payment link's token on the order, only while it may have one: linkProblem in SQL (rules.ts; change
 * both together): not cancelled, not paid, no bank payment clearing, at least one line, a total from
 * MIN_CHARGE_CENTS to LINK_MAX_CENTS, and no more Stripe lines than a session takes (stripeLineCount, with the
 * Stripe Tax switch `tax`). `replace` false (Get payment link) takes only an order with no link, so two at once
 * leave one token; true (New link) puts this one in place of any, and the old address finds nothing. Answers
 * `pay_token` when it took.
 */
export function setPayToken(orderId: string, token: string, opts: { replace: boolean; tax: boolean }): SQL {
  const noLinkYet = opts.replace ? sql`` : sql` and o.pay_token is null`
  return sql`
    update orders o set pay_token = ${token}, updated_at = now()
    where o.id = ${orderId}${noLinkYet}
      and o.cancelled_at is null and o.paid_day is null and o.payment_pending_at is null
      and exists (select 1 from order_items i where i.order_id = o.id)
      and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} between ${MIN_CHARGE_CENTS} and ${LINK_MAX_CENTS}
      and (select count(*) from order_items i where i.order_id = o.id)
        + case when not ${opts.tax}::boolean and o.tax_cents > 0 then 1 else 0 end <= ${STRIPE_LINES_MAX}
    returning o.pay_token`
}

/** The link turned off: the order has no token, so its old address finds nothing. Answers the order's id when it is there. */
export function clearPayToken(orderId: string): SQL {
  return sql`update orders set pay_token = null, updated_at = now() where id = ${orderId} returning id`
}

/**
 * The order's new open Checkout Session, kept only if the order is still as the checkout read it: its link is
 * this token, its `updated_at` is `marker` (read as text, so no precision is lost; every write of lines,
 * shipping or tax moves it, through clearSession) and its stored session is still `read` (null: none). One
 * statement, so it is all or nothing; a Pay press in between, or any change to what is paid, makes it take
 * nothing, and the checkout expires the session it made. It leaves `updated_at` alone: a session kept changes
 * nothing a customer pays. Answers the order's id when it took.
 */
export function storeSession(orderId: string, at: { token: string; marker: string; read: string | null }, sessionId: string): SQL {
  return sql`
    update orders o set stripe_session_id = ${sessionId}
    where o.id = ${orderId} and o.pay_token = ${at.token}
      and o.updated_at = ${at.marker}::timestamptz
      and o.stripe_session_id is not distinct from ${at.read}::text
    returning o.id`
}
