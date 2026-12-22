import { PgDialect } from 'drizzle-orm/pg-core'
import { MAX_ORDER_CENTS } from '@/orders/money'
import { setPayToken } from './statements'
import { LINK_MAX_CENTS, linkProblem, strayPayment, stripeDifference, stripeHolds, stripeKeepsOrder } from './rules'

const open = {
  paidDay: null,
  cancelled: false,
  paymentPendingAt: null,
  stripePaidCents: null,
  refundedCents: null,
  delivery: 'shipping',
  shippingCents: 0,
  taxCents: 0,
  items: [{ quantity: 1, unitCents: 45_000 }],
} as const
const off = { tax: false }

test('an unpaid order with a line and a total from 50 cents may have a link', () => {
  expect(linkProblem(open, off)).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 50 }] }, off)).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 0 }], shippingCents: 30, taxCents: 20 }, off)).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: LINK_MAX_CENTS }] }, off)).toBeNull()
})

test('past Stripe\'s most for a bank payment, $999,999.99, no link', () => {
  expect(LINK_MAX_CENTS).toBe(99_999_999)
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: LINK_MAX_CENTS }], shippingCents: 1 }, off)).toBe('The total is too large for a payment link.')
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: MAX_ORDER_CENTS }] }, off)).toBe('The total is too large for a payment link.')
})

test('49 cents is under what Stripe charges', () => {
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 49 }] }, off)).toBe('The total is under 50 cents.')
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 0 }], shippingCents: 49 }, off)).toBe('The total is under 50 cents.')
})

test('no line, no link', () => {
  expect(linkProblem({ ...open, items: [] }, off)).toBe('Add an item first.')
  expect(linkProblem({ ...open, items: [], shippingCents: 5_000 }, off)).toBe('Add an item first.')
})

test('a paid order, a cancelled one, and one whose bank payment is clearing have none', () => {
  expect(linkProblem({ ...open, paidDay: '2026-12-01' }, off)).toBe('This order is paid.')
  expect(linkProblem({ ...open, cancelled: true }, off)).toBe('This order is cancelled.')
  expect(linkProblem({ ...open, paymentPendingAt: new Date('2026-12-10T15:00:00Z') }, off)).toBe('A bank payment is clearing.')
})

test('cancelled is said first, then paid', () => {
  expect(linkProblem({ ...open, cancelled: true, paidDay: '2026-12-01', items: [] }, off)).toBe('This order is cancelled.')
  expect(linkProblem({ ...open, paidDay: '2026-12-01', paymentPendingAt: new Date('2026-12-10T15:00:00Z'), items: [] }, off)).toBe('This order is paid.')
})

test('past what an order can hold, no link', () => {
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: MAX_ORDER_CENTS }], shippingCents: 1 }, off)).toBe('That is more than an order can hold.')
})

const paid = { paidVia: 'stripe', cancelled: false, stripePaidCents: 45_000, refundedCents: null } as const

test('no stray payment when Stripe paid the order, or took nothing', () => {
  expect(strayPayment(paid)).toBeNull()
  expect(strayPayment({ paidVia: null, cancelled: false, stripePaidCents: null, refundedCents: null })).toBeNull()
  expect(strayPayment({ paidVia: 'cash', cancelled: true, stripePaidCents: null, refundedCents: null })).toBeNull()
})

test('Stripe took money on an order paid another way, or not paid at all: stray', () => {
  expect(strayPayment({ ...paid, paidVia: 'transfer' })).toEqual({ takenCents: 45_000, refundedCents: 0, leftCents: 45_000 })
  expect(strayPayment({ ...paid, paidVia: null })).toEqual({ takenCents: 45_000, refundedCents: 0, leftCents: 45_000 })
})

test('Stripe took money on a cancelled order: stray, even one Stripe paid', () => {
  expect(strayPayment({ ...paid, cancelled: true })).toEqual({ takenCents: 45_000, refundedCents: 0, leftCents: 45_000 })
})

test('past the 100 lines Stripe takes, no link: the typed tax is a line of its own unless Stripe works it out', () => {
  const lines = (n: number) => Array.from({ length: n }, () => ({ quantity: 1, unitCents: 100 }))
  expect(linkProblem({ ...open, items: lines(100) }, off)).toBeNull()
  expect(linkProblem({ ...open, items: lines(101) }, off)).toBe('This order has too many items for a payment link.')
  expect(linkProblem({ ...open, items: lines(100), taxCents: 500 }, off)).toBe('This order has too many items for a payment link.')
  expect(linkProblem({ ...open, items: lines(100), taxCents: 500 }, { tax: true })).toBeNull()
})

test("past the 100 lines Stripe takes, no link: a pickup's typed amount is a line of its own while Stripe works the tax out", () => {
  const lines = (n: number) => Array.from({ length: n }, () => ({ quantity: 1, unitCents: 100 }))
  const pickup = { ...open, delivery: 'pickup' as const, shippingCents: 2_500 }
  expect(linkProblem({ ...pickup, items: lines(99) }, { tax: true })).toBeNull()
  expect(linkProblem({ ...pickup, items: lines(100) }, { tax: true })).toBe('This order has too many items for a payment link.')
  // The switch off: the amount is the session's option, as it always was
  expect(linkProblem({ ...pickup, items: lines(100) }, off)).toBeNull()
  // No amount, or not a pickup: no line
  expect(linkProblem({ ...pickup, shippingCents: 0, items: lines(100) }, { tax: true })).toBeNull()
  expect(linkProblem({ ...pickup, delivery: 'local_delivery', items: lines(100) }, { tax: true })).toBeNull()
})

test('a stray payment refunded in full, or one of $0, is settled: nothing to say', () => {
  expect(strayPayment({ ...paid, paidVia: 'cash', stripePaidCents: 0 })).toBeNull()
  expect(strayPayment({ ...paid, paidVia: 'cash', refundedCents: 45_000 })).toBeNull()
  expect(strayPayment({ ...paid, cancelled: true, refundedCents: 50_000 })).toBeNull()
  // Part refunded: the rest is still to refund
  expect(strayPayment({ ...paid, paidVia: 'cash', refundedCents: 5_000 })).toEqual({ takenCents: 45_000, refundedCents: 5_000, leftCents: 40_000 })
})

describe('stripeDifference', () => {
  // Lines $900 + shipping $50 + tax $50: a total of $1,000
  const stripePaid = {
    paidVia: 'stripe', cancelled: false, stripePaidCents: 100_000, items: [{ quantity: 2, unitCents: 45_000 }], shippingCents: 5_000, taxCents: 5_000,
  } as const

  test('Stripe paid the order its total: nothing to say', () => {
    expect(stripeDifference(stripePaid)).toBeNull()
  })

  test('Stripe paid the order another amount than its total (taken, or the total changed since): both', () => {
    expect(stripeDifference({ ...stripePaid, stripePaidCents: 95_000 })).toEqual({ takenCents: 95_000, totalCents: 100_000 })
    expect(stripeDifference({ ...stripePaid, shippingCents: 7_500 })).toEqual({ takenCents: 100_000, totalCents: 102_500 })
  })

  test('only on an order Stripe paid and not cancelled: otherwise it is a stray payment, or none', () => {
    expect(stripeDifference({ ...stripePaid, stripePaidCents: 1, paidVia: 'cash' })).toBeNull()
    expect(stripeDifference({ ...stripePaid, stripePaidCents: 1, paidVia: null })).toBeNull()
    expect(stripeDifference({ ...stripePaid, stripePaidCents: 1, cancelled: true })).toBeNull()
    expect(stripeDifference({ ...stripePaid, stripePaidCents: null })).toBeNull()
  })
})

test('linkProblem: no link while Stripe holds money of the order (a stray payment), until it is refunded in full', () => {
  const HOLDS = 'Stripe holds a payment for this order. Refund it first.'
  expect(linkProblem({ ...open, stripePaidCents: 125_000 }, off)).toBe(HOLDS)
  expect(linkProblem({ ...open, stripePaidCents: 125_000, refundedCents: 25_000 }, off)).toBe(HOLDS)
  expect(linkProblem({ ...open, stripePaidCents: 125_000, refundedCents: 125_000 }, off)).toBeNull()
  // A stray on an order left with no lines: still the money first
  expect(linkProblem({ ...open, stripePaidCents: 125_000, items: [] }, off)).toBe(HOLDS)
})

test('stripeHolds: Stripe took money and has not refunded all of it', () => {
  expect(stripeHolds({ stripePaidCents: null, refundedCents: null })).toBe(false)
  expect(stripeHolds({ stripePaidCents: 125_000, refundedCents: null })).toBe(true)
  expect(stripeHolds({ stripePaidCents: 125_000, refundedCents: 25_000 })).toBe(true)
  expect(stripeHolds({ stripePaidCents: 125_000, refundedCents: 125_000 })).toBe(false)
  expect(stripeHolds({ stripePaidCents: 0, refundedCents: null })).toBe(false)
})

test('stripeKeepsOrder: a bank payment clearing, a payment that has taken nothing yet, or money Stripe holds', () => {
  const none = { paymentPendingAt: null, stripePaymentWaiting: false, stripePaidCents: null, refundedCents: null }
  expect(stripeKeepsOrder(none)).toBe(false)
  expect(stripeKeepsOrder({ ...none, paymentPendingAt: new Date() })).toBe(true)
  // Stop waiting pressed: not clearing, but the payment is still Stripe's, and its success must find the order
  expect(stripeKeepsOrder({ ...none, stripePaymentWaiting: true })).toBe(true)
  expect(stripeKeepsOrder({ ...none, stripePaidCents: 100 })).toBe(true)
  expect(stripeKeepsOrder({ ...none, stripePaidCents: 100, refundedCents: 100 })).toBe(false)
})

describe('a discounted order (a code on the website\'s checkout)', () => {
  // Lines $500, 10% off, shipping $15, no tax: Stripe took $465
  const discounted = { paidVia: 'stripe', cancelled: false, stripePaidCents: 46_500, items: [{ quantity: 2, unitCents: 25_000 }], shippingCents: 1_500, taxCents: 0, discountCents: 5_000 } as const

  test('Stripe took the total after the discount: nothing to say, the order is not marked as differing', () => {
    expect(stripeDifference(discounted)).toBeNull()
  })

  test('without the discount the same payment would differ: the discount is what makes them agree', () => {
    expect(stripeDifference({ ...discounted, discountCents: 0 })).toEqual({ takenCents: 46_500, totalCents: 51_500 })
    expect(stripeDifference({ ...discounted, stripePaidCents: 51_500 })).toEqual({ takenCents: 51_500, totalCents: 46_500 })
  })

  test('an order that holds a discount has no payment link: the pay page charges the lines, shipping and tax, so it would charge the full price', () => {
    const SAYS = 'This order was paid with a discount code. A payment link would charge the full price.'
    expect(linkProblem({ ...open, discountCents: 4_500 }, off)).toBe(SAYS)
    expect(linkProblem({ ...open, discountCents: 1 }, { tax: true })).toBe(SAYS)
    // Said before anything about the total: the total is not what is wrong
    expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 40 }], discountCents: 1 }, off)).toBe(SAYS)
  })

  test('no discount (0, or an order read without one) may have a link as before; a paid or cancelled order says that first', () => {
    expect(linkProblem({ ...open, discountCents: 0 }, off)).toBeNull()
    expect(linkProblem(open, off)).toBeNull()
    expect(linkProblem({ ...open, discountCents: 4_500, paidDay: '2026-12-01' }, off)).toBe('This order is paid.')
    expect(linkProblem({ ...open, discountCents: 4_500, cancelled: true }, off)).toBe('This order is cancelled.')
  })

  test('the link\'s write holds the same rule in its WHERE', () => {
    for (const replace of [false, true]) {
      const { sql } = new PgDialect().sqlToQuery(setPayToken('order-1', 'e2eInventedPayTokenAAA', { replace, tax: false }))
      expect(sql.replace(/\s+/g, ' ')).toContain('and o.discount_cents = 0')
    }
  })
})
