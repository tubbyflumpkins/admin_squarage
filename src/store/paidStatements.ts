import { sql, type SQL } from 'drizzle-orm'
import type { Day } from '@/kit/days'
import { orderDigitsOf, orderWrite, payOrder, projectNameOf } from '@/orders/statements'
import { lockLink, lockPayment, notRefundedAhead, personTask, recordedAs, refundAheadApplied, refundAheadCents, refundAheadOfSecond, titleLock, type EventBatch, type EventRow } from '@/payments/statements'
import { CHECKOUT_FLAGS, differs, taskEnd, unknownCheckoutTitle, unreadablePaymentTitle, unusableCheckoutTitle, type Flag, type OrderRecord, type PaidFacts } from './paidCheckout'
import type { CheckoutRow } from './checkoutRows'
import { frozenOrderTitle } from './freeze'

// The SQL of a website checkout's webhook events. Each event is one batch (the Neon HTTP driver has no
// interactive transaction), every statement "if absent", so Stripe sending an event twice, or the completed and
// the async-succeeded events of one payment at once, makes one order.
//
// A link's checkout also takes an advisory lock on the link's token FIRST (before its own row's lock, always in that
// order), so two checkouts of one link paid at the same moment take turns: the second decides its outcome after the
// first's order is committed, finds it, and is recorded `paid_twice` on the order that holds the link, never a second
// order and never an error on the unique `share_token`.
//
// The checkout's row is locked first (`for update`), then a guard checks the row is still as the handler read it
// (its `updated_at` marker: every writer of `checkouts` moves it): the checks were worked out in TypeScript from
// that read, and a row that changed since is no longer what they were worked out against. The guard fails the
// batch with Postgres' 22P02 (an integer cast of text: CHANGED below), which the handler answers by reading the
// row again. recordEvent's own division by zero (22012) still means "this event was recorded already".
// Then the event is recorded with its outcome worked out in SQL, behind the lock, and every statement after it
// writes only for the outcomes it acts on (recordedAs).

/** The Postgres code the guard fails the batch with when the row is not as it was read (invalid_text_representation). */
export const CHANGED = '22P02'

/** The outcomes that make an order. */
const PAYS = ['paid', 'paid_differs'] as const

export const lockCheckout = (checkoutId: string): SQL => sql`select c.id from checkouts c where c.id = ${checkoutId} for update`

/**
 * Fails the batch (CHANGED) unless the checkout's row is as it was read. The failing branch names a column, so
 * Postgres cannot fold it at plan time (a constant in a CASE branch is evaluated early, even when never reached).
 * `marker` null: the row was not there when read, and must not be now.
 */
export function rowUnchanged(checkoutId: string, marker: string | null): SQL {
  const unchanged = marker === null ? sql`c.id is null` : sql`c.updated_at::text = ${marker}`
  return sql`select (case when ${unchanged} then '1' else 'the checkout changed: ' || coalesce(c.id, '') end)::int as unchanged
    from (select 1) one left join checkouts c on c.id = ${checkoutId}`
}

/**
 * What a paid event comes to, from the row as it is behind the lock. `differs`: the checks found the money other than the
 * checkout asked for. A link's checkout (`byLink`) is also `already_paid` when the order that holds the link holds this
 * payment, and `paid_twice` when it holds another (an order made by hand, or by another checkout, of the same link).
 */
function paidOutcome(paymentIntentId: string, withFlags: boolean, byLink = false): SQL {
  if (byLink) {
    return sql`case
      when c.id is null then 'no_checkout'
      when exists (select 1 from orders o where (o.id = c.order_id or o.share_token = c.share_token) and o.stripe_payment_intent_id = ${paymentIntentId}) then 'already_paid'
      when exists (select 1 from orders o where o.id = c.order_id or o.share_token = c.share_token) then 'paid_twice'
      when ${withFlags}::boolean then 'paid_differs'
      else 'paid' end`
  }
  return sql`case
    when c.id is null then 'no_checkout'
    when exists (select 1 from orders o where o.id = c.order_id and o.stripe_payment_intent_id = ${paymentIntentId}) then 'already_paid'
    when exists (select 1 from orders o where o.id = c.order_id) then 'paid_twice'
    when ${withFlags}::boolean then 'paid_differs'
    else 'paid' end`
}

/**
 * The event's row, inserted only if it is not there, with the checkout's order id (the order may not exist yet)
 * and `outcome`. Answers `outcome`, and fails the batch (division by zero) when the row was there already.
 */
export function recordCheckoutEvent(event: EventRow, checkoutId: string, outcome: SQL, byLink = false): SQL {
  // A link's payment that finds the link held by another order is recorded on that order (the one the refund task names)
  const orderId = byLink ? sql`coalesce((select o.id from orders o where o.share_token = c.share_token limit 1), c.order_id)` : sql`c.order_id`
  return sql`
    with recorded as (
      insert into stripe_events (id, type, object_id, order_id, outcome)
      select ${event.id}, ${event.type}, ${event.objectId}, ${orderId}, ${outcome}::varchar
      from (select 1) one left join checkouts c on c.id = ${checkoutId}
      on conflict (id) do nothing
      returning outcome, order_id
    )
    select (select r.outcome from recorded r) as outcome, 1 / (select count(*)::int from recorded) as recorded`
}

const instant = (seconds: number) => sql`to_timestamp(${seconds}::double precision)`

/** What a paid checkout needs beyond the session and the row. */
export type PaidAt = { created: number; paidDay: Day; dueDay: Day; ownerId: string | null; today: Day }

/** A paid checkout's ids: minted per attempt (a failed batch writes nothing), one per frozen line and one for the email. */
export type PaidIds = { projectId: string; lineIds: string[]; emailId: string }

/**
 * A task for the owner in the order's project, once while one is open: `title` (SQL, from the order `o`), only
 * when the event was recorded with one of `outcomes`.
 */
function orderTask(event: EventRow, orderId: string, title: SQL, outcomes: readonly (typeof PAYS)[number][], at: Pick<PaidAt, 'ownerId' | 'today'>): SQL {
  return sql`
    insert into tasks (id, title, owner_id, due_day, project_id)
    select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, o.project_id
    from orders o
    where o.id = ${orderId} and ${recordedAs(event.id, outcomes)}
      and not exists (select 1 from tasks t where t.project_id = o.project_id and t.title = ${title} and t.completed_at is null)`
}

/**
 * A paid checkout, whole: the row locked and guarded, the event recorded with its outcome (`paid`, or
 * `paid_differs` when a check found the money other than the checkout asked for; `already_paid` or `paid_twice`
 * when the order exists), then, only for an outcome that pays, the project, the order (its number the
 * database's), its lines from the frozen ones (a line whose variant or product has been deleted since is
 * inserted with those ids null: the order is never lost to a missing catalog row), the order paid as `/pay`
 * pays one and its build tasks reconciled, the checkout completed, one queued confirmation email row (nothing is
 * sent here, ever), and a task per flag. The order holds Stripe's discount (`discount_cents`) and the code it came by
 * (`discount_code`: the text, else the promotion code's id), on the same insert: no statement was added for them. The payment's lock is taken first (lockPayment), and a refund of this
 * payment recorded before the order existed is on the order from its insert (`refunded_cents`: refundAheadCents,
 * refundAheadApplied), so an order is never made "paid in full" for money that went back. A payment of another intent than the order's: the existing refund task.
 * The answer's `number` is the order's, from the last statement.
 */
export function paidCheckoutBatch(
  event: EventRow,
  found: { row: CheckoutRow; marker: string },
  facts: PaidFacts,
  flags: readonly Flag[],
  order: OrderRecord,
  at: PaidAt,
  ids: PaidIds,
): EventBatch {
  const { row } = found
  const orderId = row.orderId!
  // A link's checkout (its token and option are on the row: the handler sends nothing else here)
  const link = row.kind === 'link' && row.shareToken !== null && row.shareOption !== null ? { token: row.shareToken, option: row.shareOption } : null
  const pays = recordedAs(event.id, PAYS)
  const payOutcomes = PAYS
  // Completed once paid, and, for a link, when its payment was a second one (it is paid, though it makes no order: the start call must say closed, and a refund of it must not wait for an order)
  const completes = link === null ? pays : recordedAs(event.id, [...PAYS, 'paid_twice'])
  // What was refunded of this payment before its order existed (a refund ahead of its order, payments/statements.ts): on the order from its first row, null when none waits
  const refundedAhead = refundAheadCents(facts.paymentIntentId)
  // The discount code the order shows, as a plain value (the code's text when admin made it, else the promotion code's id): it was
  // read before this batch (paidFulfil.ts), so no statement here names email_subscribers and a paid event never fails on that table.
  const discountCode = sql`${order.discountCode}::text`
  const orderInsert = link === null
    ? sql`
      insert into orders (id, source, customer_name, customer_email, delivery, address, channel, shipping_cents, tax_cents, discount_cents, discount_code, placed_day, project_id,
        status_token, checkout_id, customer_phone, ship_to, shipping_service, stripe_payment_intent_id, stripe_paid_cents, stripe_paid_at, refunded_cents)
      select ${orderId}, 'stripe', ${order.customerName}, ${order.customerEmail}, ${order.delivery}, ${order.address}, 'Website', ${order.shippingCents}::int, ${order.taxCents}::int, ${order.discountCents}::int, ${discountCode},
        ${at.paidDay}::date, ${ids.projectId}, c.status_token, c.id, ${order.customerPhone}::text, ${order.shipTo === null ? null : JSON.stringify(order.shipTo)}::jsonb,
        ${order.shippingService}::text, ${facts.paymentIntentId}, ${facts.totalCents}::int, ${instant(at.created)}, ${refundedAhead}
      from checkouts c
      where c.id = ${row.id} and ${pays} and not exists (select 1 from orders o where o.id = ${orderId})`
    : sql`
      insert into orders (id, source, customer_name, customer_email, delivery, address, channel, shipping_cents, tax_cents, discount_cents, discount_code, placed_day, project_id,
        status_token, checkout_id, customer_phone, ship_to, shipping_service, stripe_payment_intent_id, stripe_paid_cents, stripe_paid_at, refunded_cents, share_token, share_option)
      select ${orderId}, 'custom_link', ${order.customerName}, ${order.customerEmail}, ${order.delivery}, ${order.address}, 'Website', ${order.shippingCents}::int, ${order.taxCents}::int, ${order.discountCents}::int, ${discountCode},
        ${at.paidDay}::date, ${ids.projectId}, c.status_token, c.id, ${order.customerPhone}::text, ${order.shipTo === null ? null : JSON.stringify(order.shipTo)}::jsonb,
        ${order.shippingService}::text, ${facts.paymentIntentId}, ${facts.totalCents}::int, ${instant(at.created)}, ${refundedAhead}, c.share_token, c.share_option
      from checkouts c
      where c.id = ${row.id} and ${pays} and not exists (select 1 from orders o where o.id = ${orderId})`
  const statements: SQL[] = [
    // The payment's lock first, before the link's and the row's: a refund of this payment that found no order is then either finished or not begun
    lockPayment(facts.paymentIntentId),
    ...(link === null ? [] : [lockLink(link.token)]),
    lockCheckout(row.id),
    rowUnchanged(row.id, found.marker),
    recordCheckoutEvent(event, row.id, paidOutcome(facts.paymentIntentId, differs(flags), link !== null), link !== null),
    sql`insert into projects (id, name) select ${ids.projectId}, '' where ${pays} on conflict (id) do nothing`,
    orderInsert,
    sql`update projects set name = (select ${projectNameOf('o')} from orders o where o.id = ${orderId}) where id = ${ids.projectId} and ${pays}`,
    ...row.lines.map(
      (line, position) => sql`
        insert into order_items (id, order_id, position, title, collection, quantity, unit_cents, from_stock, product_id, variant_id)
        select ${ids.lineIds[position]}, o.id, ${position}::int, ${frozenOrderTitle(line)}, ${line.collection}, ${line.quantity}::int, ${line.unitCents}::int, ${line.fromStock}::boolean,
          (select p.id from catalog_products p where p.id = ${line.productId}::text), (select v.id from catalog_variants v where v.id = ${line.variantId}::text)
        from orders o
        where o.id = ${orderId} and ${pays}
          and not exists (select 1 from order_items i where i.id = ${ids.lineIds[position]})`,
    ),
    ...orderWrite(orderId, payOrder({ id: orderId, paidDay: at.paidDay, paidVia: 'stripe', dueDay: at.dueDay }, pays), at.ownerId),
    sql`
      update checkouts c set status = 'completed', completed_at = now(), stripe_payment_intent_id = ${facts.paymentIntentId},
        updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond')
      where c.id = ${row.id} and ${completes}`,
    // After a link's first payment its other open checkouts are ended (their Stripe sessions are expired after the batch, best effort;
    // the start call's "already paid" refusal is the real gate)
    ...(link === null
      ? []
      : [sql`
          update checkouts c set status = 'expired', updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond')
          where c.share_token = ${link.token} and c.kind = 'link' and c.id <> ${row.id} and c.status = 'open' and ${pays}`]),
    // A refund kept ahead of this order is on it from its insert: the order is told, the loose task finished, the kept row marked applied
    ...refundAheadApplied(event.id, orderId, facts.paymentIntentId, PAYS, at),
    // Queued even for an order made already refunded in full: the send refuses it then, and the row says why (buildOrderEmail)
    sql`
      insert into order_emails (id, order_id, kind, to_email, status)
      select ${ids.emailId}, o.id, 'confirmation', ${order.customerEmail}, 'queued'
      from orders o
      where o.id = ${orderId} and ${pays} and ${order.customerEmail}::text <> ''
      on conflict do nothing`,
    ...CHECKOUT_FLAGS.filter((flag) => flags.includes(flag)).map((flag) => orderTask(event, orderId, sql`'Order #' || ${orderDigitsOf('o')} || ${taskEnd(flag)}::text`, payOutcomes, at)),
    // The refund task of a second payment: on the order that holds the payment's checkout, or, for a link, the one that holds the link
    // (not when the refund kept ahead of this second payment covers it: nothing is left to refund), and that kept refund closed
    personTask(event.id, link === null ? { id: orderId } : { shareToken: link.token }, 'refund', ['paid_twice'], at, notRefundedAhead(facts.paymentIntentId, facts.totalCents)),
    ...refundAheadOfSecond(event.id, facts.paymentIntentId),
  ]
  const recordAt = link === null ? 3 : 4
  statements.push(
    link === null
      ? sql`select o.number from orders o where o.id = ${orderId}`
      : sql`select o.number from orders o where o.id = ${orderId} or o.share_token = ${link.token} order by (o.id = ${orderId}) desc limit 1`,
  )
  return { statements, recordAt, numberAt: statements.length - 1 }
}

/**
 * An owner task in no project, once while one is open: `title`, only when the event was recorded with `outcome`.
 * The title is locked first (titleLock) so two events for one payment cannot both find it absent.
 */
function ownerTask(eventId: string, outcome: 'no_checkout' | 'unreadable' | 'unreadable_checkout', title: string, at: { ownerId: string | null; today: Day }): SQL[] {
  return [
    titleLock(title),
    sql`
      insert into tasks (id, title, owner_id, due_day, project_id)
      select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, null::varchar
      where ${recordedAs(eventId, [outcome])}
        and not exists (select 1 from tasks t where t.title = ${title} and t.completed_at is null)`,
  ]
}

/**
 * An owner task in no project, outside any event's batch (the webhook's after-work: a discount code that could not
 * be switched off), once while a task of that title is open. Two statements for ONE transaction: the title is
 * locked first (titleLock, as ownerTask), so two events whose work fails in the same moment cannot both find it absent.
 */
export function looseOwnerTask(title: string, at: { ownerId: string | null; today: Day }): SQL[] {
  return [
    titleLock(title),
    sql`
      insert into tasks (id, title, owner_id, due_day, project_id)
      select gen_random_uuid()::text, ${title}, ${at.ownerId}::varchar, ${at.today}::date, null::varchar
      where not exists (select 1 from tasks t where t.title = ${title} and t.completed_at is null)`,
  ]
}

/**
 * A payment for a checkout that does not exist: the event recorded (`no_checkout`) and a task for the owner, once
 * while one is open, naming the payment by its last six characters and no project. The guard fails (CHANGED) if
 * the row has appeared since it was read.
 */
export function unknownCheckoutBatch(event: EventRow, checkoutId: string, paymentIntentId: string, at: { ownerId: string | null; today: Day }): EventBatch {
  return {
    statements: [rowUnchanged(checkoutId, null), recordCheckoutEvent(event, checkoutId, sql`'no_checkout'`), ...ownerTask(event.id, 'no_checkout', unknownCheckoutTitle(paymentIntentId), at)],
    recordAt: 1,
  }
}

/**
 * A payment for a checkout whose row cannot be used: unreadable, no order id, no lines, or a link's (the links
 * task replaces that seam). The event is recorded `unreadable_checkout` and the owner gets a task; nothing else is
 * written, and the webhook answers 200: a retry would find the same row.
 */
export function unusableCheckoutBatch(event: EventRow, checkoutId: string, paymentIntentId: string, at: { ownerId: string | null; today: Day }): EventBatch {
  return {
    statements: [lockCheckout(checkoutId), recordCheckoutEvent(event, checkoutId, sql`'unreadable_checkout'`), ...ownerTask(event.id, 'unreadable_checkout', unusableCheckoutTitle(paymentIntentId), at)],
    recordAt: 1,
  }
}

/**
 * A session that says it was paid (or whose payment status could not be read) whose core could not be read: recorded
 * `unreadable`, with a task naming the payment by the last six characters of its payment intent's id (`Payment`), else
 * of the session's (`Checkout session`), else (nothing readable) the event's.
 */
export function unreadablePaymentBatch(event: EventRow, checkoutId: string, reference: { kind: 'Payment' | 'Checkout session'; id: string } | null, at: { ownerId: string | null; today: Day }): EventBatch {
  const title = unreadablePaymentTitle(reference === null ? { kind: 'Event', id: event.id } : reference)
  return { statements: [lockCheckout(checkoutId), recordCheckoutEvent(event, checkoutId, sql`'unreadable'`), ...ownerTask(event.id, 'unreadable', title, at)], recordAt: 1 }
}

/**
 * A session of a checkout expired: the row goes to `expired` only while it is still open, the session is the
 * row's current one, and the row's own time is up (its `expires_at` is past, with five minutes of slack). The last
 * is what tells Stripe's clock from a replacement: the app expires a session itself to replace it, and the event
 * for that lands while the new one is still being kept, but a replacement renews the row's four hours first. An
 * old session's expiry, one after the checkout was paid, or an expiry for a row of no such session is `ignored`;
 * a checkout that does not exist `no_checkout`. Never touches an order.
 */
export function checkoutExpiredBatch(event: EventRow, found: { checkoutId: string; sessionId: string }): EventBatch {
  const closes = sql`c.status = 'open' and c.stripe_session_id = ${found.sessionId} and c.expires_at <= now() + interval '5 minutes'`
  const outcome = sql`case when c.id is null then 'no_checkout' when ${closes} then 'expired' else 'ignored' end`
  return {
    statements: [
      lockCheckout(found.checkoutId),
      recordCheckoutEvent(event, found.checkoutId, outcome),
      sql`
        update checkouts c set status = 'expired', updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond')
        where c.id = ${found.checkoutId} and ${closes} and ${recordedAs(event.id, ['expired'])}`,
    ],
    recordAt: 1,
  }
}
