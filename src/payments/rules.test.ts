import { MAX_ORDER_CENTS } from '@/orders/money'
import { linkProblem, strayPayment } from './rules'

const open = {
  paidDay: null,
  cancelled: false,
  paymentPendingAt: null,
  shippingCents: 0,
  taxCents: 0,
  items: [{ quantity: 1, unitCents: 45_000 }],
} as const

test('an unpaid order with a line and a total from 50 cents may have a link', () => {
  expect(linkProblem(open)).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 50 }] })).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 0 }], shippingCents: 30, taxCents: 20 })).toBeNull()
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: MAX_ORDER_CENTS }] })).toBeNull()
})

test('49 cents is under what Stripe charges', () => {
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 49 }] })).toBe('The total is under 50 cents.')
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: 0 }], shippingCents: 49 })).toBe('The total is under 50 cents.')
})

test('no line, no link', () => {
  expect(linkProblem({ ...open, items: [] })).toBe('Add an item first.')
  expect(linkProblem({ ...open, items: [], shippingCents: 5_000 })).toBe('Add an item first.')
})

test('a paid order, a cancelled one, and one whose bank payment is clearing have none', () => {
  expect(linkProblem({ ...open, paidDay: '2026-12-01' })).toBe('This order is paid.')
  expect(linkProblem({ ...open, cancelled: true })).toBe('This order is cancelled.')
  expect(linkProblem({ ...open, paymentPendingAt: new Date('2026-12-10T15:00:00Z') })).toBe('A bank payment is clearing.')
})

test('cancelled is said first, then paid', () => {
  expect(linkProblem({ ...open, cancelled: true, paidDay: '2026-12-01', items: [] })).toBe('This order is cancelled.')
  expect(linkProblem({ ...open, paidDay: '2026-12-01', paymentPendingAt: new Date('2026-12-10T15:00:00Z'), items: [] })).toBe('This order is paid.')
})

test('past what an order can hold, no link', () => {
  expect(linkProblem({ ...open, items: [{ quantity: 1, unitCents: MAX_ORDER_CENTS }], shippingCents: 1 })).toBe('That is more than an order can hold.')
})

const paid = { paidVia: 'stripe', cancelled: false, stripePaidCents: 45_000 } as const

test('no stray payment when Stripe paid the order, or took nothing', () => {
  expect(strayPayment(paid)).toBeNull()
  expect(strayPayment({ paidVia: null, cancelled: false, stripePaidCents: null })).toBeNull()
  expect(strayPayment({ paidVia: 'cash', cancelled: true, stripePaidCents: null })).toBeNull()
})

test('Stripe took money on an order paid another way, or not paid at all: stray', () => {
  expect(strayPayment({ ...paid, paidVia: 'transfer' })).toEqual({ cents: 45_000 })
  expect(strayPayment({ ...paid, paidVia: null })).toEqual({ cents: 45_000 })
  expect(strayPayment({ ...paid, paidVia: 'cash', stripePaidCents: 0 })).toEqual({ cents: 0 })
})

test('Stripe took money on a cancelled order: stray, even one Stripe paid', () => {
  expect(strayPayment({ ...paid, cancelled: true })).toEqual({ cents: 45_000 })
})
