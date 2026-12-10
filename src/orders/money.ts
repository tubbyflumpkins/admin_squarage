// An order's money, in integer cents. Pure and client-safe. Amounts here are never negative.

/** The most an order's total can be: $9,999,999.99, the most one line's price can be. */
export const MAX_ORDER_CENTS = 999_999_999

/** A line's total: its quantity times its price each. */
export function lineCents(item: { quantity: number; unitCents: number }): number {
  return item.quantity * item.unitCents
}

/** The lines added up (the subtotal), and the total with shipping and tax. */
export function totalsOf(order: {
  items: readonly { quantity: number; unitCents: number }[]
  shippingCents: number
  taxCents: number
}): { subtotalCents: number; shippingCents: number; taxCents: number; totalCents: number } {
  const subtotalCents = order.items.reduce((sum, item) => sum + lineCents(item), 0)
  return { subtotalCents, shippingCents: order.shippingCents, taxCents: order.taxCents, totalCents: subtotalCents + order.shippingCents + order.taxCents }
}
