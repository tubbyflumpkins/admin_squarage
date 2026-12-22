import 'server-only'
import { sql } from 'drizzle-orm'
import { db } from '@/db'
import { revalidateOffice } from '@/lib/revalidate'
import { storeOrigin } from '@/store/origin'
import { textNumberOf } from '@/orders/customer'
import { emailKindOf, sendOrderEmail, type EmailRow, type MailDeps, type MailStore, type OrderFacts, type SendOutcome, type WaitingReader } from './orderMail'
import { claimStatement, recordStatement } from './orderMailStatements'
import { photoOriginOf } from './pictures'
import { sendMail } from './send'

// The sender as this server runs it: the real database, the guarded sender, the environment read at each call.

const text = (value: unknown) => (typeof value === 'string' ? value : null)
const whole = (value: unknown) => (value === null || value === undefined ? null : Number(value))

function database() {
  if (!db) throw new Error('No database.')
  return db
}

export const liveStore: MailStore = {
  async claim(id, now) {
    const [row] = (await database().execute(claimStatement(id, now))).rows
    if (row === undefined) return null
    return { id: String(row.id), orderId: String(row.order_id), shipmentId: text(row.shipment_id), kind: emailKindOf(row.kind), toEmail: String(row.to_email), mark: String(row.error) } satisfies EmailRow
  },
  async load(row) {
    const store = database()
    const [order] = (
      await store.execute(sql`
        select o.number, o.customer_name, o.delivery, o.step, o.shipping_cents, o.tax_cents, o.discount_cents, o.shipping_service, o.address, o.status_token,
          o.cancelled_at is not null as cancelled, o.stripe_paid_cents as paid_cents, o.refunded_cents, o.ship_to ->> 'name' as ship_to_name, o.checkout_id,
          o.paid_day::text as paid_day, o.paid_via
        from orders o where o.id = ${row.orderId} limit 1`)
    ).rows
    if (order === undefined) return null
    const [lines, frozen, shipment] = await Promise.all([
      store.execute(sql`select i.title, i.quantity, i.unit_cents from order_items i where i.order_id = ${row.orderId} order by i.position, i.created_at, i.id`),
      order.checkout_id === null ? Promise.resolve(null) : store.execute(sql`select c.lines::text as lines from checkouts c where c.id = ${String(order.checkout_id)}`),
      row.shipmentId === null ? Promise.resolve(null) : store.execute(sql`select s.carrier, s.tracking_number, s.tracking_url, s.status from shipments s where s.id = ${row.shipmentId}`),
    ])
    const found = shipment?.rows[0]
    return {
      number: Number(order.number),
      customerName: String(order.customer_name),
      delivery: order.delivery as OrderFacts['delivery'],
      step: text(order.step),
      shippingCents: Number(order.shipping_cents),
      taxCents: Number(order.tax_cents),
      discountCents: Number(order.discount_cents),
      shippingService: text(order.shipping_service),
      address: String(order.address ?? ''),
      shipToName: text(order.ship_to_name),
      statusToken: text(order.status_token),
      cancelled: order.cancelled === true,
      paidCents: whole(order.paid_cents),
      refundedCents: whole(order.refunded_cents),
      paidDay: text(order.paid_day),
      paidVia: text(order.paid_via),
      lines: lines.rows.map((line) => ({ title: String(line.title), quantity: Number(line.quantity), unitCents: Number(line.unit_cents) })),
      frozen: frozen === null ? null : text(frozen.rows[0]?.lines),
      shipment: found === undefined ? null : { carrier: text(found.carrier), trackingNumber: text(found.tracking_number), trackingUrl: text(found.tracking_url), status: String(found.status) },
    } satisfies OrderFacts
  },
  async record(id, mark, recorded) {
    try {
      await database().execute(recordStatement(id, mark, recorded))
    } finally {
      revalidateOffice()
    }
  },
}

/** The dependencies as this server has them, read now (a changed variable needs no rebuild). */
export function liveMailDeps(): MailDeps {
  return {
    store: liveStore,
    sendMail,
    siteUrl: storeOrigin(process.env.STORE_SITE_URL),
    configured: () => Boolean(process.env.RESEND_API_KEY),
    now: () => new Date(),
    // The studio's number for texts is a setting of the server, never written in the code
    textNumber: textNumberOf(process.env.STUDIO_TEXT_NUMBER),
    photoOrigin: photoOriginOf(),
  }
}

export const sendRow = (id: string): Promise<SendOutcome> => sendOrderEmail(id, liveMailDeps())

/** The confirmation rows still waiting for the order with this number. */
export const waitingConfirmations: WaitingReader = async (orderNumber) =>
  (
    await database().execute(sql`
      select e.id from order_emails e join orders o on o.id = e.order_id
      where o.number = ${orderNumber} and e.kind = 'confirmation' and e.status = 'queued' and e.error is null`)
  ).rows.map((row) => String(row.id))
