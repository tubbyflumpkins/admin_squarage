import type { OrderItem } from './order'
import {
  HAND_PAID_VIAS, PAID_VIA_LABELS, STATE_LABELS, STATUS_LABELS, STATUS_TONES, buildTaskProblem, dueDayFor, dueDayProblem, groupOrders, isOverdue, listGroupOf, orderStatus,
  paidLine, refundedInFull, stateAfterStock, stateAfterTask, stateProblem, statesFor, taskAfterState, unpayProblem, type ListGroup, type OrderStatus,
} from './rules'
import type { OrderSummary } from './order'

function item(state: OrderItem['state']): OrderItem {
  return { id: state, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false, state, taskId: null, productId: null }
}

/** An order Stripe has not touched: no bank payment clearing, nothing taken, nothing refunded. */
const UNTOUCHED = { paidVia: null, paymentPendingAt: null, stripePaidCents: null, refundedCents: null } as const

test('the due day is the paid day plus the lead time, across month ends and a leap year', () => {
  expect(dueDayFor('2025-01-31', 30)).toBe('2025-03-02')
  expect(dueDayFor('2028-01-31', 30)).toBe('2028-03-01')
})

test('an order not paid is unpaid', () => {
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: null, items: [item('to_build')] })).toBe('unpaid')
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: null, items: [] })).toBe('unpaid')
})

test('a paid order with no items is to make', () => {
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: '2026-12-01', items: [] })).toBe('to_make')
})

test('a paid order with one item of two delivered is to make', () => {
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: '2026-12-01', items: [item('delivered'), item('ready')] })).toBe('to_make')
})

test('a paid order with every item delivered is delivered', () => {
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: '2026-12-01', items: [item('delivered'), item('delivered')] })).toBe('delivered')
})

test('cancelled wins over everything', () => {
  expect(orderStatus({ ...UNTOUCHED, cancelled: true, paidDay: null, items: [] })).toBe('cancelled')
  expect(orderStatus({ ...UNTOUCHED, cancelled: true, paidDay: '2026-12-01', items: [item('delivered')] })).toBe('cancelled')
  expect(orderStatus({ ...UNTOUCHED, cancelled: true, paidDay: '2026-12-01', items: [item('to_build')] })).toBe('cancelled')
})

// Stripe's two states: a bank payment clearing, and a Stripe payment refunded

const byStripe = { ...UNTOUCHED, cancelled: false, paidDay: '2026-12-01', paidVia: 'stripe', items: [item('to_build')] } as const

test('refunded: paid by Stripe and refunded all it took, or more', () => {
  expect(orderStatus({ ...byStripe, stripePaidCents: 45_000, refundedCents: 45_000 })).toBe('refunded')
  expect(orderStatus({ ...byStripe, stripePaidCents: 45_000, refundedCents: 45_001 })).toBe('refunded')
  expect(orderStatus({ ...byStripe, items: [item('delivered')], stripePaidCents: 45_000, refundedCents: 45_000 })).toBe('refunded')
})

test('a part refund leaves the order where it was', () => {
  expect(orderStatus({ ...byStripe, stripePaidCents: 45_000, refundedCents: 44_999 })).toBe('to_make')
  expect(orderStatus({ ...byStripe, items: [item('delivered')], stripePaidCents: 45_000, refundedCents: 1 })).toBe('delivered')
  expect(orderStatus({ ...byStripe, stripePaidCents: 45_000, refundedCents: null })).toBe('to_make')
})

test('nothing taken is nothing refunded: Stripe took 0 or nothing', () => {
  expect(orderStatus({ ...byStripe, stripePaidCents: 0, refundedCents: 0 })).toBe('to_make')
  expect(orderStatus({ ...byStripe, stripePaidCents: null, refundedCents: 500 })).toBe('to_make')
})

test('a refund of a stray Stripe payment on an order paid another way leaves that order paid', () => {
  expect(orderStatus({ ...byStripe, paidVia: 'transfer', stripePaidCents: 45_000, refundedCents: 45_000 })).toBe('to_make')
  expect(orderStatus({ ...byStripe, paidVia: null, stripePaidCents: 45_000, refundedCents: 45_000 })).toBe('to_make')
})

test('clearing: not paid, with a bank payment on its way', () => {
  const pending = new Date('2026-12-10T15:00:00Z')
  expect(orderStatus({ ...UNTOUCHED, cancelled: false, paidDay: null, paymentPendingAt: pending, items: [item('to_build')] })).toBe('clearing')
  // paid by hand while it cleared: paid wins
  expect(orderStatus({ ...byStripe, paidVia: 'cash', paymentPendingAt: pending })).toBe('to_make')
})

test('cancelled wins over clearing and refunded', () => {
  const pending = new Date('2026-12-10T15:00:00Z')
  expect(orderStatus({ ...UNTOUCHED, cancelled: true, paidDay: null, paymentPendingAt: pending, items: [item('to_build')] })).toBe('cancelled')
  expect(orderStatus({ ...byStripe, cancelled: true, stripePaidCents: 45_000, refundedCents: 45_000 })).toBe('cancelled')
})

test('every status has a label and a tone; the two new ones read Payment clearing and Refunded', () => {
  expect(STATUS_LABELS.clearing).toBe('Payment clearing')
  expect(STATUS_LABELS.refunded).toBe('Refunded')
  expect(Object.keys(STATUS_TONES).sort()).toEqual(Object.keys(STATUS_LABELS).sort())
})

/** A row of the list; its group is its status's own unless given (a clearing or refunded order sits in another). */
function summary(number: number, status: OrderStatus, days: { placedDay: string; paidDay?: string; dueDay?: string }, group?: ListGroup): OrderSummary {
  const own = (status === 'clearing' ? 'unpaid' : status === 'refunded' ? 'to_make' : status) satisfies ListGroup
  return { id: `o${number}`, number, customerName: 'Sarah K.', status, group: group ?? own, itemsLine: '', totalCents: 0, paidDay: null, dueDay: null, ...days }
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

test('a clearing order sits with Unpaid by the day placed; a refunded one in its paid group, by that group\'s day', () => {
  const groups = groupOrders([
    summary(1, 'unpaid', { placedDay: '2026-12-05' }),
    summary(2, 'clearing', { placedDay: '2026-12-01' }),
    summary(3, 'to_make', { placedDay: '2026-11-01', paidDay: '2026-11-02', dueDay: '2026-12-20' }),
    summary(4, 'refunded', { placedDay: '2026-11-03', paidDay: '2026-11-04', dueDay: '2026-12-04' }, 'to_make'),
    summary(5, 'delivered', { placedDay: '2026-10-01', paidDay: '2026-10-01', dueDay: '2026-10-31' }),
    summary(6, 'refunded', { placedDay: '2026-10-05', paidDay: '2026-10-06', dueDay: '2026-11-05' }, 'delivered'),
    summary(7, 'cancelled', { placedDay: '2026-09-01' }),
  ])
  expect(groups.map((g) => [g.label, g.rows.map((r) => r.number)])).toEqual([
    ['Unpaid', [2, 1]],
    ['To make', [4, 3]],
    ['Delivered', [6, 5]],
    ['Cancelled', [7]],
  ])
})

test('the list group: clearing is Unpaid; refunded is where its lines say, to make or delivered; the rest their own status', () => {
  const pending = new Date('2026-12-10T15:00:00Z')
  const refunded = { ...byStripe, stripePaidCents: 45_000, refundedCents: 45_000 }
  expect(listGroupOf({ ...UNTOUCHED, cancelled: false, paidDay: null, paymentPendingAt: pending, items: [item('to_build')] })).toBe('unpaid')
  expect(listGroupOf(refunded)).toBe('to_make')
  expect(listGroupOf({ ...refunded, items: [item('delivered'), item('ready')] })).toBe('to_make')
  expect(listGroupOf({ ...refunded, items: [item('delivered'), item('delivered')] })).toBe('delivered')
  expect(listGroupOf({ ...refunded, items: [] })).toBe('to_make')
  expect(listGroupOf({ ...UNTOUCHED, cancelled: false, paidDay: null, items: [] })).toBe('unpaid')
  expect(listGroupOf({ ...byStripe, items: [item('delivered')] })).toBe('delivered')
  expect(listGroupOf({ ...refunded, cancelled: true })).toBe('cancelled')
})

test('refunded in full: Stripe paid the order and refunded all it took; a stray refund or a part one is not', () => {
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 45_000, refundedCents: 45_000 })).toBe(true)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 45_000, refundedCents: 44_999 })).toBe(false)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 0, refundedCents: 0 })).toBe(false)
  expect(refundedInFull({ paidVia: 'cash', stripePaidCents: 45_000, refundedCents: 45_000 })).toBe(false)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: null, refundedCents: null })).toBe(false)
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

// A line's state and its build task follow each other, whichever side is clicked

test.each([
  ['to_build', 'completed', 'ready'],
  ['building', 'completed', 'ready'],
  ['ready', 'completed', 'ready'],
  ['delivered', 'completed', 'delivered'],
  ['to_build', 'reopened', 'building'],
  ['building', 'reopened', 'building'],
  ['ready', 'reopened', 'building'],
  ['delivered', 'reopened', 'building'],
] as const)('a line %s whose build task is %s is %s', (state, event, after) => {
  expect(stateAfterTask(state, event)).toBe(after)
})

test.each([
  ['to_build', 'open'],
  ['building', 'open'],
  ['ready', 'done'],
  ['delivered', 'done'],
] as const)('a line set %s leaves its build task %s', (state, task) => {
  expect(taskAfterState(state)).toBe(task)
})

test('the two rules agree: a state a finished task gives keeps the task finished, and a reopened one keeps it open', () => {
  for (const state of ['to_build', 'building', 'ready', 'delivered'] as const) {
    expect(taskAfterState(stateAfterTask(state, 'completed'))).toBe('done')
    expect(taskAfterState(stateAfterTask(state, 'reopened'))).toBe('open')
  }
})

test('a line from stock is only ever ready or delivered; any other line takes every state', () => {
  expect(statesFor({ fromStock: true })).toEqual(['ready', 'delivered'])
  expect(statesFor({ fromStock: false })).toEqual(['to_build', 'building', 'ready', 'delivered'])
  for (const state of ['to_build', 'building'] as const) expect(stateProblem({ fromStock: true }, state)).toBe('This item is from stock.')
  for (const state of ['ready', 'delivered'] as const) expect(stateProblem({ fromStock: true }, state)).toBeNull()
  for (const state of ['to_build', 'building', 'ready', 'delivered'] as const) expect(stateProblem({ fromStock: false }, state)).toBeNull()
  expect((['to_build', 'building', 'ready', 'delivered'] as const).map((state) => STATE_LABELS[state])).toEqual(['To build', 'Building', 'Ready', 'Delivered'])
})

test.each([
  // cancelled comes first, then not paid; from stock stops only a reopen
  [{ paid: true, cancelled: true, fromStock: false }, 'completed', 'This order is cancelled.'],
  [{ paid: true, cancelled: true, fromStock: true }, 'reopened', 'This order is cancelled.'],
  [{ paid: false, cancelled: true, fromStock: false }, 'reopened', 'This order is cancelled.'],
  [{ paid: false, cancelled: false, fromStock: false }, 'completed', 'This order is not paid yet.'],
  [{ paid: false, cancelled: false, fromStock: true }, 'reopened', 'This order is not paid yet.'],
  [{ paid: true, cancelled: false, fromStock: true }, 'reopened', 'This item is from stock. It has no build task.'],
  [{ paid: true, cancelled: false, fromStock: true }, 'completed', null],
  [{ paid: true, cancelled: false, fromStock: false }, 'completed', null],
  [{ paid: true, cancelled: false, fromStock: false }, 'reopened', null],
] as const)('a build task on %j, %s: %s', (line, event, problem) => {
  expect(buildTaskProblem(line, event)).toBe(problem)
})

test('a line is overdue when its due day is past and it is still to build or being built', () => {
  const today = '2026-12-10'
  expect(isOverdue({ state: 'to_build', dueDay: '2026-12-09' }, today)).toBe(true)
  expect(isOverdue({ state: 'building', dueDay: '2025-12-31' }, today)).toBe(true)
  expect(isOverdue({ state: 'building', dueDay: today }, today)).toBe(false)
  expect(isOverdue({ state: 'to_build', dueDay: '2026-12-11' }, today)).toBe(false)
  expect(isOverdue({ state: 'ready', dueDay: '2026-12-01' }, today)).toBe(false)
  expect(isOverdue({ state: 'delivered', dueDay: '2026-12-01' }, today)).toBe(false)
})
