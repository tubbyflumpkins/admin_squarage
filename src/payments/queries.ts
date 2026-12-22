import 'server-only'
import { and, eq, inArray, max, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { dayOfInstant, type Day } from '@/kit/days'
import { DELIVERIES, PAID_VIAS } from '@/orders/order'
import { orders, stripeEvents } from '@/db/schema'
import { getStripeSettings } from '@/settings/queries'
import { PAY_TOKEN, payAddress, type Outcome } from './payment'
import type { RefundOrder } from './refund'
import { requirePayBaseUrl } from './site'
import { payments, publishableKeyProblem } from './stripe'
import { payViewOf, type PayOrder, type PayView } from './view'

const NO_ORDER: Outcome = 'no_order'
/** The events that carry a payment: a session paid (completed, or a bank payment's later success). */
const PAYING_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded']

/**
 * How many Stripe payments matched no order: the sessions (object_id; a checkout event's is its session's id)
 * whose paying event was recorded `no_order`, each once, so a bank payment's completed and its later success
 * count as one. A refund or dispute for an unknown payment (object_id a charge's or dispute's id) is not a
 * payment and is not counted. Settings shows it (0 hides the line). Throws with no database or a failed read, as
 * the settings reads do.
 */
export async function countUnmatchedPayments(): Promise<number> {
  if (!db) throw new Error('No database: the Stripe events cannot be read.')
  const [row] = await db
    .select({ count: sql<number>`count(distinct ${stripeEvents.objectId})::int` })
    .from(stripeEvents)
    .where(and(eq(stripeEvents.outcome, NO_ORDER), inArray(stripeEvents.type, PAYING_EVENTS)))
  return Number(row?.count ?? 0)
}

/** The outcomes of an event that came in the other mode (a live one outside production, a test one in it). */
const WRONG_MODE: Outcome[] = ['live_outside_production', 'test_in_production']

/**
 * Whether Stripe's messages reach admin, for Settings: when the last event was recorded (null: none ever), and
 * how many came in the wrong mode. Throws with no database or a failed read, as the settings reads do.
 */
export async function webhookHealth(): Promise<{ lastAt: Date | null; wrongMode: number }> {
  if (!db) throw new Error('No database: the Stripe events cannot be read.')
  const [row] = await db
    .select({
      lastAt: sql<string | null>`max(${stripeEvents.createdAt})::text`,
      wrongMode: sql<number>`count(*) filter (where ${inArray(stripeEvents.outcome, WRONG_MODE)})::int`,
    })
    .from(stripeEvents)
  return { lastAt: row?.lastAt ? new Date(row.lastAt) : null, wrongMode: Number(row?.wrongMode ?? 0) }
}

/**
 * What a refund reads of an order, for the action alone: its number, what refundProblem reads, and the payment
 * stored on it, which is never on a type a page holds. Null when there is no such order.
 */
export async function refundRead(orderId: string): Promise<(RefundOrder & { number: number; paymentIntentId: string | null }) | null> {
  if (!db) throw new Error('No database: the order cannot be read.')
  const [row] = await db
    .select({
      number: orders.number,
      paidVia: orders.paidVia,
      paymentPendingAt: orders.paymentPendingAt,
      stripePaidCents: orders.stripePaidCents,
      refundedCents: orders.refundedCents,
      paymentIntentId: orders.stripePaymentIntentId,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1)
  return row ?? null
}

const REFUNDED: Outcome = 'refunded'

/**
 * The day the order's last refund was recorded: its newest `refunded` event, by when admin recorded it, as a day
 * in the studio. Null when none was recorded against the order (a refund kept ahead of its payment and applied
 * with it is one such): the Receipt card then says the amount alone.
 */
export async function refundedDayOf(orderId: string): Promise<Day | null> {
  if (!db) throw new Error('No database: the Stripe events cannot be read.')
  const [row] = await db
    .select({ at: max(stripeEvents.createdAt) })
    .from(stripeEvents)
    .where(and(eq(stripeEvents.orderId, orderId), eq(stripeEvents.outcome, REFUNDED)))
  return row?.at ? dayOfInstant(row.at) : null
}

/**
 * The order's stored open Checkout Session: `{ sessionId }` (null when it has none), or null when there is no
 * such order. What closeOpenSession closes, and what a refused guarded write reads to tell "changed" from a
 * failure. Never on a type a page holds.
 */
export async function storedSessionOf(orderId: string): Promise<{ sessionId: string | null } | null> {
  if (!db) throw new Error('No database: the order cannot be read.')
  const [row] = await db.select({ sessionId: orders.stripeSessionId }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row ?? null
}

/**
 * The order's payment link as its whole address on the payment link base (payAddress, payBaseUrl), or null when
 * it has none (or there is no such order). The one read of a token for a page: the order's page, guarded by
 * `orders`, hands it to the Payment link card as its own prop. Never put it on Order or any other type the
 * pages share. Throws with no base (requirePayBaseUrl).
 */
export async function payLinkOf(orderId: string): Promise<string | null> {
  if (!db) throw new Error('No database: the order cannot be read.')
  const [row] = await db.select({ token: orders.payToken }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row?.token ? payAddress(requirePayBaseUrl(), row.token) : null
}

/**
 * An order found by its pay token, as the checkout reads it: the order, the marker its new session is kept by, the
 * session stored, and the order's own status token (a bearer: the website's page returns the customer to the done
 * page by it, and it is the receipt's; null on an order from before orders had one. Never on PayOrder, which a page holds).
 */
export type PayRead = { order: PayOrder; marker: string; sessionId: string | null; statusToken: string | null }

// The one row, checked as it comes back: amounts and states as the schema keeps them
const payRow = z.object({
  id: z.string(),
  number: z.coerce.number().int(),
  customer_email: z.string(),
  delivery: z.enum(DELIVERIES),
  shipping_cents: z.coerce.number().int(),
  tax_cents: z.coerce.number().int(),
  paid_day: z.string().nullable(),
  paid_via: z.enum(PAID_VIAS).nullable(),
  cancelled: z.boolean(),
  pending_ms: z.coerce.number().nullable(),
  stripe_paid_cents: z.coerce.number().int().nullable(),
  refunded_cents: z.coerce.number().int().nullable(),
  discount_cents: z.coerce.number().int(),
  stripe_session_id: z.string().nullable(),
  status_token: z.string().nullable(),
  marker: z.string(),
  items: z.string(),
})
const payItems = z.array(z.object({ title: z.string(), quantity: z.number().int(), unitCents: z.number().int() }))

/**
 * The order whose payment link is this token, with its lines, in one statement (so the lines are the ones of
 * the order as `marker` stamps it), or null: a token that is not a pay token is never looked up, and one that
 * finds nothing (never existed, replaced, turned off) is null too. Reads no name and no address; the email is
 * read only for the Stripe session. Never log the token. Throws with no database or a failed read.
 */
export async function readPayOrder(token: string): Promise<PayRead | null> {
  if (!PAY_TOKEN.test(token)) return null
  if (!db) throw new Error('No database: the order cannot be read.')
  const result = await db.execute(sql`
    select o.id, o.number, o.customer_email, o.delivery, o.shipping_cents, o.tax_cents, o.paid_day::text as paid_day,
      o.paid_via, o.cancelled_at is not null as cancelled,
      (extract(epoch from o.payment_pending_at) * 1000)::float8 as pending_ms,
      o.stripe_paid_cents, o.refunded_cents, o.discount_cents, o.stripe_session_id, o.status_token, o.updated_at::text as marker,
      coalesce((
        select json_agg(json_build_object('title', i.title, 'quantity', i.quantity, 'unitCents', i.unit_cents) order by i.position, i.created_at)
        from order_items i where i.order_id = o.id
      ), '[]'::json)::text as items
    from orders o where o.pay_token = ${token}
    limit 1`)
  const [found] = result.rows
  if (!found) return null
  const row = payRow.parse(found)
  return {
    order: {
      id: row.id,
      number: row.number,
      customerEmail: row.customer_email,
      delivery: row.delivery,
      shippingCents: row.shipping_cents,
      taxCents: row.tax_cents,
      paidDay: row.paid_day,
      paidVia: row.paid_via,
      cancelled: row.cancelled,
      paymentPendingAt: row.pending_ms === null ? null : new Date(row.pending_ms),
      stripePaidCents: row.stripe_paid_cents,
      refundedCents: row.refunded_cents,
      discountCents: row.discount_cents,
      items: payItems.parse(JSON.parse(row.items)),
    },
    marker: row.marker,
    sessionId: row.stripe_session_id,
    statusToken: row.status_token,
  }
}

/**
 * What a customer's payment link shows (payViewOf): closed, and nothing read, with payments off or the publishable
 * key missing or of the other mode (publishableKeyProblem); otherwise the
 * order the token finds, with the Stripe Tax switch the checkout uses. No name, email or address is on it. A
 * failed read throws a plain error with fixed words, never the query's (which hold the token).
 */
export async function getPayView(token: string): Promise<PayView> {
  // Payments off, or no publishable key of the secret key's mode (no form could mount): the calm closed page
  if (!payments() || publishableKeyProblem() !== null) return payViewOf(null, { tax: false }, false)
  let found: [PayRead | null, { tax: boolean }]
  try {
    found = await Promise.all([readPayOrder(token), getStripeSettings()])
  } catch (error) {
    // A failed query's error carries its params (drizzle's "Failed query: … params: <token>"): never let it on to
    // a log. One fixed line, by the error's name, and a plain error with no cause for the page's error boundary
    console.error(`Pay: the payment link could not be read: ${error instanceof Error ? error.name : 'unknown error'}`)
    throw new Error('The payment link could not be read.')
  }
  const [read, settings] = found
  return payViewOf(read?.order ?? null, settings, true, (read?.sessionId ?? null) !== null)
}
