import { MAX_ORDER_CENTS, lineCents, revenueCents, totalsOf } from './money'

test('a line is its quantity times its price each', () => {
  expect(lineCents({ quantity: 2, unitCents: 45_000 })).toBe(90_000)
  expect(lineCents({ quantity: 1, unitCents: 6_050 })).toBe(6_050)
})

test('two lines, shipping and no tax: the subtotal is the lines, the total adds shipping and tax', () => {
  const totals = totalsOf({
    items: [
      { quantity: 2, unitCents: 45_000 },
      { quantity: 1, unitCents: 6_050 },
    ],
    shippingCents: 8_000,
    taxCents: 0,
  })
  expect(totals).toEqual({ subtotalCents: 96_050, shippingCents: 8_000, taxCents: 0, totalCents: 104_050 })
})

test('an empty order is all zeros', () => {
  expect(totalsOf({ items: [], shippingCents: 0, taxCents: 0 })).toEqual({ subtotalCents: 0, shippingCents: 0, taxCents: 0, totalCents: 0 })
})

test('tax counts in the total', () => {
  expect(totalsOf({ items: [{ quantity: 1, unitCents: 10_000 }], shippingCents: 0, taxCents: 925 }).totalCents).toBe(10_925)
})

test('the most an order can hold is $9,999,999.99', () => {
  expect(MAX_ORDER_CENTS).toBe(999_999_999)
})

// Revenue: what the studio keeps of an order, after what Stripe refunded

const sold = { items: [{ quantity: 2, unitCents: 45_000 }], shippingCents: 8_000, taxCents: 2_000, paidVia: 'stripe', refundedCents: null } as const

test('with nothing refunded, revenue is the total', () => {
  expect(revenueCents(sold)).toBe(100_000)
  expect(revenueCents({ ...sold, refundedCents: 0 })).toBe(100_000)
})

test('a part refund comes off the total', () => {
  expect(revenueCents({ ...sold, refundedCents: 30_000 })).toBe(70_000)
})

test('a refund of all of it, or more, leaves nothing, never less', () => {
  expect(revenueCents({ ...sold, refundedCents: 100_000 })).toBe(0)
  expect(revenueCents({ ...sold, refundedCents: 100_001 })).toBe(0)
})

test('a refund of a stray Stripe payment on an order paid another way does not come off it', () => {
  expect(revenueCents({ ...sold, paidVia: 'transfer', refundedCents: 30_000 })).toBe(100_000)
  expect(revenueCents({ ...sold, paidVia: null, refundedCents: 30_000 })).toBe(100_000)
})

// A discount: what Stripe took off for a discount code on the website's checkout (orders.discount_cents)

test('a discount comes off the total, never the subtotal, the shipping or the tax; none is no change', () => {
  const lines = { items: [{ quantity: 2, unitCents: 25_000 }], shippingCents: 1_500, taxCents: 372 }
  expect(totalsOf({ ...lines, discountCents: 5_000 })).toEqual({ subtotalCents: 50_000, shippingCents: 1_500, taxCents: 372, totalCents: 46_872 })
  expect(totalsOf({ ...lines, discountCents: 0 })).toEqual(totalsOf(lines))
  expect(totalsOf({ ...lines, discountCents: undefined }).totalCents).toBe(51_872)
})

test('a total is never below zero, whatever the discount, as the customer is shown it', () => {
  expect(totalsOf({ items: [{ quantity: 1, unitCents: 1_000 }], shippingCents: 0, taxCents: 0, discountCents: 999_999 }).totalCents).toBe(0)
})

test('revenue is after the discount: the studio never had what was taken off', () => {
  expect(revenueCents({ ...sold, discountCents: 9_000 })).toBe(91_000)
  expect(revenueCents({ ...sold, discountCents: 9_000, refundedCents: 1_000 })).toBe(90_000)
})
