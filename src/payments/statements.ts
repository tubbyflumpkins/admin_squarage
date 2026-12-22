import { sql, type SQL } from 'drizzle-orm'
import type { Day } from '@/kit/days'
import { linesOf, orderDigitsOf, orderWrite, payOrder } from '@/orders/statements'
import type { DisputeResult, PaidSession } from './events'
import { MIN_CHARGE_CENTS, PERSON_TASKS, disputeLostNotes, orphanDisputeLostTitle, orphanDisputeTitle, refundAheadId, refundAheadNotes, refundAheadTitle, type Outcome } from './payment'
import { LINK_MAX_CENTS } from './rules'
import { STRIPE_LINES_MAX } from './session'

// The SQL of the payment link and of the order's one open Checkout Session. Pure: no database, so the browser
// specs send these straight to the tests' database, as they do the orders' statements.
//
// The Neon HTTP driver holds no lock across the call to Stripe, so an order write that must first close the
// order's open session is compare-and-set: closeOpenSession (close.ts) reads the stored session and asks Stripe
// to expire it; then the write's own transaction carries sessionGuard, right after the order's lock. If the
// stored session is no longer the one that was closed (the customer's page asked for its form in between), the guard fails the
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
 * Fails the transaction it is in (a division by zero, on purpose) unless the order is paid: the last statement of
 * a labs link's new order (addLinkToOrders), after its payOrder. The order is made in the same transaction, so it
 * is paid only if that payOrder took; if it took nothing, nothing of the transaction is written.
 */
export function newOrderPaid(orderId: string): SQL {
  return sql`select 1 / (select count(*)::int from orders o where o.id = ${orderId} and o.paid_day is not null) as paid`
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
 * both together): not cancelled, not paid, no bank payment clearing, Stripe holding none of its money (all it
 * took refunded), no discount (the pay page would charge the full price), at least one line, a total from
 * MIN_CHARGE_CENTS to LINK_MAX_CENTS, and no more Stripe lines than a session takes (stripeLineCount, with the
 * Stripe Tax switch `tax`: off, a typed tax is a line; on, a pickup's typed amount is). `replace` false (Get payment link) takes only an order with no link, so two at once
 * leave one token; true (New link) puts this one in place of any, and the old address finds nothing. Answers
 * `pay_token` when it took.
 */
export function setPayToken(orderId: string, token: string, opts: { replace: boolean; tax: boolean }): SQL {
  const noLinkYet = opts.replace ? sql`` : sql` and o.pay_token is null`
  return sql`
    update orders o set pay_token = ${token}, updated_at = now()
    where o.id = ${orderId}${noLinkYet}
      and o.cancelled_at is null and o.paid_day is null and o.payment_pending_at is null
      and coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0)
      and o.discount_cents = 0
      and exists (select 1 from order_items i where i.order_id = o.id)
      and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} between ${MIN_CHARGE_CENTS} and ${LINK_MAX_CENTS}
      and (select count(*) from order_items i where i.order_id = o.id)
        + case when not ${opts.tax}::boolean and o.tax_cents > 0 then 1 else 0 end
        + case when ${opts.tax}::boolean and o.delivery = 'pickup' and o.shipping_cents > 0 then 1 else 0 end <= ${STRIPE_LINES_MAX}
    returning o.pay_token`
}

/**
 * Stop waiting for a bank payment: the order no longer reads clearing, and nothing else changes. The payment
 * stays recorded (`stripe_payment_intent_id`), so its success arriving later still pays the order and its
 * failure is still recorded. Answers the order's id when it was clearing.
 */
export function stopWaiting(orderId: string): SQL {
  return sql`update orders set payment_pending_at = null, updated_at = now() where id = ${orderId} and payment_pending_at is not null returning id`
}

/** The link turned off: the order has no token, so its old address finds nothing. Answers the order's id when it is there. */
export function clearPayToken(orderId: string): SQL {
  return sql`update orders set pay_token = null, updated_at = now() where id = ${orderId} returning id`
}

/**
 * The order's new open Checkout Session, kept only if the order is still as the checkout read it: its link is
 * this token, its `updated_at` is `marker` (read as text, so no precision is lost; every write of lines,
 * shipping or tax moves it, through clearSession) and it holds the session `read` (null: none) or none at all.
 * None at all, where one was read, is a replacement whose old session's expiry event got here first: the checkout
 * expired `read` at Stripe before it made this one, Stripe sends `checkout.session.expired` for it at once, and
 * expiredBatch forgets it (seen against the sandbox: the event landed while the new session was being made, and
 * the new one was then let go). That is safe to keep over: the only writes that empty the session and leave the
 * marker alone are expiredBatch's, and with the marker unmoved nothing a customer pays has changed. A session
 * that is neither (another checkout's, kept in between) makes it take nothing, so two at once keep one. One
 * statement, so it is all or nothing; when it takes nothing the checkout expires the session it made. It leaves
 * `updated_at` alone: a session kept changes nothing a customer pays. Answers the order's id when it took.
 */
export function storeSession(orderId: string, at: { token: string; marker: string; read: string | null }, sessionId: string): SQL {
  return sql`
    update orders o set stripe_session_id = ${sessionId}
    where o.id = ${orderId} and o.pay_token = ${at.token}
      and o.updated_at = ${at.marker}::timestamptz
      and (o.stripe_session_id is null or o.stripe_session_id = ${at.read}::text)
    returning o.id`
}

/**
 * Whether the order still holds the open session `read` as the checkout read it: its link is this token, its
 * `updated_at` is `marker` and its stored session is `read`, exactly. The checkout hands an open session back
 * only when the order has not changed since. Stricter than storeSession's compare on purpose: that one also takes
 * an order holding no session at all (a replacement whose old session's expiry event came first), and here no
 * session means there is nothing to hand back. Answers the order's id when it holds.
 */
export function sessionStill(orderId: string, at: { token: string; marker: string; read: string }): SQL {
  return sql`
    select o.id from orders o
    where o.id = ${orderId} and o.pay_token = ${at.token}
      and o.updated_at = ${at.marker}::timestamptz
      and o.stripe_session_id = ${at.read}`
}

// The Stripe webhook's SQL (webhook.ts sends it). Each event is one batch: its row in stripe_events and its
// effect, all or nothing.
//
// The order's row is locked first (lockOrder, or lockPaidOrder for a charge's event), so two events for one order
// run one after another and each sees what the other left. Then recordEvent inserts the event's row `on conflict
// do nothing`, with its outcome worked out in the same statement from the order as it is behind the lock, and
// divides by the number of rows it inserted: an event already recorded (a second delivery, or two at once, the
// second waiting on the lock and then on the row) makes it divide by zero, so the whole batch fails and nothing
// else in it is written. webhook.ts knows that failure by its code (22012, DUPLICATE in webhook.ts) and answers
// 200. Every statement after it then reads the outcome back from the row (`recordedAs`) and writes only for the
// outcomes it acts on: so the decision is taken once, in SQL, behind the lock, and is what the row says.

/** An event's row: its id, type and the id of the object it is about (ids, the type and the outcome only: nothing of a customer's). */
export type EventRow = { id: string; type: string; objectId: string }

/** Which order an event is about: by its id (a checkout event's client_reference_id), by the payment it was paid with (a charge's), or by the labs link it holds (a link's second payment: the order that holds the link). */
export type EventOrder = { id: string } | { paymentIntentId: string } | { shareToken: string }

const orderIs = (key: EventOrder) => ('id' in key ? sql`o.id = ${key.id}` : 'shareToken' in key ? sql`o.share_token = ${key.shareToken}` : sql`o.stripe_payment_intent_id = ${key.paymentIntentId}`)

/** The order paid with this payment, locked until the transaction ends (as lockOrder locks one by its id). */
export function lockPaidOrder(paymentIntentId: string): SQL {
  return sql`select o.id from orders o where o.stripe_payment_intent_id = ${paymentIntentId} for update`
}

/**
 * One transaction at a time per payment: the advisory lock on the payment intent's id, held to the end of the
 * transaction. The FIRST statement of a refund's batch and of both paid batches (a /pay order's, a website
 * checkout's), before any row lock: a refund that finds no order and the payment that makes or pays that order then
 * run one after the other, so either the refund finds the order, or the payment finds the refund kept for it
 * ("A refund ahead of its order", below). Without it both could miss each other: the refund kept, the order paid in full.
 */
export const lockPayment = (paymentIntentId: string): SQL => sql`select pg_advisory_xact_lock(hashtextextended(${'payment:' + paymentIntentId}, 0))`

// A refund ahead of its order.
//
// A refund can be recorded before the payment it refunds is on any order: the paid event could not be recorded for
// more than the hour a refund waits (webhook.ts), a person saw the money in Stripe with no order and refunded it,
// and the paid event's retry then makes the order. So that order is not made "paid in full":
// - refundBatch records such a refund `refund_ahead` (the charge names an order of ours with no payment yet, or a
//   checkout with no order yet: exactly what would have waited), keeps the amount in one row per payment, and raises
//   a task in no project.
// - Both paid batches read that row behind lockPayment and put the amount on the order in the statement that puts
//   the payment on it, so the order is as a refund arriving after it leaves one: paid by Stripe, `refunded_cents`
//   set (refunded in full: the order page and the website's order page say so, and the confirmation is refused by
//   buildOrderEmail), its build tasks as any paid order's (a refund never stops a build: a person decides).
//   refundAheadApplied then tells the order (one task), finishes the task in no project and marks the row applied.
//
// The row is a stripe_events row, since the table has no column for a payment or an amount and none may be added
// here: id `refund-ahead:<payment intent>` (refundAheadId), type `refund_ahead` (no Stripe event's type, so no
// reader of events by type sees it), `object_id` the cents refunded so far as text (never lowered), outcome
// `refund_ahead` while it waits and `refunded` with the order's id once applied. A table of its own, or
// `payment_intent_id` and `amount_cents` on stripe_events, would say it better.

/** The waiting row of the refund kept ahead for this payment, as the row `m`. */
const aheadRow = (paymentIntentId: string): SQL => sql`m.id = ${refundAheadId(paymentIntentId)} and m.type = 'refund_ahead' and m.outcome = 'refund_ahead'`

/**
 * The open task in no project of the refund kept ahead for this payment, as the row `t`: by its title and by its
 * notes, which hold the payment's whole id. Never by the title alone: it carries only the id's last six characters,
 * and two payments ending alike must not share a task, nor one finish the other's.
 */
const looseAheadTask = (paymentIntentId: string): SQL =>
  sql`t.title = ${refundAheadTitle(paymentIntentId)} and t.notes = ${refundAheadNotes(paymentIntentId)} and t.project_id is null and t.completed_at is null`

/** The cents refunded ahead of this payment's order (an int, as `refunded_cents` is), or null when none waits. Digits only are read: anything else is none. */
export function refundAheadCents(paymentIntentId: string): SQL {
  return sql`(select case when m.object_id ~ '^[0-9]{1,15}$' then least(m.object_id::bigint, 2147483647)::int end from stripe_events m where ${aheadRow(paymentIntentId)})`
}

/**
 * For the "Refund a Stripe payment" task (personTask's `also`): not when the refund kept ahead for this payment
 * covers what it took. That money has gone back already: a stray payment that lands refunded in full, or a second
 * payment (`paid_twice`) refunded before it was recorded, leaves nothing to refund. Read while the kept row still
 * waits, so this task's statement comes before the ones that close the row.
 */
export const notRefundedAhead = (paymentIntentId: string, tookCents: number): SQL => sql` and coalesce(${refundAheadCents(paymentIntentId)}, -1) < ${tookCents}::int`

/**
 * A second payment (`paid_twice`) whose refund was kept ahead: no order takes that payment, so nothing would ever
 * apply the kept row. Its task in no project is finished (the order's refund task says what is left, or nothing is)
 * and the row is closed: outcome `paid_twice`, with the order the event was recorded on. Two statements, no division.
 */
export function refundAheadOfSecond(eventId: string, paymentIntentId: string): SQL[] {
  const twice = recordedAs(eventId, ['paid_twice'])
  return [
    sql`
      update tasks t set completed_at = now(), updated_at = now()
      where ${looseAheadTask(paymentIntentId)} and ${twice}
        and exists (select 1 from stripe_events m where ${aheadRow(paymentIntentId)})`,
    sql`
      update stripe_events m set outcome = 'paid_twice', order_id = (select e.order_id from stripe_events e where e.id = ${eventId})
      where ${aheadRow(paymentIntentId)} and ${twice}`,
  ]
}

/**
 * After a paid batch has put the payment on the order `orderId` (only for an event recorded with one of `outcomes`,
 * and only while a refund waits for this payment): one task on the order saying it was refunded before its payment
 * was recorded, the payment's task in no project finished (the order's now says it), and the waiting row marked
 * applied with the order's id, so it is never applied twice. Three statements, none of them a division.
 */
export function refundAheadApplied(eventId: string, orderId: string, paymentIntentId: string, outcomes: readonly Outcome[], at: { ownerId: string | null; today: Day }): SQL[] {
  const landed = sql`${recordedAs(eventId, outcomes)} and o.id = ${orderId} and o.stripe_payment_intent_id = ${paymentIntentId}
      and exists (select 1 from stripe_events m where ${aheadRow(paymentIntentId)})`
  const { title, titled } = personTitle('refunded_ahead')
  return [
    sql`
      insert into tasks (id, title, owner_id, due_day, project_id)
      select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, o.project_id
      from orders o
      where ${landed}
        and not exists (select 1 from tasks t where t.project_id = o.project_id and ${titled} and t.completed_at is null)`,
    sql`
      update tasks t set completed_at = now(), updated_at = now()
      from orders o
      where ${looseAheadTask(paymentIntentId)} and ${landed}`,
    sql`
      update stripe_events m set outcome = 'refunded', order_id = o.id
      from orders o
      where ${aheadRow(paymentIntentId)} and ${recordedAs(eventId, outcomes)} and o.id = ${orderId} and o.stripe_payment_intent_id = ${paymentIntentId}`,
  ]
}

/**
 * The event's row, inserted only if it is not there, with the order it is about (`order`, or none: null) and its
 * outcome: a fixed one, or `outcome` worked out from that order as the row `o` (all of whose columns are null
 * when there is no such order). Answers `outcome` and the order's `number`, and fails the batch (division by
 * zero) when the row was there already: nothing after it is written.
 */
export function recordEvent(event: EventRow, order: EventOrder | null, outcome: SQL | Outcome): SQL {
  const decided = typeof outcome === 'string' ? sql`${outcome}::varchar` : outcome
  return sql`
    with recorded as (
      insert into stripe_events (id, type, object_id, order_id, outcome)
      select ${event.id}, ${event.type}, ${event.objectId}, o.id, ${decided}
      from (select 1) one left join orders o on ${order ? orderIs(order) : sql`false`}
      on conflict (id) do nothing
      returning outcome, order_id
    )
    select (select r.outcome from recorded r) as outcome,
      (select o.number from orders o where o.id = (select r.order_id from recorded r)) as number,
      1 / (select count(*)::int from recorded) as recorded`
}

/** True when this batch recorded the event `eventId` with one of `outcomes` (the batch fails before here if it recorded nothing). */
export function recordedAs(eventId: string, outcomes: readonly Outcome[]): SQL {
  return sql`exists (select 1 from stripe_events e where e.id = ${eventId} and e.outcome in (${sql.join(outcomes.map((one) => sql`${one}`), sql`, `)}))`
}

const PAYS: readonly Outcome[] = ['paid', 'paid_differs']
/** A payment that should not have been taken, recorded on the order (if it holds no other) with a refund task. */
const STRAY: readonly Outcome[] = ['cancelled', 'paid_by_hand', 'no_items']

/**
 * A person's task title for the order `o` (personTaskTitle, in SQL): the words and the order's number as it is
 * written everywhere, "...order #0012". `titled` is the test that a task `t` has that title, AS IT IS WRITTEN NOW
 * OR AS IT WAS before the number had its zeros ("...order #12"): a to-do opened then is still the one found, so
 * it is not raised a second time and a dispute's closing still finishes it.
 */
function personTitle(kind: keyof typeof PERSON_TASKS): { title: SQL; titled: SQL } {
  const title = sql`${PERSON_TASKS[kind]}::text || ${orderDigitsOf('o')}`
  return { title, titled: sql`t.title in (${title}, ${PERSON_TASKS[kind]}::text || o.number)` }
}

/**
 * A task for a person in the order's project, titled PERSON_TASKS[kind] and the order's number, owned by `ownerId`,
 * due `today`, only when the event was recorded with one of `outcomes`, and only if the project has no open task
 * of that title: at most one open per order, decided here behind the order's lock. Once it is ticked, the same
 * trouble again (a second failed bank payment, a second dispute) adds a new one; the same event again adds none
 * (it is a duplicate, and its batch writes nothing).
 */
export function personTask(eventId: string, order: EventOrder, kind: keyof typeof PERSON_TASKS, outcomes: readonly Outcome[], at: { ownerId: string | null; today: Day }, also: SQL = sql``): SQL {
  const { title, titled } = personTitle(kind)
  return sql`
    insert into tasks (id, title, owner_id, due_day, project_id)
    select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, o.project_id
    from orders o
    where ${orderIs(order)} and ${recordedAs(eventId, outcomes)}${also}
      and not exists (select 1 from tasks t where t.project_id = o.project_id and ${titled} and t.completed_at is null)`
}

/** Seconds since 1970 (an event's `created`) as a timestamptz. */
const instant = (seconds: number) => sql`to_timestamp(${seconds}::double precision)`

/**
 * A paid session's outcome for the order `o` (by client_reference_id), behind its lock: no order; this payment
 * already on it (the other event of one payment); cancelled; paid already, by Stripe (another payment) or by
 * hand; no line to pay; or paid, `paid_differs` when Stripe took other than the order's total, the total with
 * Stripe Tax's amount in place of the typed tax when Stripe worked it out.
 */
function paidOutcome(paid: PaidSession): SQL {
  return sql`case
    when o.id is null then 'no_order'
    when o.stripe_payment_intent_id = ${paid.paymentIntentId} and o.stripe_paid_cents is not null then 'already_paid'
    when o.cancelled_at is not null then 'cancelled'
    when o.paid_day is not null and o.paid_via = 'stripe' then 'paid_twice'
    when o.paid_day is not null then 'paid_by_hand'
    when not exists (select 1 from order_items i where i.order_id = o.id) then 'no_items'
    when o.shipping_cents::bigint + coalesce(${paid.taxCents}::int, o.tax_cents) + ${linesOf()} <> ${paid.amountCents} then 'paid_differs'
    else 'paid' end`
}

/**
 * The order `o` holds no Stripe money: none was taken, or all it took was refunded. An order holding a payment
 * refunded in full may take a new one in its place (paid again after "Not paid after all", or a second stray).
 */
const holdsNoPayment = sql`coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0)`

/**
 * The paid session on the order: the payment, what Stripe took and when, no bank payment clearing and no open
 * session (it is complete), the email and the address only where the order has none, and Stripe Tax's amount
 * as the tax when it worked it out. On an order it pays (`paid`, `paid_differs`), and on one it should not have
 * been taken from (STRAY) only while that holds no Stripe money (holdsNoPayment). A payment other than the one
 * the order held replaces it whole: what was refunded of the old one is not this one's (null). What was refunded
 * of THIS payment before it was recorded here (a refund ahead of its order: refundAheadCents) lands with it
 * (`greatest` passes over a null, so with none waiting nothing changes). Moves `updated_at`, so a checkout that read
 * the order before this takes nothing (storeSession).
 */
function setPaidSession(eventId: string, paid: PaidSession, created: number, orderId: string): SQL {
  return sql`
    update orders o set
      stripe_payment_intent_id = ${paid.paymentIntentId}, stripe_paid_cents = ${paid.amountCents}, stripe_paid_at = ${instant(created)},
      payment_pending_at = null, stripe_session_id = null,
      customer_email = case when o.customer_email = '' then ${paid.email} else o.customer_email end,
      address = case when o.address = '' then ${paid.address} else o.address end,
      refunded_cents = greatest(case when o.stripe_payment_intent_id is distinct from ${paid.paymentIntentId} then null else o.refunded_cents end, ${refundAheadCents(paid.paymentIntentId)}),
      tax_cents = case when ${recordedAs(eventId, PAYS)} then coalesce(${paid.taxCents}::int, o.tax_cents) else o.tax_cents end,
      updated_at = now()
    where o.id = ${orderId}
      and (${recordedAs(eventId, PAYS)} or (${recordedAs(eventId, STRAY)} and ${holdsNoPayment}))`
}

/**
 * The payer's order confirmation, queued in the batch that pays the order (ruled 2026-12-21: an order paid through a
 * pay link, on the website's page or this server's own, mails its payer as a website order does). One `order_emails`
 * row of the kind a website order queues, sent after the webhook has answered (afterPayment), with the receipt link.
 * - Only when THIS event paid the order (`paid`, `paid_differs`): never while a bank payment is clearing (that event
 *   is another batch), never for a stray or a second payment, never for Mark paid by hand (no event at all).
 * - Never twice: the event is recorded once, and an order has one confirmation row (the table's unique index), so an
 *   order paid again after "Not paid after all" keeps the one it has.
 * - To the email the payer gave Stripe. The order's own typed email is mailed only when Stripe has none, and is
 *   never written over by the payer's (setPaidSession fills it only where it is empty).
 */
function queueConfirmation(eventId: string, paid: PaidSession, orderId: string): SQL {
  const to = sql`coalesce(nullif(${paid.email}::text, ''), o.customer_email)`
  return sql`
    insert into order_emails (id, order_id, kind, to_email, status)
    select gen_random_uuid()::text, o.id, 'confirmation', ${to}, 'queued'
    from orders o
    where o.id = ${orderId} and ${recordedAs(eventId, PAYS)} and ${to} <> ''
    on conflict do nothing`
}

/** What paying an order from Stripe needs beyond the session: the day paid and due, who build tasks go to, today. */
export type PayAt = { created: number; paidDay: Day; dueDay: Day; ownerId: string | null; today: Day }

/**
 * A batch and where in it recordEvent's answer is (its `outcome` and the order's `number`).
 */
export type EventBatch = { statements: SQL[]; recordAt: number; /** Where the order's number is, when it is not in recordEvent's answer (a paid checkout's order does not exist until the batch makes it). */ numberAt?: number }

/** An event recorded with a fixed outcome, and nothing else (ignored, no order named, the wrong mode). */
export function recordOnly(event: EventRow, outcome: Outcome): EventBatch {
  return { statements: [recordEvent(event, null, outcome)], recordAt: 0 }
}

/**
 * A paid session, whole (fulfilPaidSession): the order's lock, the event recorded with its outcome, the session
 * on the order, a refund task for a payment where it should not be, then payOrder (paid via `stripe`, only for an
 * outcome that pays) and the reconcile of its build tasks: orderWrite, the same statements as paying by hand.
 * A refund of this payment recorded ahead of it is applied in the same batch (setPaidSession, refundAheadApplied).
 * Then the payer's confirmation is queued (queueConfirmation), only with `confirmation`: the website's order page is
 * switched on (orderPageOn, src/mail/orderPage.ts). Off, the batch is as it was before an office order mailed its
 * payer: the email could only be refused when built, and the order's page would read "Confirmation failed".
 * No order named: the event alone, `no_order`.
 */
export function paidSessionBatch(event: EventRow, paid: PaidSession, at: PayAt, opts: { confirmation: boolean }): EventBatch {
  if (paid.orderId === null) return recordOnly(event, 'no_order')
  const order = { id: paid.orderId }
  const guard = [
    recordEvent(event, order, paidOutcome(paid)),
    setPaidSession(event.id, paid, at.created, paid.orderId),
    // A stray or a second payment whose refund came ahead of it and covers it has nothing left to refund: no refund task
    personTask(event.id, order, 'refund', [...STRAY, 'paid_twice'], at, notRefundedAhead(paid.paymentIntentId, paid.amountCents)),
    ...refundAheadApplied(event.id, paid.orderId, paid.paymentIntentId, [...PAYS, ...STRAY], at),
    ...refundAheadOfSecond(event.id, paid.paymentIntentId),
  ]
  const pay = payOrder({ id: paid.orderId, paidDay: at.paidDay, paidVia: 'stripe', dueDay: at.dueDay }, recordedAs(event.id, PAYS))
  // The payment's lock first, then the order's (lockPayment): a refund of this payment recorded ahead of it is found
  // Last, the payer's confirmation: after the order's own statements, so nothing before it moves
  const confirmation = opts.confirmation ? [queueConfirmation(event.id, paid, paid.orderId)] : []
  return { statements: [lockPayment(paid.paymentIntentId), ...orderWrite(paid.orderId, pay, at.ownerId, guard), ...confirmation], recordAt: 2 }
}

/**
 * A bank payment started (completed, unpaid): the order is clearing since the event, with the payment's id, and
 * holds no open session (it is complete). A payment other than the one the order held replaces it whole: what
 * Stripe took, when, and what was refunded of the old one (an order "not paid after all" once its payment was
 * refunded in full) are cleared, so its success is not taken for the old payment's (`already_paid`). Not on an order this payment already paid (its success came first),
 * one whose session's failure or success was recorded first (`stale`: the order may have been refunded, un-paid
 * and moved on to another payment since, which this late event must not overwrite), a cancelled or a paid one.
 */
export function pendingBatch(event: EventRow, found: { sessionId: string; paymentIntentId: string; orderId: string | null }, at: { created: number; ownerId: string | null }): EventBatch {
  if (found.orderId === null) return recordOnly(event, 'no_order')
  const outcome = sql`case
    when o.id is null then 'no_order'
    when o.stripe_payment_intent_id = ${found.paymentIntentId} and o.stripe_paid_cents is not null then 'already_paid'
    when exists (select 1 from stripe_events f where f.object_id = ${found.sessionId} and f.type = 'checkout.session.async_payment_failed') then 'stale'
    when exists (select 1 from stripe_events s where s.object_id = ${found.sessionId} and s.type = 'checkout.session.async_payment_succeeded') then 'stale'
    when o.cancelled_at is not null then 'cancelled'
    when o.paid_day is not null then 'already_paid'
    else 'pending' end`
  const other = sql`o.stripe_payment_intent_id is distinct from ${found.paymentIntentId}`
  const write = sql`
    update orders o set payment_pending_at = ${instant(at.created)}, stripe_payment_intent_id = ${found.paymentIntentId},
      stripe_paid_cents = case when ${other} then null else o.stripe_paid_cents end,
      stripe_paid_at = case when ${other} then null else o.stripe_paid_at end,
      refunded_cents = case when ${other} then null else o.refunded_cents end,
      stripe_session_id = null, updated_at = now()
    where o.id = ${found.orderId} and ${recordedAs(event.id, ['pending'])}`
  return { statements: orderWrite(found.orderId, write, at.ownerId, [recordEvent(event, { id: found.orderId }, outcome)]), recordAt: 1 }
}

/**
 * A bank payment failed: the order is not clearing, forgets this payment and this session, and (not cancelled)
 * gets a task. Whenever the failing payment is the one the order holds as clearing, whatever else the order is
 * (paid by hand since, say: else it would read clearing for good, and no new link could be made); otherwise not
 * on a paid order (`already_paid`), nor on one holding another payment (an older failure arriving late), or this
 * one with money taken (a stray payment on a cancelled order): `stale`. It never touches whether the order is
 * paid.
 */
export function failedBatch(event: EventRow, found: { sessionId: string; paymentIntentId: string; orderId: string | null }, at: { ownerId: string | null; today: Day }): EventBatch {
  if (found.orderId === null) return recordOnly(event, 'no_order')
  const order = { id: found.orderId }
  const outcome = sql`case
    when o.id is null then 'no_order'
    when o.stripe_payment_intent_id = ${found.paymentIntentId} and o.stripe_paid_cents is null then 'failed'
    when o.paid_day is not null then 'already_paid'
    when o.stripe_payment_intent_id is not null then 'stale'
    else 'failed' end`
  const write = sql`
    update orders o set payment_pending_at = null,
      stripe_payment_intent_id = case when o.stripe_payment_intent_id = ${found.paymentIntentId} then null else o.stripe_payment_intent_id end,
      stripe_session_id = case when o.stripe_session_id = ${found.sessionId} then null else o.stripe_session_id end,
      updated_at = now()
    where o.id = ${found.orderId} and ${recordedAs(event.id, ['failed'])}`
  const task = personTask(event.id, order, 'failed', ['failed'], at, sql` and o.cancelled_at is null`)
  return { statements: orderWrite(found.orderId, write, at.ownerId, [recordEvent(event, order, outcome), task]), recordAt: 1 }
}

/**
 * A session expired: forgotten if it is the one the order holds (the customer's page then shows the form, not
 * "confirming"); any other is `ignored`, so the event of a session a checkout has already replaced never clears
 * the new one. It leaves `updated_at` alone, as storeSession does: a session going changes nothing a customer
 * pays. A checkout that expired this session to replace it may still be making the new one when this lands:
 * storeSession keeps the new one over the absence this leaves (and over nothing else).
 */
export function expiredBatch(event: EventRow, found: { sessionId: string; orderId: string | null }, at: { ownerId: string | null }): EventBatch {
  if (found.orderId === null) return recordOnly(event, 'no_order')
  const order = { id: found.orderId }
  const outcome = sql`case when o.id is null then 'no_order' when o.stripe_session_id = ${found.sessionId} then 'expired' else 'ignored' end`
  const write = sql`
    update orders o set stripe_session_id = null
    where o.id = ${found.orderId} and o.stripe_session_id = ${found.sessionId} and ${recordedAs(event.id, ['expired'])}`
  return { statements: orderWrite(found.orderId, write, at.ownerId, [recordEvent(event, order, outcome)]), recordAt: 1 }
}

/**
 * A charge refunded: the order paid with its payment holds the charge's total refunded so far, never lowered (an
 * older event arriving late is `stale`). No line or build task changes.
 *
 * No order holds the payment: `refund_ahead` when the charge names (`orderId`, its metadata) an order of ours that
 * holds no payment yet, or a website checkout that has no order yet and is not completed: the payment has not been
 * recorded (chargeOrderRead's `named` and `checkout_waiting`: what a young refund waits for). The amount is then kept
 * for that payment (never lowered), and a task raised in no project, once while one is open for that very payment
 * (its notes hold the payment's whole id, looseAheadTask): the paid batch applies
 * it ("A refund ahead of its order"). Anything else is `no_order`, as before, with nothing written: the charge
 * names nothing of ours, an order holding another payment (a refund of a second or a replaced payment), a completed
 * checkout (a link's second payment), or something gone.
 */
export function refundBatch(event: EventRow, found: { paymentIntentId: string; refundedCents: number; orderId: string | null }, at: { ownerId: string | null; today: Day }): EventBatch {
  const order = { paymentIntentId: found.paymentIntentId }
  const waiting = found.orderId === null
    ? sql`false`
    : sql`(exists (select 1 from orders n where n.id = ${found.orderId} and n.stripe_payment_intent_id is null)
        or exists (select 1 from checkouts c where c.order_id = ${found.orderId} and c.status <> 'completed' and not exists (select 1 from orders n where n.id = c.order_id)))`
  const outcome = sql`case
    when o.id is null and ${waiting} then 'refund_ahead'
    when o.id is null then 'no_order'
    when coalesce(o.refunded_cents, 0) >= ${found.refundedCents} then 'stale'
    else 'refunded' end`
  const write = sql`
    update orders o set refunded_cents = ${found.refundedCents}, updated_at = now()
    where o.stripe_payment_intent_id = ${found.paymentIntentId} and ${recordedAs(event.id, ['refunded'])}`
  const ahead = recordedAs(event.id, ['refund_ahead'])
  const cents = String(found.refundedCents)
  const keep = sql`
    insert into stripe_events (id, type, object_id, order_id, outcome)
    select ${refundAheadId(found.paymentIntentId)}, 'refund_ahead', ${cents}::text, null::varchar, 'refund_ahead'
    where ${ahead}
    on conflict (id) do update set object_id = excluded.object_id
      where stripe_events.outcome = 'refund_ahead' and stripe_events.type = 'refund_ahead'
        and case when stripe_events.object_id ~ '^[0-9]{1,15}$' then stripe_events.object_id::bigint < excluded.object_id::bigint else true end`
  const task = sql`
    insert into tasks (id, title, notes, owner_id, due_day, project_id)
    select gen_random_uuid()::text, ${refundAheadTitle(found.paymentIntentId)}, ${refundAheadNotes(found.paymentIntentId)}::text, ${at.ownerId}::varchar, ${at.today}::date, null::varchar
    where ${ahead}
      and not exists (select 1 from tasks t where ${looseAheadTask(found.paymentIntentId)})`
  // No lock on the title: every batch that raises or finishes this task holds this payment's lock already
  return { statements: [lockPayment(found.paymentIntentId), lockPaidOrder(found.paymentIntentId), recordEvent(event, order, outcome), write, keep, task], recordAt: 2 }
}

/**
 * A read, before a refund's or dispute's batch (webhook.ts, waitsForItsPayment): whether an order holds this
 * payment (`held`), and the number of the order `orderId` names while that order holds no payment id at all
 * (`named`: its payment is not recorded yet; null for no name, no such order, or one holding a payment, so a
 * refund of a duplicate or a replaced payment never waits), and whether any order is being paid (`paying`: it
 * holds an open stored session and no payment id; a dispute names no order, and an instant one can race only
 * a payment whose order still holds its session). A website checkout has no order until its payment is
 * recorded: `checkout_waiting` is whether the checkout `orderId` names has none yet, and `checkout_paying` whether any open
 * checkout with a session has none (the same two questions, for a refund and a dispute). Writes nothing.
 */
export function chargeOrderRead(paymentIntentId: string, orderId: string | null): SQL {
  return sql`select exists (select 1 from orders o where o.stripe_payment_intent_id = ${paymentIntentId}) as held,
    (select o.number from orders o where o.id = ${orderId}::text and o.stripe_payment_intent_id is null) as named,
    exists (select 1 from orders o where o.stripe_session_id is not null and o.stripe_payment_intent_id is null) as paying,
    exists (select 1 from checkouts c where c.order_id = ${orderId}::text and c.status <> 'completed' and not exists (select 1 from orders o where o.id = c.order_id)) as checkout_waiting,
    exists (select 1 from checkouts c where c.status = 'open' and c.stripe_session_id is not null and c.expires_at > now() - interval '1 hour' and not exists (select 1 from orders o where o.id = c.order_id)) as checkout_paying`
}

/**
 * Takes a lock on a task's title, held to the end of the transaction, so two events for one payment that raise
 * the same task (neither has an order to lock) take turns: the second's "if absent" then sees the first's task.
 */
export function titleLock(title: string): SQL {
  return sql`select pg_advisory_xact_lock(hashtextextended(${title}, 0))`
}

/**
 * One transaction at a time per link: the advisory lock on the link's token, held to the end of the transaction. Always
 * taken BEFORE a checkout's row lock, never after (the one order that keeps two checkouts of one link from waiting on
 * each other's rows). The start and shipping calls take no advisory lock, so they cannot be on the other side of a wait.
 */
export const lockLink = (token: string): SQL => sql`select pg_advisory_xact_lock(hashtextextended(${'link:' + token}, 0))`

/**
 * A dispute that found no order holding its payment (recorded `no_order`): a task for the owner, in no project,
 * once while one is open, naming the payment by its last six characters. No Stripe read is made for it.
 */
export function orphanDisputeTask(eventId: string, paymentIntentId: string, at: { ownerId: string | null; today: Day }, also: SQL = sql``): SQL {
  const title = orphanDisputeTitle(paymentIntentId)
  return sql`
    insert into tasks (id, title, owner_id, due_day, project_id)
    select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, null::varchar
    where ${recordedAs(eventId, ['no_order'])}${also}
      and not exists (select 1 from tasks t where t.title = ${title} and t.completed_at is null)`
}

/**
 * The owner's task about the API version events come at (apiVersionTitle), in no project: at most one a day, and none
 * while one is open. Its own small batch, apart from the event's (webhook.ts): the title's lock, then the insert, so
 * events arriving together raise one.
 */
export function apiVersionTask(title: string, at: { ownerId: string | null; today: Day }): SQL[] {
  return [
    titleLock(title),
    sql`
      insert into tasks (id, title, owner_id, due_day, project_id)
      select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, null::varchar
      where not exists (select 1 from tasks t where t.title = ${title} and (t.completed_at is null or t.created_at > now() - interval '1 day'))`,
  ]
}

/** The outcomes a closed dispute is recorded with on its order (disputeClosedBatch). */
const DISPUTE_CLOSED = { lost: 'dispute_lost', won: 'dispute_won', closed: 'dispute_closed' } as const satisfies Record<DisputeResult, Outcome>
const CLOSED: readonly Outcome[] = Object.values(DISPUTE_CLOSED)

/**
 * True when the dispute `disputeId` (an sql value) is recorded closed: a `charge.dispute.closed` row about it, on an
 * order or matching none (never a wrong-mode or ignored one). Stripe promises no order of delivery, so a dispute's
 * `created` can come after its `closed`.
 */
const disputeClosed = (disputeId: SQL): SQL =>
  sql`exists (select 1 from stripe_events c where c.type = 'charge.dispute.closed' and c.object_id = ${disputeId} and c.outcome in (${sql.join([...CLOSED, 'no_order' as const].map((one) => sql`${one}`), sql`, `)}))`

/**
 * A dispute: a task on the order paid with its payment, once. The open task is the order's only mark of a dispute
 * (there is no column), so a dispute already recorded closed (its `closed` event came first) is `stale` and adds none.
 */
export function disputeBatch(event: EventRow, found: { paymentIntentId: string }, at: { ownerId: string | null; today: Day }): EventBatch {
  const order = { paymentIntentId: found.paymentIntentId }
  const outcome = sql`case when ${disputeClosed(sql`${event.objectId}`)} then 'stale' when o.id is null then 'no_order' else 'disputed' end`
  // With no order the two events of one dispute share no row to lock, only the title's lock, and each takes it after
  // recording itself. So a closing that commits between this batch's recording (`no_order`, not yet `stale`) and its
  // task would leave an open task for a closed dispute: the task's own statement asks again, behind the title's lock
  // (the closing has then committed, or has not begun to finish the task and will find this one).
  const stillOpen = sql` and not ${disputeClosed(sql`${event.objectId}`)}`
  return {
    statements: [lockPaidOrder(found.paymentIntentId), recordEvent(event, order, outcome), personTask(event.id, order, 'dispute', ['disputed'], at), titleLock(orphanDisputeTitle(found.paymentIntentId)), orphanDisputeTask(event.id, found.paymentIntentId, at, stillOpen)],
    recordAt: 1,
  }
}

/**
 * A dispute closed (charge.dispute.closed), on the order paid with its payment: recorded `dispute_lost`,
 * `dispute_won` or `dispute_closed` (`no_order` when no order holds the payment).
 * - The mark is cleared: the order's open "Stripe dispute" task is finished, whichever way it ended (there is
 *   nothing left to answer), unless the order has another dispute recorded and not closed.
 * - Lost: a task on the order, once while one is open, its notes naming what Stripe took back (disputeLostNotes:
 *   the only place the amount is kept; the order's money columns are not touched, a lost dispute is no refund).
 * - The open "dispute with no order" task of this payment is finished too (its `created` found no order). With no
 *   order still, a lost one raises its own task in no project.
 * Stripe may send it twice (the second is a duplicate) or before its `created` (disputeBatch then adds no task).
 */
export function disputeClosedBatch(event: EventRow, found: { disputeId: string; paymentIntentId: string; result: DisputeResult; amountCents: number | null }, at: { ownerId: string | null; today: Day }): EventBatch {
  const order = { paymentIntentId: found.paymentIntentId }
  const outcome = sql`case when o.id is null then 'no_order' else ${DISPUTE_CLOSED[found.result]}::varchar end`
  const lost = found.result === 'lost'
  const notes = disputeLostNotes(found.amountCents)
  const mark = personTitle('dispute')
  const clearMark = sql`
    update tasks t set completed_at = now(), updated_at = now()
    from orders o
    where o.stripe_payment_intent_id = ${found.paymentIntentId} and t.project_id = o.project_id and ${mark.titled} and t.completed_at is null
      and ${recordedAs(event.id, CLOSED)}
      and not exists (
        select 1 from stripe_events d
        where d.order_id = o.id and d.type = 'charge.dispute.created' and d.outcome = 'disputed' and d.object_id <> ${found.disputeId}
          and not ${disputeClosed(sql`d.object_id`)})`
  const lostTitle = personTitle('dispute_lost')
  const lostTask = sql`
    insert into tasks (id, title, owner_id, due_day, notes, project_id)
    select gen_random_uuid()::text, ${lostTitle.title}, ${at.ownerId}::varchar, ${at.today}::date, ${notes}::text, o.project_id
    from orders o
    where o.stripe_payment_intent_id = ${found.paymentIntentId} and ${recordedAs(event.id, ['dispute_lost'])}
      and not exists (select 1 from tasks t where t.project_id = o.project_id and ${lostTitle.titled} and t.completed_at is null)`
  const orphan = orphanDisputeTitle(found.paymentIntentId)
  const clearOrphan = sql`
    update tasks t set completed_at = now(), updated_at = now()
    where t.title = ${orphan} and t.project_id is null and t.completed_at is null and ${recordedAs(event.id, [...CLOSED, 'no_order'])}`
  const orphanLost = orphanDisputeLostTitle(found.paymentIntentId)
  const orphanLostTask = sql`
    insert into tasks (id, title, owner_id, due_day, notes, project_id)
    select gen_random_uuid()::text, ${orphanLost}, ${at.ownerId}::varchar, ${at.today}::date, ${notes}::text, null::varchar
    where ${recordedAs(event.id, ['no_order'])}
      and not exists (select 1 from tasks t where t.title = ${orphanLost} and t.completed_at is null)`
  return {
    statements: [
      lockPaidOrder(found.paymentIntentId),
      recordEvent(event, order, outcome),
      clearMark,
      ...(lost ? [lostTask] : []),
      titleLock(orphan),
      clearOrphan,
      ...(lost ? [titleLock(orphanLost), orphanLostTask] : []),
    ],
    recordAt: 1,
  }
}
