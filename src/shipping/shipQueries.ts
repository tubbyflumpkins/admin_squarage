import 'server-only'
import { sql } from 'drizzle-orm'
import { db } from '@/db'
import { dayOfInstant, type Day } from '@/kit/days'
import type { Delivery } from '@/orders/order'
import { getShippingSettings } from '@/settings/queries'
import { BUYING, DELIVERED_LATELY_DAYS, chosenService, labelAddressProblem, parseShipTo, serviceInForce } from './labels'
import { notSentYet, refundedInFull } from './shipStatements'
import { boxesFor } from './productShipping'
import { shippingOf } from './queries'
import { boxTextOf } from './shippingSetup'
import { shipmentViewOf, stateOfViews, type OrderShippingView, type ShipmentRow } from './shipView'

// What the order page's Shipping card and the Shipping page read. Read only. A customer's name, address and
// email are read (the office needs them) and never logged.

function database() {
  if (!db) throw new Error('No database: shipping cannot be read.')
  return db
}

const text = (value: unknown) => (typeof value === 'string' ? value : null)
const whole = (value: unknown) => (value === null || value === undefined ? null : Number(value))
const instant = (value: unknown): Date | null => (value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null)
const dayOf = (value: unknown): Day | null => {
  const at = instant(value)
  return at === null || Number.isNaN(at.getTime()) ? null : dayOfInstant(at)
}

/** The shipments of an order, oldest first, with the shipped email row of each. */
async function shipmentsOf(orderId: string, hasAddress: boolean, now: Date) {
  const { rows } = await database().execute(sql`
    select s.id, s.carrier, s.service, s.tracking_number, s.tracking_url, s.label_url, s.shippo_transaction_id, s.cost_cents, s.status, s.shipped_at, s.delivered_at, s.created_at,
      e.id as email_id, e.status as email_status, e.error as email_error
    from shipments s left join order_emails e on e.shipment_id = s.id and e.kind = 'shipped'
    where s.order_id = ${orderId} order by s.created_at, s.id`)
  return rows.map((row) => {
    const shipment: ShipmentRow = {
      id: String(row.id),
      carrier: text(row.carrier),
      service: text(row.service),
      trackingNumber: text(row.tracking_number),
      trackingUrl: text(row.tracking_url),
      labelUrl: text(row.label_url),
      shippoTransactionId: text(row.shippo_transaction_id),
      costCents: whole(row.cost_cents),
      status: String(row.status),
      shippedDay: dayOf(row.shipped_at),
      deliveredDay: dayOf(row.delivered_at),
      createdAt: instant(row.created_at) ?? new Date(0),
    }
    return shipmentViewOf(shipment, row.email_id === null ? null : { id: String(row.email_id), status: String(row.email_status), error: text(row.email_error) }, hasAddress, now)
  })
}

/** The order as the Shipping card is given it, or null when there is no such order. */
export async function getOrderShipping(orderId: string): Promise<OrderShippingView | null> {
  const store = database()
  const [order] = (
    await store.execute(sql`
      select o.id, o.customer_name, o.customer_email, o.delivery, o.address, o.shipping_cents, o.shipping_service, o.ship_to::text as ship_to,
        o.paid_day is not null as paid, o.cancelled_at is not null as cancelled, o.checkout_id,
        ${refundedInFull} as refunded
      from orders o where o.id = ${orderId} limit 1`)
  ).rows
  if (order === undefined) return null
  const delivery = order.delivery as Delivery
  const [lines, offers, settings] = await Promise.all([
    store.execute(sql`select i.variant_id, i.product_id, i.quantity, i.unit_cents from order_items i where i.order_id = ${orderId} order by i.position, i.created_at, i.id`),
    order.checkout_id === null ? Promise.resolve(null) : store.execute(sql`select c.offers::text as offers from checkouts c where c.id = ${String(order.checkout_id)}`),
    getShippingSettings(),
  ])
  const service = serviceInForce(delivery, text(order.shipping_service))
  let storedOffers: unknown = null
  try {
    const raw = offers === null ? null : text(offers.rows[0]?.offers)
    storedOffers = raw === null ? null : JSON.parse(raw)
  } catch {
    storedOffers = null
  }
  const shipped = await shippingOf(lines.rows.map((line) => ({ variantId: text(line.variant_id), productId: text(line.product_id), quantity: Number(line.quantity), unitCents: Number(line.unit_cents) })))
  const boxes = shipped.flatMap((line) => (line.shipping?.kind === 'parcel' ? boxesFor(line.shipping, line.quantity) : []))
  const unset = shipped.filter((line) => line.shipping === null).length
  const freight = shipped.some((line) => line.shipping?.kind === 'freight')
  const boxesNote = freight
    ? 'A freight item. Add boxes below to buy a carrier label, or add tracking by hand.'
    : unset > 0
      ? `${unset === 1 ? 'A line has' : `${unset} lines have`} no boxes set up. Enter them below.`
      : boxes.length === 0
        ? 'This order has no lines with boxes. Enter them below.'
        : null
  const hasEmail = String(order.customer_email ?? '').trim() !== ''
  const all = await shipmentsOf(orderId, hasEmail, new Date())
  const shipTo = parseShipTo(text(order.ship_to))
  const changedAt = shipTo?.changedAt ? new Date(shipTo.changedAt) : null
  return {
    orderId,
    delivery,
    paid: order.paid === true,
    cancelled: order.cancelled === true,
    refunded: order.refunded === true,
    service,
    shippingCents: Number(order.shipping_cents),
    chosen: chosenService(storedOffers, text(order.shipping_service)),
    shipTo,
    state: stateOfViews(all),
    labelBeforeChange: changedAt !== null && all.some((one) => one.status !== BUYING && one.status !== 'voided' && one.throughShippo && one.createdMs < changedAt.getTime()),
    trackingBeforeChange: changedAt !== null && all.some((one) => one.status !== BUYING && one.status !== 'voided' && !one.throughShippo && one.createdMs < changedAt.getTime()),
    labelTo: (shipTo?.name || String(order.customer_name)).trim(),
    addressProblem: labelAddressProblem(shipTo, String(order.customer_name)),
    addressText: String(order.address ?? ''),
    customerName: String(order.customer_name),
    hasEmail,
    shipFromSet: settings.shipFrom !== null,
    liveCount: all.filter((one) => one.status !== BUYING && one.status !== 'voided').length,
    boxes: boxes.slice(0, 20).map((box) => ({ ...boxTextOf(box) })),
    boxesNote,
    boxLines: shipped.filter((line) => line.shipping?.kind === 'parcel').length,
    unsettled: all.find((one) => one.status === BUYING) ?? null,
    shipments: all.filter((one) => one.status !== BUYING),
  }
}

// ---------------------------------------------------------------------------------------------------------
// The Shipping page

export type WaitingRow = { /** A purchase is not confirmed: money may have been spent */ unconfirmed: boolean; orderId: string; number: number; customerName: string; delivery: Delivery; service: string | null; place: string | null; paidDay: Day }
export type OnTheirWayRow = { status: string; cancelled: boolean; orderId: string; number: number; customerName: string; shipmentId: string; carrier: string | null; service: string | null; trackingNumber: string | null; trackingUrl: string | null; labelUrl: string | null; shippedDay: Day | null }
export type DeliveredRow = { orderId: string; number: number; customerName: string; shipmentId: string; carrier: string | null; service: string | null; deliveredDay: Day | null }
export type ShippingBoard = { waiting: WaitingRow[]; onTheirWay: OnTheirWayRow[]; delivered: DeliveredRow[] }

/**
 * The three lists. Waiting: paid, not cancelled, not refunded in full, a delivery (not a pickup), no live shipment, and not set to Shipped or Delivered by hand (notSentYet), oldest first. On their way: live shipments
 * not delivered, oldest first. Delivered lately: shipments delivered in the last 30 days, newest first.
 */
export async function readShippingBoard(): Promise<ShippingBoard> {
  const store = database()
  const [waiting, onTheirWay, delivered] = await Promise.all([
    store.execute(sql`
      select o.id, o.number, o.customer_name, o.delivery, o.shipping_service, o.paid_day::text as paid_day,
        exists (select 1 from shipments b where b.order_id = o.id and b.status = 'buying') as unconfirmed, o.ship_to #>> '{address,city}' as city, o.ship_to #>> '{address,state}' as state
      from orders o
      where o.paid_day is not null and o.cancelled_at is null and o.delivery in ('shipping', 'local_delivery')
        and not ${refundedInFull}
        and not exists (select 1 from shipments s where s.order_id = o.id and s.status not in ('voided', 'buying'))
        and ${notSentYet}
      order by o.paid_day, o.number`),
    store.execute(sql`
      select o.id as order_id, o.number, o.customer_name, o.cancelled_at is not null as cancelled, s.status, s.id, s.carrier, s.service, s.tracking_number, s.tracking_url, s.label_url, s.shipped_at
      from shipments s join orders o on o.id = s.order_id
      where s.status not in ('voided', 'buying', 'delivered')
      order by s.shipped_at nulls last, s.created_at, s.id`),
    store.execute(sql`
      select o.id as order_id, o.number, o.customer_name, s.id, s.carrier, s.service, s.delivered_at
      from shipments s join orders o on o.id = s.order_id
      where s.status = 'delivered' and s.delivered_at >= now() - ${`${DELIVERED_LATELY_DAYS} days`}::interval
      order by s.delivered_at desc, s.id`),
  ])
  return {
    waiting: waiting.rows.map((row) => {
      const city = text(row.city)
      const state = text(row.state)
      const delivery = row.delivery as Delivery
      return {
        unconfirmed: row.unconfirmed === true,
        orderId: String(row.id),
        number: Number(row.number),
        customerName: String(row.customer_name),
        delivery,
        service: serviceInForce(delivery, text(row.shipping_service)),
        place: city && state ? `${city}, ${state}` : null,
        paidDay: String(row.paid_day) as Day,
      }
    }),
    onTheirWay: onTheirWay.rows.map((row) => ({
      status: String(row.status),
      cancelled: row.cancelled === true,
      orderId: String(row.order_id),
      number: Number(row.number),
      customerName: String(row.customer_name),
      shipmentId: String(row.id),
      carrier: text(row.carrier),
      service: text(row.service),
      trackingNumber: text(row.tracking_number),
      trackingUrl: text(row.tracking_url),
      labelUrl: text(row.label_url),
      shippedDay: dayOf(row.shipped_at),
    })),
    delivered: delivered.rows.map((row) => ({
      orderId: String(row.order_id),
      number: Number(row.number),
      customerName: String(row.customer_name),
      shipmentId: String(row.id),
      carrier: text(row.carrier),
      service: text(row.service),
      deliveredDay: dayOf(row.delivered_at),
    })),
  }
}
