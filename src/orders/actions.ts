'use server'

import { and, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { orderItems, orders, projects } from '@/db/schema'
import { todayInStudio } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { MAX_ORDER_CENTS } from './money'
import { DELIVERIES } from './order'

// Every action here is the orders section's (admin only). An order owns its project from the moment it is
// made: the project's name is always `Order <number> · <customer name>`, written here in SQL because the
// number is the database's (an identity), and rewritten in the same statement when the name changes.

const TOO_MUCH = 'That is more than an order can hold.'
const GONE = 'That order is gone.'
const LINE_GONE = 'That line is gone.'
const PAID = 'A paid order cannot be deleted. Cancel it instead.'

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

/** A line, added last: its title and price each, one of it. Refused when the total would pass what an order can hold. */
export async function addOrderItem(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = addItemSchema.parse(input)
    const newId = crypto.randomUUID()
    const result = await database().execute(sql`
      insert into order_items (id, order_id, position, title, unit_cents)
      select ${newId}, o.id, (select coalesce(max(i.position), -1) + 1 from order_items i where i.order_id = o.id), ${data.title}, ${data.unitCents}
      from orders o
      where o.id = ${data.orderId}
        and o.shipping_cents::bigint + o.tax_cents + ${linesOf()} + ${data.unitCents}::bigint <= ${MAX_ORDER_CENTS}
      returning id
    `)
    if (result.rows.length === 0) return fail((await orderExists(data.orderId)) ? TOO_MUCH : GONE)
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/** Everything a line has. Refused when the total would pass what an order can hold (checked in the write itself). */
export async function updateOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = updateItemSchema.parse(input)
    const store = database()
    const result = await store.execute(sql`
      update order_items it set title = ${data.title}, collection = ${data.collection}, quantity = ${data.quantity},
        unit_cents = ${data.unitCents}, from_stock = ${data.fromStock}, updated_at = now()
      from orders o
      where it.id = ${data.id} and o.id = it.order_id
        and o.shipping_cents::bigint + o.tax_cents + ${linesOf(data.id)} + ${data.quantity}::bigint * ${data.unitCents} <= ${MAX_ORDER_CENTS}
      returning it.id
    `)
    if (result.rows.length === 0) {
      const [line] = await store.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.id, data.id)).limit(1)
      return fail(line ? TOO_MUCH : LINE_GONE)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Removes a line. One already gone is fine. */
export async function removeOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const removed = await database().delete(orderItems).where(eq(orderItems.id, data.id)).returning({ id: orderItems.id })
    if (removed.length > 0) revalidateOffice()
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
