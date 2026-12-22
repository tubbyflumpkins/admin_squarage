import 'server-only'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import { orderItems, orders, shipments, tasks } from '@/db/schema'
import { refundOffer } from '@/payments/refund'
import { stripeHolds } from '@/payments/rules'
import { parseShipTo } from '@/shipping/labels'
import { storeOrigin } from '@/store/origin'
import type { Day } from '@/kit/days'
import type { BuildItem } from './buildTasks'
import { totalsOf } from './money'
import { countedLines, type CountedOrder, type PaidLine } from './numbers'
import { itemsLine, type ItemState, type Order, type OrderItem, type OrderSummary } from './order'
import { moneyMarkOf } from './list'
import { receiptLinkFrom, type ReceiptLink } from './receiptLink'
import { payIsFinal, refundedInFull } from './rules'
import { stripePaymentWaiting } from './statements'
import { stepDaysOf, stepOf } from './steps'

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
        discountCents: orders.discountCents,
        discountCode: orders.discountCode,
        placedDay: orders.placedDay,
        paidDay: orders.paidDay,
        paidVia: orders.paidVia,
        dueDay: orders.dueDay,
        cancelledAt: orders.cancelledAt,
        projectId: orders.projectId,
        paymentPendingAt: orders.paymentPendingAt,
        stripePaymentWaiting,
        stripePaidCents: orders.stripePaidCents,
        stripePaidAt: orders.stripePaidAt,
        refundedCents: orders.refundedCents,
        customerPhone: orders.customerPhone,
        shippingService: orders.shippingService,
        shipTo: orders.shipTo,
        step: orders.step,
        stepDays: orders.stepDays,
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
        productId: orderItems.productId,
      })
      .from(orderItems)
      .where(orderId === undefined ? undefined : eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.position), asc(orderItems.createdAt)),
  ])
  const byOrder = new Map<string, OrderItem[]>()
  for (const { orderId: owner, ...item } of items) byOrder.set(owner, [...(byOrder.get(owner) ?? []), item])
  return rows.map(({ cancelledAt, step, stepDays, shipTo, ...row }) => ({
    ...row,
    shipTo: parseShipTo(shipTo),
    cancelled: cancelledAt !== null,
    // The stored step as one of the delivery's own (a delivery changed after the step was set)
    step: stepOf(row.delivery, step),
    stepDays: stepDaysOf(stepDays),
    items: byOrder.get(row.id) ?? [],
  }))
}

/**
 * The orders not paid whose payment by hand could not be taken back (payIsFinal, rules.ts), by id. Two more
 * things are read for it, of the orders not paid only: which of their lines have a finished build task, and
 * which of them have a shipment row (orderHasShipment's rule). No order not paid, no read.
 */
async function finalPayments(all: readonly Order[]): Promise<Set<string>> {
  const owing = all.filter((order) => order.paidDay === null && !order.cancelled)
  if (owing.length === 0) return new Set()
  const ids = owing.map((order) => order.id)
  const store = database()
  const [finished, shipped] = await Promise.all([
    store.select({ id: orderItems.id }).from(orderItems).innerJoin(tasks, eq(tasks.id, orderItems.taskId)).where(and(inArray(orderItems.orderId, ids), isNotNull(tasks.completedAt))),
    store.selectDistinct({ orderId: shipments.orderId }).from(shipments).where(inArray(shipments.orderId, ids)),
  ])
  const done = new Set(finished.map((row) => row.id))
  const withShipment = new Set(shipped.map((row) => row.orderId))
  const final = owing.filter((order) =>
    payIsFinal({
      step: order.step,
      stripeHolds: stripeHolds(order),
      hasShipment: withShipment.has(order.id),
      items: order.items.map((item) => ({ fromStock: item.fromStock, state: item.state, taskOpen: item.taskId === null ? null : !done.has(item.id) })),
    }),
  )
  return new Set(final.map((order) => order.id))
}

/**
 * Every order as the list shows it, in no order: the list picks a tab's and groups and sorts them (groupsFor,
 * list.ts). `refunds`: whether payments are connected, so a row may offer Refund (as the order's own card asks).
 */
export async function listOrders(opts: { refunds: boolean }): Promise<OrderSummary[]> {
  const all = await readOrders()
  const final = await finalPayments(all)
  return all.map((order) => summaryOf(order, final.has(order.id), opts.refunds))
}

/** One order as the list shows it. */
function summaryOf(order: Order, final: boolean, refunds: boolean): OrderSummary {
  const refund = refundOffer(order, refunds)
  return {
    id: order.id,
    number: order.number,
    customerName: order.customerName,
    delivery: order.delivery,
    step: order.step,
    stepDays: order.stepDays,
    money: moneyMarkOf(order),
    cancelled: order.cancelled,
    hasEmail: order.customerEmail.trim() !== '',
    itemsLine: itemsLine(order.items.map((item) => item.title)),
    totalCents: totalsOf(order).totalCents,
    placedDay: order.placedDay,
    paidDay: order.paidDay,
    dueDay: order.dueDay,
    stripeHolds: stripeHolds(order),
    payIsFinal: final,
    refundLeftCents: refund?.leftCents ?? null,
    refundStray: refund?.stray ?? false,
  }
}

/** One order with its lines; null when there is none with that id. */
export async function getOrder(id: string): Promise<Order | null> {
  const [order] = await readOrders(id)
  return order ?? null
}

/** An order as planBuildTasks reads it: whether it is paid, due and cancelled, and each line with its task. */
export type BuildOrder = {
  id: string
  projectId: string
  paidDay: Day | null
  dueDay: Day | null
  cancelled: boolean
  /** What Stripe took of the order, and what it refunded (stripeHolds): to word the refusals of Not paid after all. */
  stripePaidCents: number | null
  refundedCents: number | null
  items: BuildItem[]
}

/**
 * The order with this id, or the one this line belongs to, as planBuildTasks reads it: each line with whether
 * it has a build task and whether that task is still open. Null when there is no such order (or line). Two
 * reads, and stale by the time a write runs: an action uses it only to word a refusal and to find a line's
 * order, never to decide what is written (the write's own WHERE and the reconcile do that).
 */
export async function getBuildOrder(by: { orderId: string } | { itemId: string }): Promise<BuildOrder | null> {
  const store = database()
  const orderId = 'orderId' in by ? sql`${by.orderId}` : sql`(select line.order_id from order_items line where line.id = ${by.itemId})`
  const [[order], items] = await Promise.all([
    store
      .select({
        id: orders.id,
        projectId: orders.projectId,
        paidDay: orders.paidDay,
        dueDay: orders.dueDay,
        cancelledAt: orders.cancelledAt,
        stripePaidCents: orders.stripePaidCents,
        refundedCents: orders.refundedCents,
      })
      .from(orders)
      .where(sql`${orders.id} = ${orderId}`)
      .limit(1),
    store
      .select({
        id: orderItems.id,
        title: orderItems.title,
        quantity: orderItems.quantity,
        fromStock: orderItems.fromStock,
        state: orderItems.state,
        taskId: orderItems.taskId,
        taskDone: sql<boolean | null>`${tasks.completedAt} is not null`,
      })
      .from(orderItems)
      .leftJoin(tasks, eq(tasks.id, orderItems.taskId))
      .where(sql`${orderItems.orderId} = ${orderId}`)
      .orderBy(asc(orderItems.position), asc(orderItems.createdAt)),
  ])
  if (!order) return null
  const { cancelledAt, ...row } = order
  return { ...row, cancelled: cancelledAt !== null, items: items.map(({ taskDone, ...item }) => ({ ...item, taskOpen: item.taskId === null ? null : !taskDone })) }
}

/** One line of a paid order as the Schedule shows it: what it is, whose, bought on, due on, and where it stands. */
export type ScheduleRow = {
  itemId: string
  orderId: string
  orderNumber: number
  customerName: string
  title: string
  quantity: number
  fromStock: boolean
  state: ItemState
  paidDay: Day
  dueDay: Day
  /** Stripe paid the order and refunded all of it (refundedInFull): the line stays, with a Refunded mark, for a person to decide. */
  refunded: boolean
}

/** The lines the Schedule lists first: by the day they are due, then the order's number, then their place on the order. */
const BY_DUE = [asc(orders.dueDay), asc(orders.number), asc(orderItems.position), asc(orderItems.createdAt)]

/**
 * Lines of paid orders that are not cancelled, in the states asked for. A paid order has both its days (the
 * table holds them set together); a row without one is left out, so the days are never null to a page. An order
 * Stripe refunded in full is still here (refunds are recorded, not acted on), its rows marked `refunded`.
 */
async function scheduleLines(states: SQL, orderBy: SQL[], limit?: number): Promise<ScheduleRow[]> {
  const read = database()
    .select({
      itemId: orderItems.id,
      orderId: orders.id,
      orderNumber: orders.number,
      customerName: orders.customerName,
      title: orderItems.title,
      quantity: orderItems.quantity,
      fromStock: orderItems.fromStock,
      state: orderItems.state,
      paidDay: orders.paidDay,
      dueDay: orders.dueDay,
      paidVia: orders.paidVia,
      stripePaidCents: orders.stripePaidCents,
      refundedCents: orders.refundedCents,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(isNotNull(orders.paidDay), isNotNull(orders.dueDay), isNull(orders.cancelledAt), states))
    .orderBy(...orderBy)
  const rows = await (limit === undefined ? read : read.limit(limit))
  return rows.flatMap(({ paidVia, stripePaidCents, refundedCents, ...row }) =>
    row.paidDay !== null && row.dueDay !== null
      ? [{ ...row, paidDay: row.paidDay, dueDay: row.dueDay, refunded: refundedInFull({ paidVia, stripePaidCents, refundedCents }) }]
      : [],
  )
}

/** How many delivered lines the Schedule keeps in view. */
const DELIVERED_SHOWN = 30

/**
 * The Schedule: every line of a paid order that is not cancelled. `toMake` is every line not delivered yet (a
 * line from stock too: it still has to be delivered), by due day, then order number. `delivered` is the 30
 * delivered lines most recently paid.
 */
export async function listSchedule(): Promise<{ toMake: ScheduleRow[]; delivered: ScheduleRow[] }> {
  const [toMake, delivered] = await Promise.all([
    scheduleLines(ne(orderItems.state, 'delivered'), BY_DUE),
    scheduleLines(eq(orderItems.state, 'delivered'), [desc(orders.paidDay), desc(orders.number), asc(orderItems.position), asc(orderItems.createdAt)], DELIVERED_SHOWN),
  ])
  return { toMake, delivered }
}

/** The first `limit` lines of the Schedule still to build or being built: Home's To build card. */
export async function listToBuild(limit: number): Promise<ScheduleRow[]> {
  return scheduleLines(inArray(orderItems.state, ['to_build', 'building']), BY_DUE, limit)
}

/** Paid and not cancelled: the orders Numbers counts. */
const COUNTED = () => and(isNotNull(orders.paidDay), isNull(orders.cancelledAt))

/**
 * Every line of a paid order that is not cancelled, for Numbers: its order's paid day, its collection, where the
 * order came from, and its total (quantity times price each; shipping and tax are not revenue), less its share
 * of the order's discount and of what Stripe refunded. An order refunded in full adds no line (countedLines decides, per order).
 */
export async function listPaidLines(): Promise<PaidLine[]> {
  const rows = await database()
    .select({
      paidDay: orders.paidDay,
      collection: orderItems.collection,
      channel: orders.channel,
      quantity: orderItems.quantity,
      unitCents: orderItems.unitCents,
      state: orderItems.state,
      orderId: orders.id,
      paidVia: orders.paidVia,
      paymentPendingAt: orders.paymentPendingAt,
      stripePaidCents: orders.stripePaidCents,
      refundedCents: orders.refundedCents,
      discountCents: orders.discountCents,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(COUNTED())
  const byOrder = new Map<string, CountedOrder & { items: CountedOrder['items'][number][] }>()
  for (const { collection, quantity, unitCents, state, orderId, ...order } of rows) {
    // the read leaves cancelled orders out
    const counted = byOrder.get(orderId) ?? { ...order, id: orderId, cancelled: false, items: [] }
    counted.items.push({ collection, quantity, unitCents, state })
    byOrder.set(orderId, counted)
  }
  return [...byOrder.values()].flatMap(countedLines)
}

/**
 * The address of the order's own page on the website, its receipt: read on its own, by the order's page alone
 * (guarded by `orders`), and handed to the Receipt link card as its own prop. Never put the token on Order or
 * any other type the pages share.
 */
export async function getReceiptLink(orderId: string): Promise<ReceiptLink> {
  const [row] = await database().select({ token: orders.statusToken }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return receiptLinkFrom(row?.token, storeOrigin(process.env.STORE_SITE_URL))
}

/** Whether the order has a shipment row, whatever its status: the words of a refusal to mark it not paid or delete it (the writes hold the rule themselves). */
export async function orderHasShipment(orderId: string): Promise<boolean> {
  const [row] = await database().select({ id: shipments.id }).from(shipments).where(eq(shipments.orderId, orderId)).limit(1)
  return row !== undefined
}

/**
 * Whether the order holds a label that can still be given back: a shipment bought through Shippo (it holds a
 * transaction or stored labels) that is not voided and not delivered, or one being bought (`buying`: its label
 * may exist at Shippo already). What Cancel says afterwards (cancelOrder); tracking added by hand is no label.
 */
export async function orderHasLabel(orderId: string): Promise<boolean> {
  const { rows } = await database().execute(sql`
    select 1 from shipments s
    where s.order_id = ${orderId} and s.status not in ('voided', 'delivered') and s.delivered_at is null
      and (s.status = 'buying' or s.shippo_transaction_id is not null or s.label_url is not null)
    limit 1`)
  return rows.length > 0
}

/** Every year a paid order that is not cancelled was paid in, newest first. */
export async function orderYears(): Promise<number[]> {
  const rows = await database()
    .selectDistinct({ year: sql<number>`extract(year from ${orders.paidDay})::int` })
    .from(orders)
    .where(COUNTED())
  return rows.map((r) => Number(r.year)).sort((a, b) => b - a)
}
