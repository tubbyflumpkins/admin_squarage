import { LINK_MAX_CENTS } from './rules'
import { payViewOf, type PayOrder } from './view'

// What the customer's page shows of an order, from the order as read by its token. Never a name, an email or
// an address: PayOrder carries none but the email Stripe is sent, and the view drops it.

const order: PayOrder = {
  id: 'order-1',
  number: 1042,
  customerEmail: 'buyer@example.com',
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 4_180,
  paidDay: null,
  paidVia: null,
  cancelled: false,
  paymentPendingAt: null,
  stripePaidCents: null,
  refundedCents: null,
  items: [
    { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
    { title: 'Warped shelf', quantity: 1, unitCents: 185_050 },
  ],
}
const off = { tax: false }
const on = { tax: true }

test('an unpaid order that may be paid by link is open: its number, lines, shipping, typed tax and total', () => {
  expect(payViewOf(order, off, true)).toEqual({
    state: 'open',
    number: 1042,
    lines: [
      { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
      { title: 'Warped shelf', quantity: 1, unitCents: 185_050 },
    ],
    shippingCents: 12_500,
    taxCents: 4_180,
    totalCents: 90_000 + 185_050 + 12_500 + 4_180,
    sessionStored: false,
  })
})

test('whether a session is stored is said as a yes or no, never its id', () => {
  expect(payViewOf(order, off, true, true)).toMatchObject({ state: 'open', sessionStored: true })
  expect(payViewOf(order, off, true, false)).toMatchObject({ state: 'open', sessionStored: false })
  expect(Object.keys(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'cash' }, off, true, true))).toEqual(['state', 'number'])
})

test('with Stripe Tax on, the typed tax is not charged: no tax, and the total is before tax', () => {
  expect(payViewOf(order, on, true)).toMatchObject({ state: 'open', taxCents: null, totalCents: 90_000 + 185_050 + 12_500 })
})

test('the view holds no email, name or address, and nothing of the order but its number and money', () => {
  const text = JSON.stringify(payViewOf(order, off, true))
  expect(text).not.toContain('buyer@example.com')
  expect(text).not.toContain('order-1')
  expect(Object.keys(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'stripe' }, off, true))).toEqual(['state', 'number'])
})

test('paid, refunded in full, and clearing say only so, with the number', () => {
  expect(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'cash' }, off, true)).toEqual({ state: 'paid', number: 1042 })
  expect(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'stripe', stripePaidCents: 100, refundedCents: 50 }, off, true)).toEqual({ state: 'paid', number: 1042 })
  expect(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'stripe', stripePaidCents: 100, refundedCents: 100 }, off, true)).toEqual({ state: 'refunded', number: 1042 })
  expect(payViewOf({ ...order, paymentPendingAt: new Date('2026-12-10T15:00:00Z') }, off, true)).toEqual({ state: 'clearing', number: 1042 })
})

test('no order (an unknown, replaced or malformed token), a cancelled one, or payments off: closed, and nothing else', () => {
  expect(payViewOf(null, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, cancelled: true }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, cancelled: true, paidDay: '2026-12-01', paidVia: 'cash' }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf(order, off, false)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, paidDay: '2026-12-01', paidVia: 'cash' }, off, false)).toEqual({ state: 'closed' })
})

test('an order that holds a discount is closed: the page would charge the full price', () => {
  expect(payViewOf({ ...order, discountCents: 4_500 }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, discountCents: 0 }, off, true)).toMatchObject({ state: 'open' })
})

test('an unpaid order that may no longer have a link is closed: no lines, under 50 cents, too large, too many lines', () => {
  expect(payViewOf({ ...order, items: [] }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, items: [{ title: 'Pin', quantity: 1, unitCents: 49 }], shippingCents: 0, taxCents: 0 }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, items: [{ title: 'Big', quantity: 1, unitCents: LINK_MAX_CENTS }] }, off, true)).toEqual({ state: 'closed' })
  const many = Array.from({ length: 100 }, () => ({ title: 'Leg', quantity: 1, unitCents: 100 }))
  expect(payViewOf({ ...order, items: many }, off, true)).toEqual({ state: 'closed' })
  expect(payViewOf({ ...order, items: many }, on, true)).toMatchObject({ state: 'open' })
})
