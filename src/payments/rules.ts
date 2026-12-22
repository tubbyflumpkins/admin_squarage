import { MAX_ORDER_CENTS, TOO_MUCH, totalsOf } from '@/orders/money'
import type { Order, OrderItem } from '@/orders/order'
import { MIN_CHARGE_CENTS } from './payment'
import { STRIPE_LINES_MAX, stripeLineCount } from './session'

// Who may pay through a link, and money Stripe took where it should not have. Pure and client-safe.

export const LINK_PAID = 'This order is paid.'
export const LINK_CANCELLED = 'This order is cancelled.'
export const LINK_NO_ITEMS = 'Add an item first.'
export const LINK_UNDER_MINIMUM = 'The total is under 50 cents.'
export const LINK_CLEARING = 'A bank payment is clearing.'
export const LINK_TOO_MANY = 'This order has too many items for a payment link.'
export const LINK_TOO_LARGE = 'The total is too large for a payment link.'
export const LINK_STRIPE_HOLDS = 'Stripe holds a payment for this order. Refund it first.'
export const LINK_DISCOUNTED = 'This order was paid with a discount code. A payment link would charge the full price.'

/** The most a link may ask for: Stripe's most for a bank payment in US dollars, $999,999.99 (8 digits of cents). */
export const LINK_MAX_CENTS = 99_999_999

/** What linkProblem reads of an order. */
export type LinkOrder = Pick<Order, 'paidDay' | 'cancelled' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents' | 'delivery' | 'shippingCents' | 'taxCents' | 'discountCents'> & {
  items: readonly Pick<OrderItem, 'quantity' | 'unitCents'>[]
}

/**
 * Why an order may not have a payment link, or null when it may: it is not cancelled, not paid, has no bank
 * payment clearing, Stripe holds none of its money (stripeHolds: a stray payment not all refunded, which a new
 * payment would otherwise write over), holds no discount (LINK_DISCOUNTED: only the website's checkout takes a
 * code, so such an order was paid there, and the pay page charges the lines, shipping and tax in full; an order
 * read without a discount holds none), has at least one line, totals from MIN_CHARGE_CENTS to LINK_MAX_CENTS (past MAX_ORDER_CENTS
 * the orders' own words, though their writes refuse such a total, so a link never meets it), and makes no more Stripe lines than a
 * session takes (stripeLineCount, with the Stripe Tax switch `settings.tax`: off, a typed tax is a line; on, a
 * pickup's typed amount is). The link's write
 * (setPayToken, statements.ts) holds the same rule in its WHERE: change both together.
 */
export function linkProblem(order: LinkOrder, settings: { tax: boolean }): string | null {
  if (order.cancelled) return LINK_CANCELLED
  if (order.paidDay !== null) return LINK_PAID
  if (order.paymentPendingAt !== null) return LINK_CLEARING
  if (stripeHolds(order)) return LINK_STRIPE_HOLDS
  if ((order.discountCents ?? 0) > 0) return LINK_DISCOUNTED
  if (order.items.length === 0) return LINK_NO_ITEMS
  // What the pay page charges: the lines, shipping and tax, in full (no order with a discount comes this far)
  const { totalCents } = totalsOf({ items: order.items, shippingCents: order.shippingCents, taxCents: order.taxCents })
  if (totalCents < MIN_CHARGE_CENTS) return LINK_UNDER_MINIMUM
  if (totalCents > MAX_ORDER_CENTS) return TOO_MUCH
  if (totalCents > LINK_MAX_CENTS) return LINK_TOO_LARGE
  if (stripeLineCount(order, settings) > STRIPE_LINES_MAX) return LINK_TOO_MANY
  return null
}

export const STRIPE_HOLDS_PAYMENT = 'Stripe took this payment. Refund it first.'
export const STRIPE_HOLDS_ORDER = 'Stripe holds a payment for this order. Cancel it instead.'

/**
 * Whether Stripe holds money of this order: it took some and has not refunded all of it. Such an order is not
 * marked not paid after all (STRIPE_HOLDS_PAYMENT; unpayOrder holds the same rule in its WHERE: change both
 * together), nor deleted. Refunded in full, it holds none.
 */
export function stripeHolds(order: Pick<Order, 'stripePaidCents' | 'refundedCents'>): boolean {
  return (order.stripePaidCents ?? 0) > (order.refundedCents ?? 0)
}

/**
 * Whether an order may not be deleted for Stripe's sake (STRIPE_HOLDS_ORDER): a bank payment is clearing, the
 * order holds a Stripe payment that has taken nothing yet (`stripePaymentWaiting`: a bank payment someone
 * stopped waiting for, whose late success must still find the order), or Stripe holds its money (stripeHolds).
 * deleteOrderRows holds the same rule in its WHERE: change both together.
 */
export function stripeKeepsOrder(order: Pick<Order, 'paymentPendingAt' | 'stripePaymentWaiting' | 'stripePaidCents' | 'refundedCents'>): boolean {
  return order.paymentPendingAt !== null || order.stripePaymentWaiting || stripeHolds(order)
}

/**
 * Money Stripe took on an order whose payment is not Stripe's: the order was paid another way (or is not paid),
 * or it is cancelled. What it took, what of that was refunded, and what is left to refund. Null when Stripe took
 * nothing, took it for this order, or it has all been refunded (settled). Nothing is refunded by itself: the
 * order says so and a person refunds it, with Refund on that line of the order's page (refundOffer, refund.ts:
 * every order Stripe holds money of gets Refund, whatever way the order itself was paid).
 */
export function strayPayment(
  order: Pick<Order, 'paidVia' | 'cancelled' | 'stripePaidCents' | 'refundedCents'>,
): { takenCents: number; refundedCents: number; leftCents: number } | null {
  if (order.stripePaidCents === null) return null
  const refundedCents = order.refundedCents ?? 0
  const leftCents = order.stripePaidCents - refundedCents
  if (leftCents <= 0) return null
  return order.paidVia !== 'stripe' || order.cancelled ? { takenCents: order.stripePaidCents, refundedCents, leftCents } : null
}

/**
 * On an order Stripe paid (and not cancelled), what Stripe took when it is not the order's total: Stripe took
 * another amount (the webhook pays the order all the same, as the money was taken: outcome `paid_differs`), or
 * the order changed after it was paid. The total is after the order's discount, so a website order paid with a
 * discount code agrees. Null when they agree, or when the payment is not the order's own (then it
 * is a stray payment, above). Said in red on the Money card, beside the stray payment's line.
 */
export function stripeDifference(
  order: Pick<Order, 'paidVia' | 'cancelled' | 'stripePaidCents' | 'shippingCents' | 'taxCents' | 'discountCents'> & { items: readonly Pick<OrderItem, 'quantity' | 'unitCents'>[] },
): { takenCents: number; totalCents: number } | null {
  if (order.paidVia !== 'stripe' || order.cancelled || order.stripePaidCents === null) return null
  const { totalCents } = totalsOf(order)
  return order.stripePaidCents === totalCents ? null : { takenCents: order.stripePaidCents, totalCents }
}
