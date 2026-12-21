import { totalsOf } from '@/orders/money'
import type { Order, OrderItem } from '@/orders/order'
import { orderStatus } from '@/orders/rules'
import { linkProblem } from './rules'
import type { SessionOrder } from './session'

// What a customer's payment link shows. Pure and client-safe: no database, no Stripe.

/** An order as its pay token finds it: what the page and the checkout read. Never a name or an address. */
export type PayOrder = SessionOrder &
  Pick<Order, 'number' | 'paidDay' | 'paidVia' | 'cancelled' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents' | 'discountCents'> & {
    items: readonly Pick<OrderItem, 'title' | 'quantity' | 'unitCents'>[]
  }

/** One line as the customer reads it. */
export type PayLine = Pick<OrderItem, 'title' | 'quantity' | 'unitCents'>

/**
 * What the customer's page shows. `open`: the order may be paid by this link; `taxCents` is null with Stripe Tax
 * on (Stripe works it out at checkout, and the total is before tax); `sessionStored` whether the order holds a
 * Checkout Session (yes or no, never its id), which is what lets "back from Stripe" say it is confirming. `clearing`, `paid`, `refunded`: only the
 * number and the words. `closed`: nothing at all, the same for every reason.
 */
export type PayView =
  | { state: 'open'; number: number; lines: PayLine[]; shippingCents: number; taxCents: number | null; totalCents: number; sessionStored: boolean }
  | { state: 'clearing' | 'paid' | 'refunded'; number: number }
  | { state: 'closed' }

const CLOSED: PayView = { state: 'closed' }

/**
 * The view of an order found by its pay token. Closed, and nothing else, for no order (a token that never
 * existed, was replaced or is malformed), a cancelled order, payments off (`connected` false), and an unpaid
 * order linkProblem now refuses (no line, under 50 cents, too large, too many lines, a discount held). The settings are the ones
 * the checkout builds its session with, so the page never offers a form the checkout would refuse.
 */
export function payViewOf(order: PayOrder | null, settings: { tax: boolean }, connected: boolean, sessionStored = false): PayView {
  if (!order || !connected || order.cancelled) return CLOSED
  const { number } = order
  // The orders' own rule for refunded; the lines' states do not bear on it (delivered or not, it is paid)
  if (order.paidDay !== null) return { state: orderStatus({ ...order, items: [] }) === 'refunded' ? 'refunded' : 'paid', number }
  if (order.paymentPendingAt !== null) return { state: 'clearing', number }
  if (linkProblem(order, settings) !== null) return CLOSED
  const taxCents = settings.tax ? null : order.taxCents
  const { totalCents } = totalsOf({ items: order.items, shippingCents: order.shippingCents, taxCents: taxCents ?? 0 })
  return {
    state: 'open',
    number,
    lines: order.items.map(({ title, quantity, unitCents }) => ({ title, quantity, unitCents })),
    shippingCents: order.shippingCents,
    taxCents,
    totalCents,
    sessionStored,
  }
}
