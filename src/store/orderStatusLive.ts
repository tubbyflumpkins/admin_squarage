import 'server-only'
import { sql } from 'drizzle-orm'
import { clientIp } from '@/email-capture/request'
import { checkoutPayments } from '@/payments/stripe'
import { createRateLimit } from '@/lib/rateLimit'
import { db } from '@/db'
import { customerAddress, type Answer } from './checkoutCore'
import { stepDaysOf } from '@/orders/steps'
import { VERSION_HEADER, createSessionCache, createStatusHandler, type Found, type OrderView, type StatusDeps, type StatusReads } from './orderStatus'

// The order-status call as this server runs it: the real database and Stripe behind the handler of orderStatus.ts.
// The route is thin. The limits and the session cache are this module's own (plain data and counters; no
// handler is kept anywhere that a reload could leave stale).

const MINUTE = 60_000
const wrong = createRateLimit({ windowMs: MINUTE, max: 30 })
/** A done page polls about once a second; 120 a minute per customer address leaves room for a few tabs and a retry. */
const calls = createRateLimit({ windowMs: MINUTE, max: 120 })
const cache = createSessionCache()

const text = (value: unknown) => (typeof value === 'string' ? value : null)
const whole = (value: unknown) => (value === null || value === undefined ? null : Number(value))
const when = (value: unknown) => (value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null)

/** The order or the checkout a status token names, in a few small reads. */
export function liveReads(): StatusReads {
  return {
    async find(token): Promise<Found | null> {
      if (!db) throw new Error('No database.')
      const [order] = (
        await db.execute(sql`
          select o.id, o.number, o.placed_day::text as placed_day, o.paid_day::text as paid_day, o.paid_via, o.cancelled_at is not null as cancelled,
            o.stripe_paid_cents as paid_cents, o.refunded_cents, o.step, o.step_days,
            o.delivery, o.shipping_cents, o.tax_cents, o.discount_cents, o.ship_to::text as ship_to, o.checkout_id,
            o.stripe_session_id, o.payment_pending_at is not null as clearing
          from orders o where o.status_token = ${token} limit 1`)
      ).rows
      if (order !== undefined) {
        const id = String(order.id)
        const [lines, shipments, frozen] = await Promise.all([
          db.execute(sql`select i.title, i.quantity, i.unit_cents from order_items i where i.order_id = ${id} order by i.position, i.created_at, i.id`),
          db.execute(sql`select s.carrier, s.tracking_number, s.tracking_url, s.status, s.shipped_at, s.delivered_at from shipments s where s.order_id = ${id} and s.status not in ('buying', 'voided') order by s.created_at, s.id`),
          order.checkout_id === null ? Promise.resolve(null) : db.execute(sql`select c.lines::text as lines from checkouts c where c.id = ${String(order.checkout_id)}`),
        ])
        const view: OrderView = {
          number: Number(order.number),
          placedDay: String(order.placed_day),
          paidDay: text(order.paid_day),
          paidVia: text(order.paid_via),
          cancelled: order.cancelled === true,
          paidCents: whole(order.paid_cents),
          refundedCents: whole(order.refunded_cents),
          step: text(order.step),
          stepDays: stepDaysOf(order.step_days),
          delivery: order.delivery as OrderView['delivery'],
          shippingCents: Number(order.shipping_cents),
          taxCents: Number(order.tax_cents),
          discountCents: Number(order.discount_cents),
          shipTo: text(order.ship_to),
          lines: lines.rows.map((row) => ({ title: String(row.title), quantity: Number(row.quantity), unitCents: Number(row.unit_cents) })),
          frozen: frozen === null ? null : text(frozen.rows[0]?.lines),
          sessionId: text(order.stripe_session_id),
          clearing: order.clearing === true,
          shipments: shipments.rows.map((row) => ({ carrier: text(row.carrier), trackingNumber: text(row.tracking_number), trackingUrl: text(row.tracking_url), status: String(row.status), shippedAt: when(row.shipped_at), deliveredAt: when(row.delivered_at) })),
        }
        return { kind: 'order', order: view }
      }
      const [row] = (await db.execute(sql`select c.id, c.status, (extract(epoch from c.expires_at) * 1000)::float8 as expires_ms, c.stripe_session_id from checkouts c where c.status_token = ${token} limit 1`)).rows
      if (row === undefined) return null
      const status = row.status === 'completed' || row.status === 'expired' ? row.status : 'open'
      return { kind: 'checkout', checkout: { id: String(row.id), status, expiresAt: new Date(Number(row.expires_ms)), sessionId: text(row.stripe_session_id) } }
    },
  }
}

/** Read at each request, so a changed variable needs no rebuild. */
export function liveStatusDeps(): StatusDeps {
  return { secret: process.env.STORE_API_SECRET, reads: liveReads(), payments: checkoutPayments(), cache, now: () => new Date(), log: (line) => console.error(line) }
}

/** Never cached, by anything. */
const respond = (answer: Answer) => Response.json(answer.body, { status: answer.status, headers: { 'Cache-Control': 'no-store', ...answer.headers } })

export async function orderStatus(request: Request, token: string, deps: StatusDeps = liveStatusDeps()): Promise<Response> {
  const handle = createStatusHandler({ wrongSecret: (caller, now) => wrong.allow(caller, now), status: (address, now) => calls.allow(address, now) }, customerAddress)
  return respond(
    await handle(
      { authorization: request.headers.get('authorization'), callerIp: clientIp(request.headers), clientIp: request.headers.get('x-store-client-ip'), token, version: request.headers.get(VERSION_HEADER) },
      deps,
    ),
  )
}
