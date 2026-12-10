import { MAX_ORDER_CENTS, lineCents, totalsOf } from './money'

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
