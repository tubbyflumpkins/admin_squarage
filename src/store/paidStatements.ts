import { sql, type SQL } from 'drizzle-orm'
import type { Day } from '@/kit/days'
import { orderWrite, payOrder, projectNameOf } from '@/orders/statements'
import { personTask, recordedAs, titleLock, type EventBatch, type EventRow } from '@/payments/statements'
import { CHECKOUT_FLAGS, differs, taskEnd, unknownCheckoutTitle, unreadablePaymentTitle, unusableCheckoutTitle, type Flag, type OrderRecord, type PaidFacts } from './paidCheckout'
import type { CheckoutRow } from './checkoutRows'
import { frozenLineName } from './freeze'

// The SQL of a website checkout's webhook events. Each event is one batch (the Neon HTTP driver has no
// interactive transaction), every statement "if absent", so Stripe sending an event twice, or the completed and
// the async-succeeded events of one payment at once, makes one order.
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

/** What a paid event comes to, from the row as it is behind the lock. `differs`: the checks found the money other than the checkout asked for. */
function paidOutcome(paymentIntentId: string, withFlags: boolean): SQL {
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
export function recordCheckoutEvent(event: EventRow, checkoutId: string, outcome: SQL): SQL {
  return sql`
    with recorded as (
      insert into stripe_events (id, type, object_id, order_id, outcome)
      select ${event.id}, ${event.type}, ${event.objectId}, c.order_id, ${outcome}::varchar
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
 * sent here, ever), and a task per flag. A payment of another intent than the order's: the existing refund task.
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
  const pays = recordedAs(event.id, PAYS)
  const payOutcomes = PAYS
  const statements: SQL[] = [
    lockCheckout(row.id),
    rowUnchanged(row.id, found.marker),
    recordCheckoutEvent(event, row.id, paidOutcome(facts.paymentIntentId, differs(flags))),
    sql`insert into projects (id, name) select ${ids.projectId}, '' where ${pays} on conflict (id) do nothing`,
    sql`
      insert into orders (id, source, customer_name, customer_email, delivery, address, channel, shipping_cents, tax_cents, placed_day, project_id,
        status_token, checkout_id, customer_phone, ship_to, shipping_service, stripe_payment_intent_id, stripe_paid_cents, stripe_paid_at)
      select ${orderId}, 'stripe', ${order.customerName}, ${order.customerEmail}, ${order.delivery}, ${order.address}, 'Website', ${order.shippingCents}::int, ${order.taxCents}::int,
        ${at.paidDay}::date, ${ids.projectId}, c.status_token, c.id, ${order.customerPhone}::text, ${order.shipTo === null ? null : JSON.stringify(order.shipTo)}::jsonb,
        ${order.shippingService}::text, ${facts.paymentIntentId}, ${facts.totalCents}::int, ${instant(at.created)}
      from checkouts c
      where c.id = ${row.id} and ${pays} and not exists (select 1 from orders o where o.id = ${orderId})`,
    sql`update projects set name = (select ${projectNameOf('o')} from orders o where o.id = ${orderId}) where id = ${ids.projectId} and ${pays}`,
    ...row.lines.map(
      (line, position) => sql`
        insert into order_items (id, order_id, position, title, collection, quantity, unit_cents, from_stock, product_id, variant_id)
        select ${ids.lineIds[position]}, o.id, ${position}::int, ${frozenLineName(line)}, ${line.collection}, ${line.quantity}::int, ${line.unitCents}::int, ${line.fromStock}::boolean,
          (select p.id from catalog_products p where p.id = ${line.productId}::text), (select v.id from catalog_variants v where v.id = ${line.variantId}::text)
        from orders o
        where o.id = ${orderId} and ${pays}
          and not exists (select 1 from order_items i where i.id = ${ids.lineIds[position]})`,
    ),
    ...orderWrite(orderId, payOrder({ id: orderId, paidDay: at.paidDay, paidVia: 'stripe', dueDay: at.dueDay }, pays), at.ownerId),
    sql`
      update checkouts c set status = 'completed', completed_at = now(), stripe_payment_intent_id = ${facts.paymentIntentId},
        updated_at = greatest(clock_timestamp(), c.updated_at + interval '1 microsecond')
      where c.id = ${row.id} and ${pays}`,
    sql`
      insert into order_emails (id, order_id, kind, to_email, status)
      select ${ids.emailId}, o.id, 'confirmation', ${order.customerEmail}, 'queued'
      from orders o
      where o.id = ${orderId} and ${pays} and ${order.customerEmail}::text <> ''
      on conflict do nothing`,
    ...CHECKOUT_FLAGS.filter((flag) => flags.includes(flag)).map((flag) => orderTask(event, orderId, sql`'Order #' || o.number || ${taskEnd(flag)}::text`, payOutcomes, at)),
    personTask(event.id, { id: orderId }, 'refund', ['paid_twice'], at),
  ]
  const recordAt = 2
  statements.push(sql`select o.number from orders o where o.id = ${orderId}`)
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
 * A session that says it was paid whose core could not be read: recorded `unreadable`, with a task naming the
 * payment by the last six characters of the payment's id, else the session's, else (nothing readable) the event's.
 */
export function unreadablePaymentBatch(event: EventRow, checkoutId: string, reference: string | null, at: { ownerId: string | null; today: Day }): EventBatch {
  const title = unreadablePaymentTitle(reference === null ? { kind: 'Event', id: event.id } : { kind: 'Payment', id: reference })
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
