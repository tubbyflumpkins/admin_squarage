import { customerPaymentOf, customerStateOf, customerStepsOf, customerTotalOf, paymentWords, receiptDay, refundedAll, strayStripe, textNumberOf, type CustomerFacts } from './customer'

const facts = (over: Partial<CustomerFacts> = {}): CustomerFacts => ({
  delivery: 'shipping', step: null, stepDays: {}, placedDay: '2026-12-05', paidDay: '2026-12-05', paidVia: 'stripe', cancelled: false, paidCents: 86_625, refundedCents: null, ...over,
})

test('refundedAll: Stripe took money and gave all of it back, whatever else the order says', () => {
  expect(refundedAll({ paidCents: 86_625, refundedCents: 86_625 })).toBe(true)
  expect(refundedAll({ paidCents: 86_625, refundedCents: 90_000 })).toBe(true)
  expect(refundedAll({ paidCents: 86_625, refundedCents: 100 })).toBe(false)
  expect(refundedAll({ paidCents: 86_625, refundedCents: null })).toBe(false)
  expect(refundedAll({ paidCents: null, refundedCents: 500 })).toBe(false)
  expect(refundedAll({ paidCents: 0, refundedCents: 0 })).toBe(false)
  // Stripe was paid for the order, the order is not paid now, or it does not say how it was paid: Stripe's money is the order's
  for (const how of [{ paidDay: '2026-12-05', paidVia: 'stripe' }, { paidDay: null, paidVia: null }, { paidDay: '2026-12-05', paidVia: null }, {}]) {
    expect(strayStripe(how)).toBe(false)
    expect(refundedAll({ paidCents: 5000, refundedCents: 5000, ...how })).toBe(true)
    expect(customerTotalOf({ paidCents: 5000, refundedCents: null, ...how }, 86_625)).toBe(5000)
  }
})

test('a stray Stripe payment on an order paid another way is not the order\'s money: never refunded by it, never its total, never its refund', () => {
  for (const paidVia of ['cash', 'transfer', 'other', 'shopify']) {
    const how = { paidDay: '2026-12-05', paidVia }
    expect(strayStripe(how)).toBe(true)
    expect(refundedAll({ paidCents: 5000, refundedCents: 5000, ...how })).toBe(false)
    expect(customerTotalOf({ paidCents: 5000, refundedCents: null, ...how }, 86_625)).toBe(86_625)
    expect(customerPaymentOf({ paidCents: 5000, refundedCents: 5000, ...how })).toMatchObject({ status: 'paid', refundedCents: 0 })
    expect(customerStateOf(facts({ paidCents: 5000, refundedCents: 5000, ...how }))).toBe('paid')
    expect(customerStepsOf(facts({ paidCents: 5000, refundedCents: 5000, ...how }))).not.toEqual([])
  }
  // No Stripe amount: the lines, shipping and tax less the discount, never below zero
  expect(customerTotalOf({ paidCents: null, refundedCents: null }, 86_625)).toBe(86_625)
  expect(customerTotalOf({ paidCents: null, refundedCents: null }, -5)).toBe(0)
})

test.each([
  ['stripe', 'online'],
  ['shopify', 'online'],
  ['cash', 'cash'],
  ['transfer', 'transfer'],
  ['other', null],
  [null, null],
  ['cheque', null],
])('the payment of an order paid by %s says how as %s, never a company', (paidVia, how) => {
  expect(customerPaymentOf(facts({ paidVia, paidCents: null }))).toEqual({ status: 'paid', day: '2026-12-05', how, refundedCents: 0 })
})

test('the payment: unpaid has no day and no way; a part refund is paid with what was refunded; all refunded is refunded', () => {
  expect(customerPaymentOf(facts({ paidDay: null, paidVia: null, paidCents: null }))).toEqual({ status: 'unpaid', day: null, how: null, refundedCents: 0 })
  // a way stored on an order that is not paid is not said
  expect(customerPaymentOf(facts({ paidDay: null, paidVia: 'cash', paidCents: null })).how).toBeNull()
  expect(customerPaymentOf(facts({ refundedCents: 5_000 }))).toEqual({ status: 'paid', day: '2026-12-05', how: 'online', refundedCents: 5_000 })
  expect(customerPaymentOf(facts({ refundedCents: 86_625 }))).toEqual({ status: 'refunded', day: '2026-12-05', how: 'online', refundedCents: 86_625 })
  expect(customerPaymentOf(facts({ refundedCents: -5 })).refundedCents).toBe(0)
})

test('the steps: the delivery\'s own, in order, each with the customer\'s word, reached up to the stored step, with the days known', () => {
  expect(customerStepsOf(facts({ step: 'built', stepDays: { in_production: '2026-12-08', built: '2026-12-16', shipped: '2026-12-17' } }))).toEqual([
    { key: 'placed', label: 'Order placed', reached: true, day: '2026-12-05' },
    { key: 'in_production', label: 'In production', reached: true, day: '2026-12-08' },
    { key: 'built', label: 'Built', reached: true, day: '2026-12-16' },
    // a day stored for a step the order is not at is not said
    { key: 'shipped', label: 'Shipped', reached: false, day: null },
    { key: 'delivered', label: 'Delivered', reached: false, day: null },
  ])
  expect(customerStepsOf(facts({ delivery: 'pickup', step: 'ready_for_pickup' })).map((step) => [step.key, step.reached, step.day])).toEqual([
    ['placed', true, '2026-12-05'], ['in_production', true, null], ['built', true, null], ['ready_for_pickup', true, null], ['picked_up', false, null],
  ])
  expect(customerStepsOf(facts({ delivery: 'local_delivery' })).map((step) => step.label)).toEqual(['Order placed', 'In production', 'Built', 'Delivered'])
  // nothing stored, or a word that is no step, is placed
  expect(customerStepsOf(facts({ step: 'nonsense' })).filter((step) => step.reached).map((step) => step.key)).toEqual(['placed'])
  // an unpaid order has its steps too
  expect(customerStepsOf(facts({ paidDay: null, paidCents: null, step: 'in_production' })).filter((step) => step.reached)).toHaveLength(2)
})

test('no steps for an order cancelled, or refunded in full', () => {
  expect(customerStepsOf(facts({ cancelled: true, step: 'built' }))).toEqual([])
  expect(customerStepsOf(facts({ refundedCents: 86_625, step: 'built' }))).toEqual([])
})

test.each([
  [{}, 'paid'],
  [{ step: 'in_production' }, 'paid'],
  [{ step: 'built' }, 'paid'],
  [{ step: 'shipped' }, 'shipped'],
  [{ step: 'delivered' }, 'delivered'],
  [{ delivery: 'pickup' as const, step: 'ready_for_pickup' }, 'paid'],
  [{ delivery: 'pickup' as const, step: 'picked_up' }, 'delivered'],
  [{ delivery: 'local_delivery' as const, step: 'delivered' }, 'delivered'],
  // a pickup stored at a shipping order's step reads as its own step of the same place
  [{ delivery: 'pickup' as const, step: 'shipped' }, 'paid'],
  [{ cancelled: true, step: 'shipped' }, 'cancelled'],
  [{ refundedCents: 86_625, step: 'shipped' }, 'refunded'],
  [{ cancelled: true, refundedCents: 86_625 }, 'refunded'],
  [{ paidDay: null, paidCents: null, step: 'built' }, 'unpaid'],
  [{ paidDay: null, paidCents: null, cancelled: true }, 'cancelled'],
])('the one word of %j is %s', (over, state) => {
  expect(customerStateOf(facts(over))).toBe(state)
})

test('receiptDay always says the year, and is empty for what is no day', () => {
  expect(receiptDay('2026-12-05')).toBe('Dec 5, 2026')
  expect(receiptDay('2027-01-15')).toBe('Jan 15, 2027')
  for (const value of [null, '', '2026-13-05', 'Dec 5', '2026-12-5']) expect(receiptDay(value)).toBe('')
})

test('paymentWords: how it was paid in a few words', () => {
  expect(paymentWords({ status: 'paid', day: '2026-12-05', how: 'cash', refundedCents: 0 })).toBe('Paid Dec 5, 2026 in cash')
  expect(paymentWords({ status: 'paid', day: '2026-12-05', how: 'transfer', refundedCents: 0 })).toBe('Paid Dec 5, 2026 by bank transfer')
  expect(paymentWords({ status: 'paid', day: '2026-12-05', how: 'online', refundedCents: 0 })).toBe('Paid Dec 5, 2026 online')
  expect(paymentWords({ status: 'paid', day: '2026-12-05', how: null, refundedCents: 0 })).toBe('Paid Dec 5, 2026')
  expect(paymentWords({ status: 'paid', day: null, how: null, refundedCents: 0 })).toBe('Paid')
  expect(paymentWords({ status: 'unpaid', day: null, how: null, refundedCents: 0 })).toBe('Not paid yet')
  expect(paymentWords({ status: 'refunded', day: '2026-12-05', how: 'online', refundedCents: 86_625 })).toBe('Refunded')
})

test('textNumberOf: ten digits shown as (310) 555-0100, however they were typed; anything else is no number', () => {
  for (const typed of ['3105550100', '310-555-0100', '(310) 555-0100', '+1 310 555 0100', ' 13105550100 ']) expect(textNumberOf(typed)).toBe('(310) 555-0100')
  for (const typed of [undefined, null, '', '   ', '555-0100', '31055501000', '23105550100', 'call us']) expect(textNumberOf(typed)).toBeNull()
})
