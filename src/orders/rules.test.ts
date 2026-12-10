import type { OrderItem } from './order'
import { HAND_PAID_VIAS, PAID_VIA_LABELS, dueDayFor, dueDayProblem, groupOrders, orderStatus, paidLine, stateAfterStock, unpayProblem, type OrderStatus } from './rules'
import type { OrderSummary } from './order'

function item(state: OrderItem['state']): OrderItem {
  return { id: state, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false, state, taskId: null }
}

test('the due day is the paid day plus the lead time, across month ends and a leap year', () => {
  expect(dueDayFor('2025-01-31', 30)).toBe('2025-03-02')
  expect(dueDayFor('2028-01-31', 30)).toBe('2028-03-01')
})

test('an order not paid is unpaid', () => {
  expect(orderStatus({ cancelled: false, paidDay: null, items: [item('to_build')] })).toBe('unpaid')
  expect(orderStatus({ cancelled: false, paidDay: null, items: [] })).toBe('unpaid')
})

test('a paid order with no items is to make', () => {
  expect(orderStatus({ cancelled: false, paidDay: '2026-12-01', items: [] })).toBe('to_make')
})

test('a paid order with one item of two delivered is to make', () => {
  expect(orderStatus({ cancelled: false, paidDay: '2026-12-01', items: [item('delivered'), item('ready')] })).toBe('to_make')
})

test('a paid order with every item delivered is delivered', () => {
  expect(orderStatus({ cancelled: false, paidDay: '2026-12-01', items: [item('delivered'), item('delivered')] })).toBe('delivered')
})

test('cancelled wins over everything', () => {
  expect(orderStatus({ cancelled: true, paidDay: null, items: [] })).toBe('cancelled')
  expect(orderStatus({ cancelled: true, paidDay: '2026-12-01', items: [item('delivered')] })).toBe('cancelled')
  expect(orderStatus({ cancelled: true, paidDay: '2026-12-01', items: [item('to_build')] })).toBe('cancelled')
})

function summary(number: number, status: OrderStatus, days: { placedDay: string; paidDay?: string; dueDay?: string }): OrderSummary {
  return { id: `o${number}`, number, customerName: 'Sarah K.', status, itemsLine: '', totalCents: 0, paidDay: null, dueDay: null, ...days }
}

test('orders grouped Unpaid, To make, Delivered, Cancelled; the first two oldest first, the last two newest first', () => {
  const groups = groupOrders([
    summary(1, 'unpaid', { placedDay: '2026-12-05' }),
    summary(2, 'unpaid', { placedDay: '2026-12-01' }),
    summary(3, 'to_make', { placedDay: '2026-11-01', paidDay: '2026-11-02', dueDay: '2026-12-20' }),
    summary(4, 'to_make', { placedDay: '2026-11-03', paidDay: '2026-11-04', dueDay: '2026-12-10' }),
    summary(5, 'delivered', { placedDay: '2026-10-01', paidDay: '2026-10-01', dueDay: '2026-10-31' }),
    summary(6, 'delivered', { placedDay: '2026-10-05', paidDay: '2026-10-06', dueDay: '2026-11-05' }),
    summary(7, 'cancelled', { placedDay: '2026-09-01' }),
    summary(8, 'cancelled', { placedDay: '2026-09-09' }),
  ])
  expect(groups.map((g) => [g.label, g.rows.map((r) => r.number)])).toEqual([
    ['Unpaid', [2, 1]],
    ['To make', [4, 3]],
    ['Delivered', [6, 5]],
    ['Cancelled', [8, 7]],
  ])
})

test('orders on the same day keep their numbers in order', () => {
  const groups = groupOrders([summary(9, 'unpaid', { placedDay: '2026-12-01' }), summary(8, 'unpaid', { placedDay: '2026-12-01' })])
  expect(groups[0].rows.map((r) => r.number)).toEqual([8, 9])
})

const started = 'Work has started. Cancel the order instead.'

test('an order can be marked not paid while every line is still to build, or from stock and ready, with no finished build task', () => {
  expect(unpayProblem([])).toBeNull()
  expect(
    unpayProblem([
      { fromStock: false, state: 'to_build', taskOpen: true },
      { fromStock: false, state: 'to_build', taskOpen: null },
      { fromStock: true, state: 'ready', taskOpen: null },
      { fromStock: true, state: 'to_build', taskOpen: null },
    ]),
  ).toBeNull()
})

test.each([
  ['a line being built', { fromStock: false, state: 'building', taskOpen: true }],
  ['a line made and ready', { fromStock: false, state: 'ready', taskOpen: null }],
  ['a line delivered', { fromStock: true, state: 'delivered', taskOpen: null }],
  ['a line from stock being built', { fromStock: true, state: 'building', taskOpen: null }],
  ['a finished build task', { fromStock: false, state: 'to_build', taskOpen: false }],
  ['a finished build task on a line since taken from stock', { fromStock: true, state: 'ready', taskOpen: false }],
] as const)('%s means work has started: not paid after all is refused', (_, line) => {
  expect(unpayProblem([{ fromStock: false, state: 'to_build', taskOpen: true }, line])).toBe(started)
})

test.each([
  // was from stock, state, its task, now from stock, the state after
  [false, 'to_build', null, true, 'ready'],
  [false, 'building', true, true, 'ready'],
  [false, 'ready', false, true, 'ready'],
  [false, 'delivered', null, true, 'delivered'],
  [true, 'ready', null, false, 'to_build'],
  [true, 'to_build', null, false, 'to_build'],
  [true, 'delivered', null, false, 'delivered'],
  // made, then marked from stock, then unmarked: its build task is finished, so it stays ready
  [true, 'ready', false, false, 'ready'],
  // not turned either way: the state stays
  [false, 'building', true, false, 'building'],
  [true, 'to_build', null, true, 'to_build'],
  [true, 'ready', null, true, 'ready'],
] as const)('a line from stock %j, %s, task open %j, saved from stock %j, is %s', (fromStock, state, taskOpen, now, after) => {
  expect(stateAfterStock({ fromStock, state, taskOpen }, now)).toBe(after)
})

test('how an order was paid, in words; by hand it is one of four ways', () => {
  expect(HAND_PAID_VIAS).toEqual(['shopify', 'cash', 'transfer', 'other'])
  expect(HAND_PAID_VIAS.map((via) => PAID_VIA_LABELS[via])).toEqual(['Shopify', 'Cash', 'Transfer', 'Other'])
  expect(paidLine('2026-12-05', 'transfer', '2026-12-10')).toBe('Dec 5 by transfer')
  expect(paidLine('2026-12-05', 'shopify', '2026-12-10')).toBe('Dec 5 by Shopify')
  expect(paidLine('2026-12-05', 'cash', '2026-12-10')).toBe('Dec 5 in cash')
  expect(paidLine('2026-12-05', 'stripe', '2026-12-10')).toBe('Dec 5 by Stripe')
  expect(paidLine('2025-12-05', 'other', '2026-12-10')).toBe('Dec 5, 2025')
  expect(paidLine('2026-12-10', null, '2026-12-10')).toBe('Today')
})

test('a due day is never before the day the order was paid; that day itself, or any later, is fine', () => {
  expect(dueDayProblem('2026-12-05', '2026-12-04')).toBe('The due day cannot be before the day it was paid.')
  expect(dueDayProblem('2026-12-05', '2025-12-31')).toBe('The due day cannot be before the day it was paid.')
  expect(dueDayProblem('2026-12-05', '2026-12-05')).toBeNull()
  expect(dueDayProblem('2026-12-05', '2027-01-04')).toBeNull()
})
