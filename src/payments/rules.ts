import { MAX_ORDER_CENTS, totalsOf } from '@/orders/money'
import type { Order, OrderItem } from '@/orders/order'
import { MIN_CHARGE_CENTS } from './payment'

// Who may pay through a link, and money Stripe took where it should not have. Pure and client-safe.

export const LINK_PAID = 'This order is paid.'
export const LINK_CANCELLED = 'This order is cancelled.'
export const LINK_NO_ITEMS = 'Add an item first.'
export const LINK_UNDER_MINIMUM = 'The total is under 50 cents.'
export const LINK_CLEARING = 'A bank payment is clearing.'
/** The orders' own words for a total past MAX_ORDER_CENTS (their writes refuse one, so a link never meets it). */
export const LINK_TOO_MUCH = 'That is more than an order can hold.'

/** What linkProblem reads of an order. */
export type LinkOrder = Pick<Order, 'paidDay' | 'cancelled' | 'paymentPendingAt' | 'shippingCents' | 'taxCents'> & {
  items: readonly Pick<OrderItem, 'quantity' | 'unitCents'>[]
}

/**
 * Why an order may not have a payment link, or null when it may: it is not cancelled, not paid, has no bank
 * payment clearing, has at least one line, and totals from MIN_CHARGE_CENTS to MAX_ORDER_CENTS.
 */
export function linkProblem(order: LinkOrder): string | null {
  if (order.cancelled) return LINK_CANCELLED
  if (order.paidDay !== null) return LINK_PAID
  if (order.paymentPendingAt !== null) return LINK_CLEARING
  if (order.items.length === 0) return LINK_NO_ITEMS
  const { totalCents } = totalsOf(order)
  if (totalCents < MIN_CHARGE_CENTS) return LINK_UNDER_MINIMUM
  if (totalCents > MAX_ORDER_CENTS) return LINK_TOO_MUCH
  return null
}

/**
 * What Stripe took on an order whose payment is not Stripe's: the order was paid another way (or is not paid),
 * or it is cancelled. Null when Stripe took nothing, or took it for this order. Nothing is refunded by itself:
 * the order says so and a person refunds it in Stripe.
 */
export function strayPayment(order: Pick<Order, 'paidVia' | 'cancelled' | 'stripePaidCents'>): { cents: number } | null {
  if (order.stripePaidCents === null) return null
  return order.paidVia !== 'stripe' || order.cancelled ? { cents: order.stripePaidCents } : null
}
