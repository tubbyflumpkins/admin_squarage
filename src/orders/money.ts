import type { PaidVia } from './order'

// An order's money, in integer cents. Pure and client-safe. Amounts here are never negative.

/** The most an order's total can be: $9,999,999.99, the most one line's price can be. */
export const MAX_ORDER_CENTS = 999_999_999
/** What a person is told when a total would pass MAX_ORDER_CENTS: the orders' actions, and linkProblem. */
export const TOO_MUCH = 'That is more than an order can hold.'

/** A line's total: its quantity times its price each. */
export function lineCents(item: { quantity: number; unitCents: number }): number {
  return item.quantity * item.unitCents
}

/**
 * The lines added up (the subtotal), and the total with shipping and tax, less the order's discount when it has
 * one (`discountCents`: what Stripe took off for a discount code on the website's checkout; absent is none). The
 * subtotal is before the discount. The total is never below zero, as the customer is shown it (customerTotalOf).
 * A caller that must not count a discount (the pay page charges lines, shipping and tax) hands in no discount.
 */
export function totalsOf(order: {
  items: readonly { quantity: number; unitCents: number }[]
  shippingCents: number
  taxCents: number
  discountCents?: number
}): { subtotalCents: number; shippingCents: number; taxCents: number; totalCents: number } {
  const subtotalCents = order.items.reduce((sum, item) => sum + lineCents(item), 0)
  const totalCents = Math.max(0, subtotalCents + order.shippingCents + order.taxCents - (order.discountCents ?? 0))
  return { subtotalCents, shippingCents: order.shippingCents, taxCents: order.taxCents, totalCents }
}

/**
 * What the studio keeps of an order: its total (after a discount) less what Stripe refunded, never below 0. Only a refund of the
 * payment that paid the order counts (paid via Stripe): a stray Stripe payment on an order paid another way was
 * never its revenue, so refunding it takes nothing off.
 */
export function revenueCents(order: Parameters<typeof totalsOf>[0] & { paidVia: PaidVia | null; refundedCents: number | null }): number {
  const refunded = order.paidVia === 'stripe' ? (order.refundedCents ?? 0) : 0
  return Math.max(0, totalsOf(order).totalCents - refunded)
}
