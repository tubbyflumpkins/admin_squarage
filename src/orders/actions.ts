'use server'

import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { orderItems, orders, projects } from '@/db/schema'
import { compareDays, isDay, todayInStudio } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { getBuildOwnerId, getLeadTimeDays } from '@/settings/queries'
import { claimBuildTasks, lockOrder, markPaid, removeBuildTasks, type Claim } from './buildStatements'
import { buildTaskTitle, planBuildTasks, type BuildItem } from './buildTasks'
import { MAX_ORDER_CENTS } from './money'
import { DELIVERIES } from './order'
import { getBuildOrder, type BuildOrder } from './queries'
import { HAND_PAID_VIAS, dueDayFor, stateAfterStock, unpayProblem } from './rules'

// Every action here is the orders section's (admin only). An order owns its project from the moment it is
// made: the project's name is always `Order <number> · <customer name>`, written here in SQL because the
// number is the database's (an identity), and rewritten in the same statement when the name changes.
//
// Paying, and the build tasks (the rule is planBuildTasks, in buildTasks.ts): a paid order that is not cancelled
// has one build task for each line to make. Every action that can change that reads the order, plans, and writes
// its own change and the plan in one transaction that starts by locking the order's row (inOrderTransaction).
// Each statement checks again what the plan read (buildStatements.ts).

const TOO_MUCH = 'That is more than an order can hold.'
const GONE = 'That order is gone.'
const LINE_GONE = 'That line is gone.'
const PAID = 'A paid order cannot be deleted. Cancel it instead.'
const CANCELLED = 'This order is cancelled.'
const ALREADY_PAID = 'This order is already paid.'
const NOT_PAID = 'This order is not paid yet.'
const NO_ITEMS = 'Add an item first.'
const LAST_ITEM = 'A paid order keeps at least one item.'
const SAVE_FAILED = 'That did not save. Try again.'

const id = z.string().min(1).max(255)
const customerName = z
  .string({ error: 'Write a name.' })
  .trim()
  .min(1, 'Write a name.')
  .max(200, 'Keep the name under 200 characters.')
const customerEmail = z
  .string()
  .trim()
  .max(320, 'Keep the email under 320 characters.')
  .refine((text) => text === '' || z.email().safeParse(text).success, 'Use an email address like name@example.com.')
const title = z.string({ error: 'Write the item.' }).trim().min(1, 'Write the item.').max(300, 'Keep the item under 300 characters.')
const unitCents = z
  .number({ error: 'Enter a price.' })
  .int('Enter a price in cents.')
  .min(0, 'Enter a price of zero or more.')
  .max(MAX_ORDER_CENTS, TOO_MUCH)
const amount = z
  .number({ error: 'Enter an amount.' })
  .int('Enter an amount in cents.')
  .min(0, 'Enter an amount of zero or more.')
  .max(MAX_ORDER_CENTS, TOO_MUCH)
const QUANTITY = 'Use a whole number from 1 to 999.'

const createSchema = z.object({ customerName })
const detailsSchema = z.object({
  id,
  customerName,
  customerEmail,
  delivery: z.enum(DELIVERIES, { error: 'Pick shipping, local delivery or pickup.' }),
  address: z.string().trim().max(2000, 'Keep the address under 2,000 characters.'),
  channel: z.string().trim().max(100, 'Keep this under 100 characters.'),
})
const moneySchema = z.object({ id, shippingCents: amount, taxCents: amount })
const addItemSchema = z.object({ orderId: id, title, unitCents })
const updateItemSchema = z.object({
  id,
  title,
  collection: z.string().trim().max(100, 'Keep the collection under 100 characters.'),
  quantity: z.number({ error: QUANTITY }).int(QUANTITY).min(1, QUANTITY).max(999, QUANTITY),
  unitCents,
  fromStock: z.boolean({ error: 'Say whether it is from stock.' }),
})
const byId = z.object({ id })
const paidSchema = z.object({
  id,
  paidDay: z
    .string({ error: 'Pick a day.' })
    .refine(isDay, 'Pick a real day.')
    .refine((day) => !isDay(day) || compareDays(day, todayInStudio()) <= 0, 'Pick today or a day before it.'),
  paidVia: z.enum(HAND_PAID_VIAS, { error: 'Pick how it was paid.' }),
})
const dueSchema = z.object({ id, dueDay: z.string({ error: 'Pick a day.' }).refine(isDay, 'Pick a real day.') })

function database() {
  if (!db) throw new Error('No database: the order cannot be saved.')
  return db
}

/** An order's project's name from its row, aliased `alias`: "Order 23 · Sarah K." (orderLabel, in SQL). */
const projectNameOf = (alias: 'o' | 'saved') => sql.raw(`'Order ' || ${alias}.number || ' · ' || ${alias}.customer_name`)

/** The lines of the order `o` added up, as a bigint, leaving out the line `except` when given. */
function linesOf(except?: string) {
  const leaveOut = except === undefined ? sql`` : sql` and i.id <> ${except}`
  return sql`(select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id${leaveOut})`
}

type Rows = { rows: Record<string, unknown>[] }

/**
 * One transaction on one order: its row locked first, then these statements in order. Hands back each
 * statement's answer (the lock's left out).
 */
async function inOrderTransaction(orderId: string, statements: readonly SQL[]): Promise<Rows[]> {
  const store = database()
  const [, ...answers] = await store.batch([store.execute(lockOrder(orderId)), ...statements.map((statement) => store.execute(statement))])
  return answers
}

/** The plan's tasks to make, each with the id it will have and its line as it was read (the claim checks both). */
function claimsOf(create: readonly { itemId: string; title: string; dueDay: string }[], items: readonly BuildItem[]): Claim[] {
  return create.flatMap((task) => {
    const read = items.find((item) => item.id === task.itemId)
    return read ? [{ ...task, taskId: crypto.randomUUID(), lineTitle: read.title, quantity: read.quantity }] : []
  })
}

/** What planBuildTasks says for the order with these lines, as statements: removals, then the claims (`claims` of them). */
async function buildWrites(order: Pick<BuildOrder, 'paidDay' | 'dueDay' | 'cancelled'>, items: readonly BuildItem[]): Promise<{ statements: SQL[]; claims: number }> {
  const plan = planBuildTasks({ paid: order.paidDay !== null, cancelled: order.cancelled, dueDay: order.dueDay, items })
  const claims = claimsOf(plan.create, items)
  const statements: SQL[] = []
  if (plan.remove.length > 0) statements.push(removeBuildTasks(plan.remove))
  if (claims.length > 0) statements.push(claimBuildTasks(claims, await getBuildOwnerId()))
  return { statements, claims: claims.length }
}

/**
 * An action's own write, then what the plan says, in one transaction. The plan was made from a read; when a
 * planned task was not made (the order or the line changed between the read and the write), the order is read
 * again and settled once.
 */
async function writeWithBuildTasks(orderId: string, write: SQL, build: { statements: SQL[]; claims: number }): Promise<Rows> {
  const answers = await inOrderTransaction(orderId, [write, ...build.statements])
  if (build.claims > 0 && Number(answers[answers.length - 1].rows[0]?.made) < build.claims) await settleBuildTasks(orderId)
  return answers[0]
}

/** Reads the order as it is now and writes what its build tasks still need (usually nothing). */
async function settleBuildTasks(orderId: string): Promise<void> {
  const order = await getBuildOrder({ orderId })
  if (!order) return
  const build = await buildWrites(order, order.items)
  if (build.statements.length > 0) await inOrderTransaction(orderId, build.statements)
}

/** Whether the order is still there: what a write that changed nothing tells apart (gone, or too much). */
async function orderExists(orderId: string): Promise<boolean> {
  const [row] = await database().select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row !== undefined
}

/**
 * A new order, typed in by hand: the customer's name, placed today, unpaid, and its own project. The project and
 * the order are written in one transaction; the project is named from the order's row in the same transaction
 * (the number is the database's), so its empty placeholder name is never seen.
 */
export async function createOrder(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = createSchema.parse(input)
    const store = database()
    const orderId = crypto.randomUUID()
    const projectId = crypto.randomUUID()
    await store.batch([
      store.insert(projects).values({ id: projectId, name: '' }),
      store.insert(orders).values({ id: orderId, source: 'manual', customerName: data.customerName, placedDay: todayInStudio(), projectId }),
      store
        .update(projects)
        .set({ name: sql`(select ${projectNameOf('o')} from orders o where o.id = ${orderId})` })
        .where(eq(projects.id, projectId)),
    ])
    revalidateOffice()
    return ok({ id: orderId })
  } catch (error) {
    return failureOf(error)
  }
}

/** The customer: name, email, delivery, address, where the order came from. The project's name follows the name, in the same statement. */
export async function saveOrderDetails(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = detailsSchema.parse(input)
    const result = await database().execute(sql`
      with saved as (
        update orders set customer_name = ${data.customerName}, customer_email = ${data.customerEmail}, delivery = ${data.delivery},
          address = ${data.address}, channel = ${data.channel}, updated_at = now()
        where id = ${data.id}
        returning project_id, number, customer_name
      ), named as (
        update projects set name = ${projectNameOf('saved')}, updated_at = now()
        from saved
        where projects.id = saved.project_id and projects.name is distinct from ${projectNameOf('saved')}
        returning projects.id
      )
      select project_id from saved
    `)
    if (result.rows.length === 0) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Shipping and tax. Refused when the total would pass what an order can hold (checked in the write itself). */
export async function saveOrderMoney(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = moneySchema.parse(input)
    const result = await database().execute(sql`
      update orders o set shipping_cents = ${data.shippingCents}, tax_cents = ${data.taxCents}, updated_at = now()
      where o.id = ${data.id} and ${data.shippingCents}::bigint + ${data.taxCents}::bigint + ${linesOf()} <= ${MAX_ORDER_CENTS}
      returning o.id
    `)
    if (result.rows.length === 0) return fail((await orderExists(data.id)) ? TOO_MUCH : GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A line, added last: its title and price each, one of it. Refused when the total would pass what an order can
 * hold. On a paid order that is not cancelled it gets its build task in the same transaction.
 */
export async function addOrderItem(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = addItemSchema.parse(input)
    const order = await getBuildOrder({ orderId: data.orderId })
    if (!order) return fail(GONE)
    const newId = crypto.randomUUID()
    const line: BuildItem = { id: newId, title: data.title, quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskOpen: null }
    const added = await writeWithBuildTasks(
      order.id,
      sql`
        insert into order_items (id, order_id, position, title, unit_cents)
        select ${newId}, o.id, (select coalesce(max(i.position), -1) + 1 from order_items i where i.order_id = o.id), ${data.title}, ${data.unitCents}
        from orders o
        where o.id = ${data.orderId}
          and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} + ${data.unitCents}::bigint <= ${MAX_ORDER_CENTS}
        returning id`,
      await buildWrites(order, [...order.items, line]),
    )
    if (added.rows.length === 0) return fail((await orderExists(data.orderId)) ? TOO_MUCH : GONE)
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Everything a line has. Refused when the total would pass what an order can hold (checked in the write itself).
 * Its state follows From stock (stateAfterStock, written here in SQL from the stored row: change both together).
 * In the same transaction its open build task is retitled when the title or quantity changed, and the plan is
 * written: turned From stock it loses its open task, turned back it gets one.
 */
export async function updateOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = updateItemSchema.parse(input)
    const order = await getBuildOrder({ itemId: data.id })
    const before = order?.items.find((item) => item.id === data.id)
    if (!order || !before) return fail(LINE_GONE)
    const after: BuildItem = { ...before, title: data.title, quantity: data.quantity, fromStock: data.fromStock, state: stateAfterStock(before, data.fromStock) }
    const build = await buildWrites(order, order.items.map((item) => (item.id === data.id ? after : item)))
    // Only when this save took (the line reads as saved) and the task is still open
    const retitled = before.taskOpen === true && (before.title !== data.title || before.quantity !== data.quantity)
    const retitle = sql`
      update tasks t set title = ${buildTaskTitle(data)}, updated_at = now()
      from order_items it
      where it.id = ${data.id} and t.id = it.task_id and t.completed_at is null and it.title = ${data.title} and it.quantity = ${data.quantity}`
    const saved = await writeWithBuildTasks(
      order.id,
      sql`
        update order_items it set title = ${data.title}, collection = ${data.collection}, quantity = ${data.quantity},
          unit_cents = ${data.unitCents}, from_stock = ${data.fromStock},
          state = case
            when ${data.fromStock}::boolean and not it.from_stock and it.state in ('to_build', 'building') then 'ready'
            when not ${data.fromStock}::boolean and it.from_stock and it.state = 'ready'
              and not exists (select 1 from tasks t where t.id = it.task_id and t.completed_at is not null) then 'to_build'
            else it.state end,
          updated_at = now()
        from orders o
        where it.id = ${data.id} and o.id = it.order_id
          and o.shipping_cents::bigint + o.tax_cents + ${linesOf(data.id)} + ${data.quantity}::bigint * ${data.unitCents} <= ${MAX_ORDER_CENTS}
        returning it.id`,
      { statements: [...(retitled ? [retitle] : []), ...build.statements], claims: build.claims },
    )
    if (saved.rows.length === 0) {
      const [line] = await database().select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.id, data.id)).limit(1)
      return fail(line ? TOO_MUCH : LINE_GONE)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Removes a line, and its open build task with it (a finished one stays, in the order's to-dos). One already
 * gone is fine. A paid order keeps at least one line: the count is in the delete itself.
 */
export async function removeOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ itemId: data.id })
    if (!order) return ok()
    if (order.paidDay !== null && order.items.length === 1) return fail(LAST_ITEM)
    const removed = await writeWithBuildTasks(
      order.id,
      sql`
        with gone as (
          delete from order_items it using orders o
          where it.id = ${data.id} and o.id = it.order_id
            and (o.paid_day is null or (select count(*) from order_items x where x.order_id = o.id) > 1)
          returning it.task_id
        ), dropped as (
          delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null
          returning t.id
        )
        select count(*)::int as gone from gone`,
      await buildWrites(order, order.items.filter((item) => item.id !== data.id)),
    )
    // Not removed and still there: it had become the paid order's last line
    if (Number(removed.rows[0]?.gone) === 0 && (await getBuildOrder({ itemId: data.id }))) return fail(LAST_ITEM)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this order cannot be marked paid, or null when it can. */
function payProblem(order: BuildOrder | null): string | null {
  if (!order) return GONE
  if (order.cancelled) return CANCELLED
  if (order.paidDay !== null) return ALREADY_PAID
  return order.items.length === 0 ? NO_ITEMS : null
}

/**
 * Marks an order paid by hand: the day (today or before) and how. It is due a lead time after that day, and
 * each line that has to be made gets a build task due then, owned by whoever build tasks go to, in the order's
 * project. All of it is one statement (markPaid), so a second call makes nothing.
 */
export async function markOrderPaid(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = paidSchema.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    const problem = payProblem(order)
    if (!order || problem) return fail(problem ?? GONE)
    const dueDay = dueDayFor(data.paidDay, await getLeadTimeDays())
    const claims = claimsOf(planBuildTasks({ paid: true, cancelled: false, dueDay, items: order.items }).create, order.items)
    const ownerId = claims.length > 0 ? await getBuildOwnerId() : null
    const [answer] = await inOrderTransaction(order.id, [markPaid({ id: order.id, paidDay: data.paidDay, paidVia: data.paidVia, dueDay }, claims, ownerId)])
    const [result] = answer.rows
    // Not paid by this call: the order changed after it was read. It is read again to say how
    if (Number(result?.paid) !== 1) return fail(payProblem(await getBuildOrder({ orderId: data.id })) ?? SAVE_FAILED)
    if (Number(result.made) < claims.length) await settleBuildTasks(order.id)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this order cannot be marked not paid after all, or null when it can (one not paid already is fine). */
function unpayRefusal(order: BuildOrder | null): string | null {
  if (!order) return GONE
  if (order.cancelled) return CANCELLED
  return order.paidDay === null ? null : unpayProblem(order.items)
}

/**
 * Not paid after all: clears the paid day, how and the due day, and removes the open build tasks. Only while
 * nothing has started (unpayProblem; the same rule is in the write's own WHERE). After that the order is
 * cancelled instead.
 */
export async function markOrderUnpaid(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    const problem = unpayRefusal(order)
    if (!order || problem) return fail(problem ?? GONE)
    if (order.paidDay === null) return ok()
    const unpaid = await writeWithBuildTasks(
      order.id,
      sql`
        update orders o set paid_day = null, paid_via = null, due_day = null, updated_at = now()
        where o.id = ${data.id} and o.paid_day is not null and o.cancelled_at is null
          and not exists (
            select 1 from order_items it left join tasks t on t.id = it.task_id
            where it.order_id = o.id
              and (not (it.state = 'to_build' or (it.from_stock and it.state = 'ready')) or t.completed_at is not null)
          )
        returning o.id`,
      await buildWrites({ paidDay: null, dueDay: null, cancelled: false }, order.items),
    )
    if (unpaid.rows.length === 0) {
      const now = await getBuildOrder({ orderId: data.id })
      const refusal = unpayRefusal(now)
      if (refusal) return fail(refusal)
      if (now?.paidDay !== null) return fail(SAVE_FAILED)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * The due day of a paid order, set by hand. Every open build task of the order moves to it in the same
 * statement; a finished one keeps the day it had.
 */
export async function setOrderDueDay(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = dueSchema.parse(input)
    const [answer] = await inOrderTransaction(data.id, [
      sql`
        with due as (
          update orders set due_day = ${data.dueDay}, updated_at = now()
          where id = ${data.id} and paid_day is not null and cancelled_at is null
          returning id
        ), moved as (
          update tasks t set due_day = ${data.dueDay}, updated_at = now()
          from order_items it, due
          where it.order_id = due.id and t.id = it.task_id and t.completed_at is null
          returning t.id
        )
        select count(*)::int as saved from due`,
    ])
    if (Number(answer.rows[0]?.saved) !== 1) {
      const order = await getBuildOrder({ orderId: data.id })
      if (!order) return fail(GONE)
      return fail(order.cancelled ? CANCELLED : order.paidDay === null ? NOT_PAID : SAVE_FAILED)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Cancels an order, paid or not, for good: there is no way back. Its open build tasks are removed in the same
 * transaction; finished ones stay. One already cancelled is fine.
 */
export async function cancelOrder(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    if (!order) return fail(GONE)
    if (order.cancelled) return ok()
    const cancelled = await writeWithBuildTasks(
      order.id,
      sql`update orders set cancelled_at = now(), updated_at = now() where id = ${data.id} and cancelled_at is null returning id`,
      await buildWrites({ ...order, cancelled: true }, order.items),
    )
    // Taken by nothing: cancelled by another call (fine), or deleted
    if (cancelled.rows.length === 0 && !(await orderExists(data.id))) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes an order that is not paid, with its project (and so the project's tasks and links), in one
 * transaction: the order first, since its project cannot go from under it. A paid order is cancelled instead;
 * one marked not paid after all can be deleted. Paid in the meantime, nothing is deleted.
 */
export async function deleteOrder(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const store = database()
    const [order] = await store.select({ projectId: orders.projectId, paidDay: orders.paidDay }).from(orders).where(eq(orders.id, data.id)).limit(1)
    if (!order) return fail(GONE)
    if (order.paidDay !== null) return fail(PAID)
    const [deleted] = await store.batch([
      store.delete(orders).where(and(eq(orders.id, data.id), isNull(orders.paidDay))).returning({ id: orders.id }),
      store
        .delete(projects)
        .where(and(eq(projects.id, order.projectId), sql`not exists (select 1 from orders o where o.project_id = ${order.projectId})`)),
    ])
    if (deleted.length === 0) {
      const [still] = await store.select({ paidDay: orders.paidDay }).from(orders).where(eq(orders.id, data.id)).limit(1)
      return fail(still ? PAID : GONE)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
