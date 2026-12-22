import { sql, type SQL } from 'drizzle-orm'
import { STUDIO_TIME_ZONE, type Day } from '@/kit/days'
import { newStatusToken } from '@/store/checkout'
import { MAX_ORDER_CENTS } from './money'
import type { Delivery, ItemState, OrderSource, OrderStep, PaidVia } from './order'
import { taskAfterState } from './rules'
import { STEPS_FOR } from './steps'

// The SQL of every order write that can change which lines have a build task. The Neon HTTP driver has no
// interactive transactions: a batch of statements is handed over at once. So nothing here is planned from a read
// taken before the batch. Each write is `orderWrite`: the order's row locked, the action's own guarded statement,
// then the build tasks reconciled from the rows as they are at that moment. The rule the reconcile writes is
// planBuildTasks (buildTasks.ts); the browser spec holds the two equal on a real database.

/**
 * The order's row, locked until the transaction ends: the first statement of every order write. Writes to one
 * order then run one after another, and each later statement (which sees what was committed before it began)
 * reads the order and its lines as the write before left them.
 */
export function lockOrder(orderId: string): SQL {
  return sql`select id from orders where id = ${orderId} for update`
}

/**
 * The row of the order whose line points at this task, locked until the transaction ends: the first statement
 * of a task-side write (the tasks' completeTask and reopenTask), which moves that line's state with the task.
 * It takes the same lock as lockOrder, first, so the two sides run one after another on one order, and neither
 * holds a line or a task while it waits for the order. A task no line points at finds no order and locks nothing.
 */
export function lockOrderOfTask(taskId: string): SQL {
  return sql`select o.id from orders o where o.id = (select line.order_id from order_items line where line.task_id = ${taskId}) for update`
}

/**
 * The row of the order a shipment belongs to, locked until the transaction ends: the first statement of a
 * shipping write that knows only its shipment (a purchase completed, the carrier's word, Mark delivered). The
 * same lock as lockOrder, first. A shipment that is gone finds no order and locks nothing.
 */
export function lockOrderOfShipment(shipmentId: string): SQL {
  return sql`select o.id from orders o where o.id = ${orderOfShipment(shipmentId)} for update`
}

/** The id of the order a shipment belongs to, as an expression (null when the shipment is gone). */
export const orderOfShipment = (shipmentId: string): SQL => sql`(select s.order_id from shipments s where s.id = ${shipmentId})`

/**
 * orderDigits, in SQL: the number of the order aliased `alias` as it is written, at least four digits ("0102"),
 * a longer one whole. THE one copy of the padding in SQL: a project's name, the webhook's to-dos for a person
 * (src/payments/statements.ts) and a paid checkout's (src/store/paidStatements.ts) all write the number with it,
 * so each reads as orderNumber writes it on a screen. A real database holds the two equal (the orders' e2e).
 */
export const orderDigitsOf = (alias: 'o' | 'saved'): SQL => sql.raw(digitsText(alias))
const digitsText = (alias: string) => `lpad(${alias}.number::text, greatest(4, length(${alias}.number::text)), '0')`

/**
 * An order's project's name from its row, aliased `alias`: "Order #0023 · Sarah K." (orderLabel, in SQL: change
 * both together). The one copy: createOrder and saveOrderDetails name the project with it, and so does the
 * sales carry-over (scripts/carryOverDatabase.ts).
 */
export const projectNameOf = (alias: 'o' | 'saved') =>
  sql.raw(`'Order #' || ${digitsText(alias)} || ' · ' || ${alias}.customer_name`)

/** A new order's own row and its project's, as createOrder and a labs link's order (addLinkToOrders) write them. */
export type NewOrderRow = {
  id: string
  projectId: string
  source: OrderSource
  customerName: string
  placedDay: Day
  customerEmail?: string
  shippingCents?: number
  /** The labs link the order is made from (orders_share_token_unique: one order per link). */
  shareToken?: string
  /** The order's receipt link (orders.status_token): made here when not given. */
  statusToken?: string
}

/**
 * A new order and its own project, three statements for one transaction: the project with an empty name, the
 * order (its number the database's), then the project named from the order's row (projectNameOf), so the
 * placeholder is never seen. The one copy: createOrder and addLinkToOrders send these. Every order gets its
 * receipt link as it is made (a new status token, the bearer of its page on the website: never logged).
 */
export function newOrderRows(order: NewOrderRow): [SQL, SQL, SQL] {
  return [
    sql`insert into projects (id, name) values (${order.projectId}, '')`,
    sql`
      insert into orders (id, source, customer_name, customer_email, shipping_cents, placed_day, project_id, share_token, status_token)
      values (${order.id}, ${order.source}, ${order.customerName}, ${order.customerEmail ?? ''}, ${order.shippingCents ?? 0}, ${order.placedDay},
        ${order.projectId}, ${order.shareToken ?? null}, ${order.statusToken ?? newStatusToken()})`,
    sql`update projects set name = (select ${projectNameOf('o')} from orders o where o.id = ${order.id}) where id = ${order.projectId}`,
  ]
}

/** buildTaskTitle, in SQL, from the line aliased `line`: change both together. */
export const buildTitleOf = (line: 'it' | 'saved') =>
  sql.raw(`case when ${line}.quantity = 1 then 'Build ' || ${line}.title else 'Build ' || ${line}.quantity || ' × ' || ${line}.title end`)

/**
 * Makes an order's build tasks what planBuildTasks says they should be, from the rows as they are. Two
 * statements, run behind the order's lock:
 * - every open build task goes whose line is from stock, or whose order is not paid, or cancelled (the line's
 *   task_id clears by its foreign key). A finished task never goes.
 * - every line to make that has no task (not from stock, to build or building, on a paid order that is not
 *   cancelled) is pointed at a new task, and the task is inserted only from a row that claim took: titled from
 *   the line as stored now, due on the order's due day, owned by `ownerId`, in the order's project. The line's
 *   foreign key to the task is checked when the statement ends, by when both rows are there.
 * Run again, it changes nothing.
 */
export function reconcileBuildTasks(orderId: string, ownerId: string | null): [SQL, SQL] {
  return [
    sql`
      delete from tasks t using order_items it, orders o
      where o.id = ${orderId} and it.order_id = o.id and t.id = it.task_id and t.completed_at is null
        and (it.from_stock or o.paid_day is null or o.cancelled_at is not null)
      returning t.id`,
    sql`
      with claimed as (
        update order_items it set task_id = gen_random_uuid()::text, updated_at = now()
        from orders o
        where o.id = ${orderId} and it.order_id = o.id
          and o.paid_day is not null and o.cancelled_at is null and o.due_day is not null
          and it.task_id is null and not it.from_stock and it.state in ('to_build', 'building')
        returning it.task_id, ${buildTitleOf('it')} as title, o.due_day, o.project_id
      ), made as (
        insert into tasks (id, title, owner_id, due_day, project_id)
        select task_id, title, ${ownerId}::varchar, due_day, project_id from claimed
        returning id
      )
      select count(*)::int as made from made`,
  ]
}

// ---------------------------------------------------------------------------------------------------------
// The order's step (steps.ts has the rules in TypeScript: change both together)

/** STEP_RANK, in SQL, of a step expression: nothing stored is placed. */
export const stepRankOf = (step: SQL): SQL =>
  sql`(case coalesce(${step}, 'placed') when 'placed' then 0 when 'in_production' then 1 when 'built' then 2 when 'shipped' then 3 when 'ready_for_pickup' then 3 else 4 end)`

/**
 * The rank of a stored step as its order's delivery reads it (stepOf, in SQL): a local delivery has no step
 * between built and delivered, so a `shipped` or `ready_for_pickup` left on one (its delivery was changed after)
 * is built. For the other two deliveries a step the delivery lacks reads as its own at the same rank.
 */
export const stepRankFor = (delivery: SQL, step: SQL): SQL => sql`(case when ${delivery} = 'local_delivery' and ${stepRankOf(step)} = 3 then 2 else ${stepRankOf(step)} end)`

/** The studio's today, in SQL, as 'YYYY-MM-DD' text. */
const STUDIO_TODAY = sql.raw(`to_char(now() at time zone '${STUDIO_TIME_ZONE}', 'YYYY-MM-DD')`)

/**
 * stepDaysAfter, in SQL: the stored days `old` after a move to `step` today. Earlier steps keep their day, later
 * ones lose it, the step itself keeps the day it had or takes today; placed keeps nothing.
 */
const daysAfter = (old: SQL, step: SQL): SQL => sql`(case when ${step} = 'placed' then '{}'::jsonb else
  (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(coalesce(${old}, '{}'::jsonb)) e where ${stepRankOf(sql`e.key`)} < ${stepRankOf(step)})
  || jsonb_build_object(${step}, coalesce(${old} ->> ${step}, ${STUDIO_TODAY})) end)`

/** lineStateFor, in SQL: the state the line `it` takes when its order is set to `step`. */
const lineTargetOf = (step: SQL): SQL =>
  sql`(case ${stepRankOf(step)} when 0 then case when it.from_stock then 'ready' else 'to_build' end when 1 then case when it.from_stock then 'ready' else 'building' end when 4 then 'delivered' else 'ready' end)`

/** The steps a delivery has, as a quoted SQL list (constants of this app, never a person's text). */
const stepList = (delivery: Delivery) => sql.raw(STEPS_FOR[delivery].map((step) => `'${step}'`).join(', '))

/**
 * Moves an order to a step, and its lines and their build tasks with it, in one statement: only an order that is
 * not cancelled, only when `to` (an expression over the order `o`; null moves nothing) is another step than the
 * one it has, and with `forwardOnly` only to a later one. The days follow (daysAfter). On a paid order every
 * line takes the state the step means (lineTargetOf), and its build task follows the line as it does on the
 * Schedule: finished when the line is ready or delivered, reopened (with the line's title and the order's due
 * day as they are now) when it is to build or building. An order not paid has no build tasks and its lines wait:
 * they follow the step when it is paid (payOrder). Answers the step, in one row, when the order moved.
 */
function moveStep(orderId: string | SQL, to: SQL, options: { when?: SQL; forwardOnly?: boolean } = {}): SQL {
  const target = lineTargetOf(sql`moved.step`)
  const forward = options.forwardOnly ? sql` and ${stepRankOf(sql`target.step`)} > ${stepRankOf(sql`o.step`)}` : sql``
  return sql`
    with target as (
      select o.id, (${to})::text as step from orders o where o.id = ${orderId} and o.cancelled_at is null and ${options.when ?? sql`true`}
    ), moved as (
      update orders o set step = target.step, step_days = ${daysAfter(sql`o.step_days`, sql`target.step`)}
      from target
      where o.id = target.id and target.step is not null and target.step <> coalesce(o.step, 'placed')${forward}
      returning o.id, o.step::text as step, o.due_day, o.paid_day is not null as paid
    ), lines as (
      update order_items it set state = ${target}, updated_at = now()
      from moved
      where it.order_id = moved.id and moved.paid and it.state <> ${target}
      returning it.task_id, it.state, ${buildTitleOf('it')} as title, moved.due_day
    ), ticked as (
      update tasks t set completed_at = now(), updated_at = now()
      from lines where t.id = lines.task_id and lines.state in ('ready', 'delivered') and t.completed_at is null
      returning t.id
    ), reopened as (
      update tasks t set completed_at = null, title = lines.title, due_day = lines.due_day, updated_at = now()
      from lines where t.id = lines.task_id and lines.state in ('to_build', 'building') and t.completed_at is not null
      returning t.id
    )
    select moved.step from moved`
}

/**
 * The step set by hand, forward or back, to any step the order's delivery has (stepProblem, in SQL). The write of
 * an orderWrite: the lines and their build tasks follow in this statement, the reconcile after it gives a line
 * set back to build the task it lacks. Answers the step when the order moved; nothing when it was there already,
 * is cancelled, is gone, or has no such step.
 */
export function setStep(orderId: string, step: OrderStep): SQL {
  const has = sql`(case o.delivery when 'shipping' then ${step}::text in (${stepList('shipping')}) when 'pickup' then ${step}::text in (${stepList('pickup')}) else ${step}::text in (${stepList('local_delivery')}) end)`
  return moveStep(orderId, sql`${step}`, { when: has })
}

/**
 * After a shipment was made, or a carrier's word moved one (a label bought, tracking added by hand, a delivery or a
 * pickup marked done, tracking refreshed): the order goes FORWARD to what its live shipments say, and never back.
 * Every live shipment arrived: delivered (picked up for a pickup). Else one is live: shipped (a pickup's is ready
 * for pickup; a local delivery has no such step and stays). One statement, for a batch that holds the order's lock.
 * `orderId` is the order's id, or an expression that finds it (orderOfShipment). A shipment being bought, voided
 * or released is not live, so an attempt that made no label moves nothing.
 */
export function stepAfterShipment(orderId: string | SQL): SQL {
  const live = sql`s.order_id = o.id and s.status not in ('buying', 'voided')`
  const to = sql`case
    when not exists (select 1 from shipments s where ${live}) then null
    when not exists (select 1 from shipments s where ${live} and s.delivered_at is null and s.status <> 'delivered') then case o.delivery when 'pickup' then 'picked_up' else 'delivered' end
    else case o.delivery when 'shipping' then 'shipped' when 'pickup' then 'ready_for_pickup' end end`
  return moveStep(orderId, to, { forwardOnly: true })
}

/**
 * After a shipment was taken back (a label voided, tracking removed, a delivery undone): an order that had
 * shipped or arrived and has no live shipment left is built again. One with a live shipment left, or one not yet
 * shipped, stays. One statement, for a batch that holds the order's lock.
 */
export function stepAfterUnshipment(orderId: string | SQL): SQL {
  return moveStep(orderId, sql`'built'`, { when: sql`${stepRankOf(sql`o.step`)} >= 3 and not exists (select 1 from shipments s where s.order_id = o.id and s.status not in ('buying', 'voided'))` })
}

/**
 * After "Undo delivered" (a shipment marked delivered by a wrong press goes back to what its carrier says: in
 * transit, returned, failure, or plain `shipped` when the carrier says nothing or the tracking was typed by
 * hand): an order that was handed over (delivered, picked up) and now has a live shipment that has not arrived is
 * out again: shipped (a pickup's is ready for pickup; a local delivery has no such step and is built). All four
 * of those statuses are "out": the customer's tracker has one step for a package that left and has not arrived,
 * and a package on its way back or stuck is still that (the shipment's own line says which). Its lines go back to
 * ready with it. Every live shipment still arrived (one of two undone and undone back, another tab), or an order
 * not handed over: it stays. Only this press sends it: a label voided or tracking removed never takes a
 * delivered order back while a shipment is left (stepAfterUnshipment). One statement, for a batch that holds the
 * order's lock.
 */
export function stepAfterUndelivered(orderId: string | SQL): SQL {
  const out = sql`exists (select 1 from shipments s where s.order_id = o.id and s.status not in ('buying', 'voided') and s.delivered_at is null and s.status <> 'delivered')`
  return moveStep(orderId, sql`case o.delivery when 'shipping' then 'shipped' when 'pickup' then 'ready_for_pickup' else 'built' end`, { when: sql`${stepRankOf(sql`o.step`)} = 4 and ${out}` })
}

/**
 * stepAfterLines, in SQL: while a paid order that is not cancelled has not shipped, its lines decide the step
 * (stepOfLines): handed over (delivered, or picked up) once EVERY line, from stock included, is delivered; else
 * its lines to make say placed while none is started, built once every one is ready, in production between. An
 * order with no line to make keeps its step until every line is delivered, and so does one shipped or later. `orderId` is the order's id, or
 * an expression that finds it (stepFollowsLinesOfTask). Run again, it changes nothing. It ends every
 * transaction that changes a line's state or which lines an order has (a line added, saved, removed or set on
 * the Schedule, a step set by hand, a build task ticked or reopened), behind the order's lock: a new writer of
 * order_items adds it, or the step and the lines drift apart.
 */
export function stepFollowsLines(orderId: string | SQL): SQL {
  const id = typeof orderId === 'string' ? sql`${orderId}` : orderId
  return sql`
    update orders o set step = said.step, step_days = ${daysAfter(sql`o.step_days`, sql`said.step`)}
    from (
      select (case
        when bool_and(it.state = 'delivered') then (select case ord.delivery when 'pickup' then 'picked_up' else 'delivered' end from orders ord where ord.id = ${id})
        when count(*) filter (where not it.from_stock) = 0 then null
        when bool_and(it.state in ('ready', 'delivered')) filter (where not it.from_stock) then 'built'
        when bool_or(it.state <> 'to_build') filter (where not it.from_stock) then 'in_production'
        else 'placed' end)::text as step
      from order_items it where it.order_id = ${id}
      having count(*) > 0
    ) said
    where o.id = ${id} and o.paid_day is not null and o.cancelled_at is null
      and ${stepRankFor(sql`o.delivery`, sql`o.step`)} <= 2 and said.step is not null and said.step <> coalesce(o.step, 'placed')
    returning o.step`
}

/** stepFollowsLines for the order whose line points at this task: the last statement of a build task's tick or reopen (the tasks' actions). A task no line points at finds no order. */
export function stepFollowsLinesOfTask(taskId: string): SQL {
  return stepFollowsLines(sql`(select line.order_id from order_items line where line.task_id = ${taskId})`)
}

/**
 * One order write, whole: the lock, the write, the reconcile. A write that closed the order's open Stripe
 * session first carries `guard` (sessionGuard, src/payments/statements.ts) right after the lock. The write's
 * answer follows the lock and the guard. A write that changes a line's state, or which lines there are, is
 * followed by stepFollowsLines (the orders' actions hand it to writeOrder as `after`): the reconcile does not
 * move the step.
 */
export function orderWrite(orderId: string, write: SQL, ownerId: string | null, guard: readonly SQL[] = []): SQL[] {
  return [lockOrder(orderId), ...guard, write, ...reconcileBuildTasks(orderId, ownerId)]
}

/** The lines of the order `o` added up, as a bigint, leaving out the line `except` when given. */
export function linesOf(except?: string): SQL {
  const leaveOut = except === undefined ? sql`` : sql` and i.id <> ${except}`
  return sql`(select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id${leaveOut})`
}

/**
 * Marks an order paid: only while it is not paid, not cancelled and has a line. A bank payment clearing is
 * cleared with it (paid by hand anyway, the order then never reads clearing again; the payment stays recorded,
 * so its success lands as a stray payment). A line from stock still to build or being built becomes ready, only
 * on the order this statement paid; and when the order was moved past placed while it was not paid, every line
 * takes the state its step means (lineTargetOf), so no build task is made for work already done. Answers `paid`: 1 when this call
 * paid it, 0 when it took nothing (a second press, another tab). The build tasks are the reconcile's.
 * The lines' rule is lineStateWhenPaid (steps.ts) in SQL: change both together (the Orders list reads it to know
 * whether a payment could be taken back; the browser spec holds the two equal).
 * `onlyIf`, a condition of the caller's added to the WHERE: the Stripe webhook's, that its event was recorded
 * as one that pays (src/payments/statements.ts). Marking paid by hand has none.
 */
export function payOrder(order: { id: string; paidDay: Day; paidVia: PaidVia; dueDay: Day }, onlyIf?: SQL): SQL {
  const also = onlyIf ? sql` and ${onlyIf}` : sql``
  return sql`
    with paid as (
      update orders o set paid_day = ${order.paidDay}, paid_via = ${order.paidVia}, due_day = ${order.dueDay}, payment_pending_at = null, updated_at = now()
      where o.id = ${order.id} and o.paid_day is null and o.cancelled_at is null
        and exists (select 1 from order_items i where i.order_id = o.id)${also}
      returning o.id, o.step::text as step
    ), stocked as (
      update order_items it set state = ${lineTargetOf(sql`paid.step`)}, updated_at = now()
      from paid
      where it.order_id = paid.id and it.state <> ${lineTargetOf(sql`paid.step`)}
        and (${stepRankOf(sql`paid.step`)} > 0 or (it.from_stock and it.state in ('to_build', 'building')))
      returning it.id
    )
    select count(*)::int as paid from paid`
}

/** The customer's fields of an order as an action read them, before it decided what to write. `shipTo` is `ship_to::text`. */
export type DetailsRead = { customerName: string; customerEmail: string; customerPhone: string; delivery: string; channel: string; address: string; shipTo: string | null; cancelled: boolean }

/**
 * Fails the transaction it is in (a division by zero, on purpose, as the session's guard does: sessionUnchanged,
 * src/payments/statements.ts) when the order's customer fields are no longer what the action read. The Customer
 * save decides from that read what to write (whether the address moved, whether a Stripe session must be
 * closed), and its form holds every field, so a row that changed in between (another tab, the label's address
 * change) must stop the whole save: it would put old values back. The order's row is locked before this, so it
 * cannot change after. An order that is gone has no row: this passes, and the save after it finds nothing.
 */
export function detailsAsRead(orderId: string, read: DetailsRead): SQL {
  return sql`
    select 1 / (case when
      (o.customer_name, o.customer_email, coalesce(o.customer_phone, ''), o.delivery::text, o.channel, o.address, o.ship_to::text, o.cancelled_at is not null)
      is not distinct from
      (${read.customerName}::text, ${read.customerEmail}::text, ${read.customerPhone}::text, ${read.delivery}::text, ${read.channel}::text, ${read.address}::text, ${read.shipTo}::text, ${read.cancelled}::boolean)
      then 1 else 0 end) as as_read
    from orders o where o.id = ${orderId}`
}

/**
 * The order has no shipment row at all. ANY status counts as one: a label being bought, a live one, and one
 * voided or released, which is still the record of money that went to Shippo (and of a refund asked). An order
 * with one is never marked not paid and never deleted: it is cancelled, and keeps its record.
 */
export const noShipments = (orderId: SQL): SQL => sql`not exists (select 1 from shipments s where s.order_id = ${orderId})`

/**
 * Not paid after all: clears the paid day, how and the due day, only while nothing has started (unpayProblem,
 * in SQL: change both together) and Stripe holds none of the order's money (stripeHolds, src/payments/rules.ts:
 * all it took refunded). The Stripe columns stay: a late event of a payment refunded in full must still find it
 * (`already_paid`), and a new payment replaces them whole (src/payments/statements.ts). Never an order that has
 * a shipment row, whatever its status (noShipments): not paid, it could be deleted, and its shipments would go
 * with it. Returns the order's id when it took.
 */
export function unpayOrder(orderId: string): SQL {
  return sql`
    update orders o set paid_day = null, paid_via = null, due_day = null, updated_at = now()
    where o.id = ${orderId} and o.paid_day is not null and o.cancelled_at is null
      and coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0)
      and ${noShipments(sql`o.id`)}
      and not exists (
        select 1 from order_items it left join tasks t on t.id = it.task_id
        where it.order_id = o.id
          and (not (it.state = 'to_build' or (it.from_stock and it.state = 'ready')) or t.completed_at is not null)
      )
    returning o.id`
}

/**
 * Whether the order holds a Stripe payment that has taken nothing yet: its payment id is set and nothing was taken
 * on it (a bank payment clearing, or one someone stopped waiting for). Read as Order.stripePaymentWaiting, so the
 * id itself never reaches a page, and held in deleteOrderRows' WHERE. Unqualified columns of `orders`.
 */
export const stripePaymentWaiting = sql<boolean>`(stripe_payment_intent_id is not null and stripe_paid_cents is null)`

/**
 * Deletes an order that is not paid (its lines cascade), then its project (its tasks and links cascade) only
 * if no order points at it. Not while Stripe holds a payment for it: a bank payment clearing, a payment that has
 * taken nothing yet (one someone stopped waiting for), or money taken and not all refunded (stripeKeepsOrder,
 * src/payments/rules.ts: change both together), or its record would go and the payment match no order. And
 * never an order that has a shipment row (noShipments): `shipments.order_id` cascades, so the record of a label
 * (money spent at Shippo, live there until it is voided) would go with the order.
 * The first answers the order's id when it went.
 */
export function deleteOrderRows(orderId: string, projectId: string): [SQL, SQL] {
  return [
    sql`delete from orders where id = ${orderId} and paid_day is null and payment_pending_at is null
      and not ${stripePaymentWaiting}
      and coalesce(stripe_paid_cents, 0) <= coalesce(refunded_cents, 0)
      and ${noShipments(sql`orders.id`)} returning id`,
    sql`delete from projects where id = ${projectId} and not exists (select 1 from orders o where o.project_id = ${projectId})`,
  ]
}

/** Cancels an order, once. Returns its id when this call cancelled it. */
export function cancelOrderRow(orderId: string): SQL {
  return sql`update orders set cancelled_at = now(), updated_at = now() where id = ${orderId} and cancelled_at is null returning id`
}

/**
 * The due day of a paid order that is not cancelled, never before the day it was paid. Every open build task
 * of the order moves to it in the same statement; a finished one keeps its day. Answers `saved`: 1 when it took.
 */
export function setDueDay(orderId: string, dueDay: Day): SQL {
  return sql`
    with due as (
      update orders set due_day = ${dueDay}, updated_at = now()
      where id = ${orderId} and paid_day is not null and cancelled_at is null and paid_day <= ${dueDay}::date
      returning id
    ), moved as (
      update tasks t set due_day = ${dueDay}, updated_at = now()
      from order_items it, due
      where it.order_id = due.id and t.id = it.task_id and t.completed_at is null
      returning t.id
    )
    select count(*)::int as saved from due`
}

/**
 * A line's state, set from the Schedule: only on a paid order that is not cancelled, and never to build or
 * building on a line from stock (stateProblem, in SQL: change both together). Its build task follows in the same
 * statement (taskAfterState): an open one is finished when the line is ready or delivered, a finished one
 * reopened when it is to build or building. So the reconcile after it finds the line has its task and makes no
 * second; a line with no task just changes state, and gets one from the reconcile if it now has to be made.
 * A reopened task takes the line's title and the order's due day as they are now: a finished task keeps its
 * own when either changes, so reopened as it was it could name the wrong thing or the wrong day.
 * Answers `moved`: 1 when it took.
 */
export function setLineState(itemId: string, state: ItemState): SQL {
  const tick =
    taskAfterState(state) === 'done'
      ? sql`update tasks t set completed_at = now(), updated_at = now() from moved where t.id = moved.task_id and t.completed_at is null returning t.id`
      : sql`
          update tasks t set completed_at = null, title = moved.title, due_day = moved.due_day, updated_at = now()
          from moved where t.id = moved.task_id and t.completed_at is not null returning t.id`
  return sql`
    with moved as (
      update order_items it set state = ${state}, updated_at = now()
      from orders o
      where it.id = ${itemId} and o.id = it.order_id
        and o.paid_day is not null and o.cancelled_at is null
        and (not it.from_stock or ${state}::text in ('ready', 'delivered'))
      returning it.task_id, ${buildTitleOf('it')} as title, o.due_day
    ), ticked as (
      ${tick}
    )
    select count(*)::int as moved from moved`
}

/**
 * lineTitle (src/catalog/rules.ts), in SQL: the product's title, then the variant's option values joined by
 * ` / ` after a comma, or the bare title with none. Change both together: the browser spec holds them equal.
 */
export function lineTitleOf(title: SQL, values: SQL): SQL {
  return sql`(${title} || coalesce(', ' || (
    select string_agg(e.value, ' / ' order by e.n) from jsonb_array_elements_text(${values}) with ordinality as e(value, n)
  ), ''))`
}

/** A line typed by hand: its title and price each. */
export type TypedLine = { id: string; orderId: string; title: string; unitCents: number }
/** A line picked from the products: everything it has comes from the variant and its product. */
export type PickedLine = { id: string; orderId: string; variantId: string }

/**
 * A new line, last, one of it, only while the order's total stays within what an order can hold. Typed, it
 * has the title and price given. Picked from a variant, it copies from the variant and its product as they are
 * now: the title (lineTitleOf), the product's collection's title or '' with none, the variant's price, and both
 * pointers, taken from the one variant row so they cannot disagree. A variant (or its product) that is gone
 * inserts nothing; the rows read are held (`for key share`) so neither can go between the read and the insert,
 * the product first and then the variant, the order every catalog writer takes them in (so a variant removed
 * meanwhile is waited for while holding nothing of it, and reads as gone).
 * From then on the line is its own: nothing changes it when the product does. Returns its id when added.
 */
export function addLine(line: TypedLine | PickedLine): SQL {
  const position = sql`(select coalesce(max(i.position), -1) + 1 from order_items i where i.order_id = o.id)`
  if ('variantId' in line) {
    return sql`
      insert into order_items (id, order_id, position, title, collection, unit_cents, product_id, variant_id)
      select ${line.id}, o.id, ${position}, ${lineTitleOf(sql`p.title`, sql`v.option_values`)}, coalesce(c.title, ''), v.price_cents, v.product_id, v.id
      from orders o, catalog_variants v
        join catalog_products p on p.id = v.product_id
        left join catalog_collections c on c.id = p.collection_id
      where o.id = ${line.orderId} and v.id = ${line.variantId}
        and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} + v.price_cents::bigint <= ${MAX_ORDER_CENTS}
      for key share of p, v
      returning id`
  }
  return sql`
    insert into order_items (id, order_id, position, title, unit_cents)
    select ${line.id}, o.id, ${position}, ${line.title}, ${line.unitCents}
    from orders o
    where o.id = ${line.orderId}
      and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} + ${line.unitCents}::bigint <= ${MAX_ORDER_CENTS}
    returning id`
}

/**
 * Everything a line has, only while the order's total stays within what an order can hold. Its state follows
 * From stock, from the stored row (stateAfterStock, in SQL: change both together). Its open build task is
 * retitled when the title or quantity it had stored differs from the one saved: decided here, from the row as
 * it is, so a second tab or a build task made a moment ago cannot leave the two disagreeing. Returns the
 * line's id when saved.
 */
export function saveLine(line: { id: string; title: string; collection: string; quantity: number; unitCents: number; fromStock: boolean }): SQL {
  return sql`
    with before as (
      select b.title, b.quantity from order_items b where b.id = ${line.id}
    ), saved as (
      update order_items it set title = ${line.title}, collection = ${line.collection}, quantity = ${line.quantity},
        unit_cents = ${line.unitCents}, from_stock = ${line.fromStock},
        state = case
          when ${line.fromStock}::boolean and not it.from_stock and it.state in ('to_build', 'building') then 'ready'
          when not ${line.fromStock}::boolean and it.from_stock and it.state = 'ready'
            and not exists (select 1 from tasks t where t.id = it.task_id and t.completed_at is not null) then 'to_build'
          else it.state end,
        updated_at = now()
      from orders o
      where it.id = ${line.id} and o.id = it.order_id
        and o.shipping_cents::bigint + o.tax_cents + ${linesOf(line.id)} + ${line.quantity}::bigint * ${line.unitCents} <= ${MAX_ORDER_CENTS}
      returning it.id, it.task_id, it.title, it.quantity
    ), retitled as (
      update tasks t set title = ${buildTitleOf('saved')}, updated_at = now()
      from saved, before
      where t.id = saved.task_id and t.completed_at is null
        and (before.title <> saved.title or before.quantity <> saved.quantity)
      returning t.id
    )
    select id from saved`
}

/** A line of the receipt as its one form hands it over: a stored line (`isNew` false) with everything it now has, or a new one. */
export type ReceiptLine = {
  id: string
  isNew: boolean
  /** A new line picked from the products: the variant it points at (and its product), while the variant is still there. */
  variantId: string | null
  title: string
  collection: string
  quantity: number
  unitCents: number
  fromStock: boolean
}

/** What the receipt's form opened with: each stored line it showed, shipping, tax, and whether the order was paid. */
export type ReceiptOpened = {
  lines: readonly { id: string; title: string; collection: string; quantity: number; unitCents: number; fromStock: boolean }[]
  shippingCents: number
  taxCents: number
  paid: boolean
}

/**
 * The whole receipt, saved at once: every line listed takes what it now has, the lines in `removed` go, the new
 * ones are added last in the order given, and shipping and tax are set. One statement, so it takes all of it or
 * none. It takes nothing when a listed stored line is not this order's any more (`missing`: removed in another
 * tab), when the order is not what the form opened with (`changed`: a line the form showed now holds another
 * title, collection, quantity, price or From stock; or shipping, tax, or whether it is paid differ from
 * `opened`. The form holds every field, so saving it would put the old values back over a change made in another
 * tab, or over the tax a payment set, without a word), when the total would pass what an order can hold
 * (`over`), or when it would leave a paid order with no line (`last`); a line of the order that is neither
 * listed nor removed (added in another tab) stays and is counted. A line's `updated_at` is not the version: a
 * state set on the Schedule and a build task ticked change it, and neither is the receipt's. Each line's own rules are saveLine's and removeLine's, from the stored rows (change them together):
 * a line's state follows From stock (stateAfterStock), its open build task is retitled when its title or
 * quantity changed, and a removed line's open build task goes with it. A new line is to build, or ready when it
 * is from stock; picked from a variant it points at it and its product, and at nothing when the variant is gone
 * (its title, collection and price are the form's, never read again from the product). A line that did not
 * change is not written. Answers one row for an order that is there: `saved` 1 when it took, else which of
 * `missing`, `changed`, `over`, `last` stopped it.
 */
export function saveReceipt(receipt: { orderId: string; lines: readonly ReceiptLine[]; removed: readonly string[]; shippingCents: number; taxCents: number; opened: ReceiptOpened }): SQL {
  const removed = sql`(select jsonb_array_elements_text(${JSON.stringify(receipt.removed)}::jsonb))`
  const { opened } = receipt
  return sql`
    with opened as (
      select e.line ->> 'id' as id, e.line ->> 'title' as title, e.line ->> 'collection' as collection, (e.line ->> 'quantity')::int as quantity,
        (e.line ->> 'unitCents')::int as unit_cents, (e.line ->> 'fromStock')::boolean as from_stock
      from jsonb_array_elements(${JSON.stringify(opened.lines)}::jsonb) as e(line)
    ), input as (
      select e.n, e.line ->> 'id' as id, (e.line ->> 'isNew')::boolean as is_new, e.line ->> 'variantId' as variant_id,
        e.line ->> 'title' as title, e.line ->> 'collection' as collection, (e.line ->> 'quantity')::int as quantity,
        (e.line ->> 'unitCents')::int as unit_cents, (e.line ->> 'fromStock')::boolean as from_stock
      from jsonb_array_elements(${JSON.stringify(receipt.lines)}::jsonb) with ordinality as e(line, n)
    ), facts as (
      select o.id, o.paid_day,
        (select count(*) from input i where not i.is_new
          and not exists (select 1 from order_items it where it.id = i.id and it.order_id = o.id and it.id not in ${removed}))::int as missing,
        (select count(*) from opened w join order_items it on it.id = w.id and it.order_id = o.id
          where (it.title, it.collection, it.quantity, it.unit_cents, it.from_stock) is distinct from (w.title, w.collection, w.quantity, w.unit_cents, w.from_stock))::int
          + (o.shipping_cents <> ${opened.shippingCents}::int)::int + (o.tax_cents <> ${opened.taxCents}::int)::int
          + ((o.paid_day is not null) <> ${opened.paid}::boolean)::int as changed,
        (select count(*) from order_items it where it.order_id = o.id and it.id not in ${removed})::int
          + (select count(*) from input i where i.is_new)::int as lines_after,
        ${receipt.shippingCents}::bigint + ${receipt.taxCents}::bigint
          + (select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from input i)
          + (select coalesce(sum(it.quantity::bigint * it.unit_cents), 0) from order_items it
              where it.order_id = o.id and it.id not in ${removed} and not exists (select 1 from input i where i.id = it.id)) as total
      from orders o where o.id = ${receipt.orderId}
    ), ok as (
      select id from facts where missing = 0 and changed = 0 and total <= ${MAX_ORDER_CENTS} and (paid_day is null or lines_after > 0)
    ), before as (
      select b.id, b.title, b.quantity from order_items b, ok where b.order_id = ok.id
    ), gone as (
      delete from order_items it using ok where it.order_id = ok.id and it.id in ${removed}
      returning it.task_id
    ), dropped as (
      delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null
      returning t.id
    ), saved as (
      update order_items it set title = i.title, collection = i.collection, quantity = i.quantity, unit_cents = i.unit_cents, from_stock = i.from_stock,
        state = case
          when i.from_stock and not it.from_stock and it.state in ('to_build', 'building') then 'ready'
          when not i.from_stock and it.from_stock and it.state = 'ready'
            and not exists (select 1 from tasks t where t.id = it.task_id and t.completed_at is not null) then 'to_build'
          else it.state end,
        updated_at = now()
      from input i, ok
      where not i.is_new and it.id = i.id and it.order_id = ok.id
        and (it.title, it.collection, it.quantity, it.unit_cents, it.from_stock) is distinct from (i.title, i.collection, i.quantity, i.unit_cents, i.from_stock)
      returning it.id, it.task_id, it.title, it.quantity
    ), retitled as (
      update tasks t set title = ${buildTitleOf('saved')}, updated_at = now()
      from saved join before on before.id = saved.id
      where t.id = saved.task_id and t.completed_at is null
        and (before.title <> saved.title or before.quantity <> saved.quantity)
      returning t.id
    ), added as (
      insert into order_items (id, order_id, position, title, collection, quantity, unit_cents, from_stock, state, product_id, variant_id)
      select i.id, ok.id, (select coalesce(max(x.position), -1) from order_items x where x.order_id = ok.id) + (row_number() over (order by i.n))::int,
        i.title, i.collection, i.quantity, i.unit_cents, i.from_stock, case when i.from_stock then 'ready' else 'to_build' end, v.product_id, v.id
      from input i cross join ok left join catalog_variants v on v.id = i.variant_id
      where i.is_new
      returning id
    ), money as (
      update orders o set shipping_cents = ${receipt.shippingCents}, tax_cents = ${receipt.taxCents}, updated_at = now()
      from ok where o.id = ok.id
      returning o.id
    )
    select (select count(*) from money)::int as saved, f.missing, f.changed, f.total > ${MAX_ORDER_CENTS} as over, (f.paid_day is not null and f.lines_after = 0) as last
    from facts f`
}

/**
 * Removes a line, and its open build task with it (a finished one stays, in the order's to-dos). A paid order
 * keeps at least one line: the count is in the delete itself. Answers `gone`: 1 when the line went.
 */
export function removeLine(itemId: string): SQL {
  return sql`
    with gone as (
      delete from order_items it using orders o
      where it.id = ${itemId} and o.id = it.order_id
        and (o.paid_day is null or (select count(*) from order_items x where x.order_id = o.id) > 1)
      returning it.task_id
    ), dropped as (
      delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null
      returning t.id
    )
    select count(*)::int as gone from gone`
}
