import type { PickableProduct } from '@/catalog/catalog'
import type { OrderItem } from './order'
import { draftOf, draftTotals, pickedLine, receiptInput, receiptView, sameDraft, stripeWarning, typedLine, withoutLine } from './receipt'

const item = (over: Partial<OrderItem> = {}): OrderItem => ({
  id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false, state: 'to_build', taskId: null, productId: null, ...over,
})
const order = { items: [item(), item({ id: 'i2', title: 'Lamp', collection: '', quantity: 1, unitCents: 9_000, fromStock: true, productId: 'p9' })], shippingCents: 4_500, taxCents: 7_125 }
const chuck: PickableProduct = {
  id: 'p1', title: 'The Chuck', collectionTitle: 'Tiled', onWebsite: true, leadPhoto: null,
  variants: [{ id: 'v1', optionValues: ['Yellow'], priceCents: 45_000, forSale: true }, { id: 'v2', optionValues: ['Oak', 'Large'], priceCents: 55_000, forSale: true }],
}
const holly: PickableProduct = { id: 'p2', title: 'The Holly', collectionTitle: null, onWebsite: false, leadPhoto: null, variants: [{ id: 'v3', optionValues: [], priceCents: 30_000, forSale: false }] }

test('the form opens with the order\'s lines as they are stored, nothing removed', () => {
  expect(draftOf(order)).toEqual({
    lines: [
      { key: 'i1', id: 'i1', variantId: null, productId: null, title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false },
      { key: 'i2', id: 'i2', variantId: null, productId: 'p9', title: 'Lamp', collection: '', quantity: 1, unitCents: 9_000, fromStock: true },
    ],
    removed: [],
    shippingCents: 4_500,
    taxCents: 7_125,
  })
})

test('a typed line is one of it with its price still to fill', () => {
  expect(typedLine('new-1')).toEqual({ key: 'new-1', id: null, variantId: null, productId: null, title: '', collection: '', quantity: 1, unitCents: null, fromStock: false })
})

test('a picked line is filled from the product and its variant, and remembers the variant', () => {
  expect(pickedLine('new-1', [chuck, holly], 'v2')).toEqual({ key: 'new-1', id: null, variantId: 'v2', productId: 'p1', title: 'The Chuck, Oak / Large', collection: 'Tiled', quantity: 1, unitCents: 55_000, fromStock: false })
  expect(pickedLine('new-2', [chuck, holly], 'v3')).toMatchObject({ title: 'The Holly', collection: '', unitCents: 30_000, productId: 'p2', variantId: 'v3' })
  expect(pickedLine('new-3', [chuck, holly], 'gone')).toBeNull()
})

test('taking a stored line out remembers it as removed; a line the form added is simply dropped', () => {
  const draft = { ...draftOf(order), lines: [...draftOf(order).lines, typedLine('new-1')] }
  const withoutStored = withoutLine(draft, 'i1')
  expect(withoutStored.lines.map((line) => line.key)).toEqual(['i2', 'new-1'])
  expect(withoutStored.removed).toEqual(['i1'])
  const withoutNew = withoutLine(withoutStored, 'new-1')
  expect(withoutNew.lines.map((line) => line.key)).toEqual(['i2'])
  expect(withoutNew.removed).toEqual(['i1'])
  expect(withoutLine(draft, 'nope')).toBe(draft)
})

test('the form adds up as it is typed, an empty number counted as nothing', () => {
  expect(draftTotals(draftOf(order))).toEqual({ subtotalCents: 99_000, shippingCents: 4_500, taxCents: 7_125, totalCents: 110_625 })
  const half = { lines: [typedLine('new-1'), { ...typedLine('new-2'), quantity: null, unitCents: 500 }], removed: [], shippingCents: null, taxCents: 100 }
  expect(draftTotals(half)).toEqual({ subtotalCents: 0, shippingCents: 0, taxCents: 100, totalCents: 100 })
})

test('sameDraft tells a changed form from one put back as it was', () => {
  const start = draftOf(order)
  expect(sameDraft(start, draftOf(order))).toBe(true)
  expect(sameDraft(start, { ...start, taxCents: 1 })).toBe(false)
  expect(sameDraft(start, withoutLine(start, 'i2'))).toBe(false)
})

test('the save is handed the form as it stands (stored lines by id, new ones with none, a picked one with its variant) and the order as the form opened with it', () => {
  const draft = { ...withoutLine(draftOf(order), 'i2'), lines: [draftOf(order).lines[0], pickedLine('new-1', [chuck], 'v1')!, { ...typedLine('new-2'), title: 'Typed', unitCents: 700 }], shippingCents: null, taxCents: 7_125 }
  expect(receiptInput('o1', draft, draftOf(order), true)).toEqual({
    id: 'o1',
    lines: [
      { id: 'i1', variantId: null, title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false },
      { id: null, variantId: 'v1', title: 'The Chuck, Yellow', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false },
      { id: null, variantId: null, title: 'Typed', collection: '', quantity: 1, unitCents: 700, fromStock: false },
    ],
    removed: ['i2'],
    shippingCents: 0,
    taxCents: 7_125,
    // every stored line it opened with, the removed one too, as they were; never a line the form added
    opened: {
      lines: [
        { id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false },
        { id: 'i2', title: 'Lamp', collection: '', quantity: 1, unitCents: 9_000, fromStock: true },
      ],
      shippingCents: 4_500,
      taxCents: 7_125,
      paid: true,
    },
  })
  expect(receiptInput('o1', draft, draftOf({ items: [], shippingCents: 0, taxCents: 0 }), false).opened).toEqual({ lines: [], shippingCents: 0, taxCents: 0, paid: false })
})

describe('stripeWarning', () => {
  const paid = { paidVia: 'stripe' as const, cancelled: false, stripePaidCents: 86_625 }

  test('on an order Stripe paid, a total other than what it took is said before the save', () => {
    expect(stripeWarning(paid, 90_000)).toBe('Stripe took $866.25. This makes the total $900.00. Nothing is charged or refunded here.')
  })

  test('nothing to say when the total is what Stripe took, or the payment is not the order\'s own', () => {
    expect(stripeWarning(paid, 86_625)).toBeNull()
    expect(stripeWarning({ ...paid, paidVia: 'cash' }, 90_000)).toBeNull()
    expect(stripeWarning({ ...paid, paidVia: null }, 90_000)).toBeNull()
    expect(stripeWarning({ ...paid, cancelled: true }, 90_000)).toBeNull()
    expect(stripeWarning({ ...paid, stripePaidCents: null }, 90_000)).toBeNull()
  })
})

test('the card shows each line with how many at what price, from stock said quietly, then the sums', () => {
  expect(receiptView(order)).toEqual({
    lines: [
      { key: 'i1', title: 'Chuck', detail: '2 × $450.00', amount: '$900.00' },
      { key: 'i2', title: 'Lamp', detail: '1 × $90.00 · From stock', amount: '$90.00' },
    ],
    totals: [
      { label: 'Subtotal', amount: '$990.00' },
      { label: 'Shipping', amount: '$45.00' },
      { label: 'Tax', amount: '$71.25' },
      { label: 'Total', amount: '$1,106.25', strong: true },
    ],
  })
})

// A discount (a code on the website's checkout): Stripe's figure, shown and never edited

test('a discounted order shows the discount as a row of its own between the subtotal and the shipping, and the total is after it', () => {
  expect(receiptView({ ...order, discountCents: 9_900 }).totals).toEqual([
    { label: 'Subtotal', amount: '$990.00' },
    { label: 'Discount', amount: '-$99.00' },
    { label: 'Shipping', amount: '$45.00' },
    { label: 'Tax', amount: '$71.25' },
    { label: 'Total', amount: '$1,007.25', strong: true },
  ])
})

test('the code is named when the order holds one: its text, or the Stripe promotion code id for one made in the Dashboard', () => {
  expect(receiptView({ ...order, discountCents: 9_900, discountCode: 'INVENTED10-AAAAAA' }).totals[1]).toEqual({ label: 'Discount (INVENTED10-AAAAAA)', amount: '-$99.00' })
  expect(receiptView({ ...order, discountCents: 9_900, discountCode: 'promo_invented1' }).totals[1]).toEqual({ label: 'Discount (promo_invented1)', amount: '-$99.00' })
  expect(receiptView({ ...order, discountCents: 9_900, discountCode: '  ' }).totals[1].label).toBe('Discount')
})

test('an order with no discount has no such row, with a code or without', () => {
  for (const more of [{}, { discountCents: 0 }, { discountCents: 0, discountCode: 'INVENTED10-AAAAAA' }, { discountCode: null }]) {
    expect(receiptView({ ...order, ...more }).totals.map((row) => row.label)).toEqual(['Subtotal', 'Shipping', 'Tax', 'Total'])
  }
})

test('the form adds up after the order\'s discount, so a save that changes nothing is the total Stripe took', () => {
  expect(draftTotals(draftOf(order), 9_900)).toEqual({ subtotalCents: 99_000, shippingCents: 4_500, taxCents: 7_125, totalCents: 100_725 })
  expect(draftTotals(draftOf(order), 0)).toEqual(draftTotals(draftOf(order)))
})
