import type { OrderItem } from './order'
import { dueDayFor, groupOrders, orderStatus, type OrderStatus } from './rules'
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
