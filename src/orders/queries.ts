import 'server-only'
import { asc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { orderItems, orders } from '@/db/schema'
import { totalsOf } from './money'
import { itemsLine, type Order, type OrderItem, type OrderSummary } from './order'
import { orderStatus } from './rules'

export type { Order, OrderItem, OrderSummary } from './order'

function database() {
  if (!db) throw new Error('No database: the orders cannot be read.')
  return db
}

/**
 * Orders with their lines in their order: every one, or the one with `orderId`. Two reads, put together here
 * (the studio has a few dozen orders).
 */
async function readOrders(orderId?: string): Promise<Order[]> {
  const store = database()
  const [rows, items] = await Promise.all([
    store
      .select({
        id: orders.id,
        number: orders.number,
        source: orders.source,
        customerName: orders.customerName,
        customerEmail: orders.customerEmail,
        delivery: orders.delivery,
        address: orders.address,
        channel: orders.channel,
        shippingCents: orders.shippingCents,
        taxCents: orders.taxCents,
        placedDay: orders.placedDay,
        paidDay: orders.paidDay,
        paidVia: orders.paidVia,
        dueDay: orders.dueDay,
        cancelledAt: orders.cancelledAt,
        projectId: orders.projectId,
      })
      .from(orders)
      .where(orderId === undefined ? undefined : eq(orders.id, orderId)),
    store
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        title: orderItems.title,
        collection: orderItems.collection,
        quantity: orderItems.quantity,
        unitCents: orderItems.unitCents,
        fromStock: orderItems.fromStock,
        state: orderItems.state,
        taskId: orderItems.taskId,
      })
      .from(orderItems)
      .where(orderId === undefined ? undefined : eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.position), asc(orderItems.createdAt)),
  ])
  const byOrder = new Map<string, OrderItem[]>()
  for (const { orderId: owner, ...item } of items) byOrder.set(owner, [...(byOrder.get(owner) ?? []), item])
  return rows.map(({ cancelledAt, ...row }) => ({ ...row, cancelled: cancelledAt !== null, items: byOrder.get(row.id) ?? [] }))
}

/** Every order as the list shows it, in no order: the list groups and sorts them (groupOrders). */
export async function listOrders(): Promise<OrderSummary[]> {
  return (await readOrders()).map((order) => ({
    id: order.id,
    number: order.number,
    customerName: order.customerName,
    status: orderStatus(order),
    itemsLine: itemsLine(order.items.map((item) => item.title)),
    totalCents: totalsOf(order).totalCents,
    placedDay: order.placedDay,
    paidDay: order.paidDay,
    dueDay: order.dueDay,
  }))
}

/** One order with its lines; null when there is none with that id. */
export async function getOrder(id: string): Promise<Order | null> {
  const [order] = await readOrders(id)
  return order ?? null
}
