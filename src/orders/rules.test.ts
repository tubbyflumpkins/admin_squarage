import type { OrderItem } from './order'
import { lineStateWhenPaid } from './steps'
import {
  HAND_PAID_VIAS, PAID_VIA_LABELS, STATE_LABELS, STATUS_LABELS, STATUS_TONES, buildTaskProblem, dueDayFor, dueDayProblem, isOverdue, orderStatus,
  paidLine, whenDay, payIsFinal, refundedInFull, scheduleChoices, stateAfterStock, stateAfterTask, stateLabel, stateProblem, statesFor, taskAfterState, unpayProblem,
} from './rules'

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

test('refunded in full: Stripe paid the order and refunded all it took; a stray refund or a part one is not', () => {
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 45_000, refundedCents: 45_000 })).toBe(true)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 45_000, refundedCents: 44_999 })).toBe(false)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: 0, refundedCents: 0 })).toBe(false)
  expect(refundedInFull({ paidVia: 'cash', stripePaidCents: 45_000, refundedCents: 45_000 })).toBe(false)
  expect(refundedInFull({ paidVia: 'stripe', stripePaidCents: null, refundedCents: null })).toBe(false)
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
  expect(paidLine('2026-12-05', 'transfer', '2026-12-10')).toBe('Paid by transfer on Dec 5')
  expect(paidLine('2026-12-05', 'shopify', '2026-12-10')).toBe('Paid by Shopify on Dec 5')
  expect(paidLine('2026-12-05', 'cash', '2026-12-10')).toBe('Paid in cash on Dec 5')
  expect(paidLine('2026-12-05', 'stripe', '2026-12-10')).toBe('Paid by Stripe on Dec 5')
  expect(paidLine('2025-12-05', 'other', '2026-12-10')).toBe('Paid on Dec 5, 2025')
  expect(paidLine('2026-12-10', null, '2026-12-10')).toBe('Paid today')
  expect(paidLine('2026-12-11', 'cash', '2026-12-10')).toBe('Paid in cash tomorrow')
  expect(whenDay('2026-12-05', '2026-12-10')).toBe('on Dec 5')
  expect(whenDay('2026-12-10', '2026-12-10')).toBe('today')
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
  expect((['to_build', 'building', 'ready', 'delivered'] as const).map((state) => STATE_LABELS[state])).toEqual(['To build', 'Building', 'Built', 'Delivered'])
})

test('a line from stock was never built: it reads Ready until it is delivered', () => {
  expect(stateLabel({ fromStock: true, state: 'ready' })).toBe('Ready')
  expect(stateLabel({ fromStock: true, state: 'delivered' })).toBe('Delivered')
  expect(stateLabel({ fromStock: false, state: 'ready' })).toBe('Built')
  expect(stateLabel({ fromStock: false, state: 'building' })).toBe('Building')
})

test('the Schedule offers the build\'s own states, never delivered; a delivered line and one from stock have nothing to pick', () => {
  for (const state of ['to_build', 'building', 'ready'] as const) expect(scheduleChoices({ fromStock: false, state })).toEqual(['to_build', 'building', 'ready'])
  expect(scheduleChoices({ fromStock: false, state: 'delivered' })).toEqual([])
  expect(scheduleChoices({ fromStock: true, state: 'ready' })).toEqual([])
  expect(scheduleChoices({ fromStock: true, state: 'delivered' })).toEqual([])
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

describe('whether a payment marked by hand could be taken back afterwards (Not paid after all, by its own rule)', () => {
  const toMake = { fromStock: false, state: 'to_build', taskOpen: null } as const
  const fromStock = { fromStock: true, state: 'to_build', taskOpen: null } as const
  const order = (over: Partial<Parameters<typeof payIsFinal>[0]> = {}) => ({ step: 'placed', stripeHolds: false, hasShipment: false, items: [toMake, fromStock], ...over }) as Parameters<typeof payIsFinal>[0]

  test('an order still at Placed with nothing started can be undone: paying it is not final', () => {
    expect(payIsFinal(order())).toBe(false)
    expect(payIsFinal(order({ items: [] }))).toBe(false)
    // a line from stock becomes ready with the payment, which Not paid after all allows
    expect(payIsFinal(order({ items: [{ fromStock: true, state: 'building', taskOpen: null }] }))).toBe(false)
  })

  test('moved past Placed while not paid, its lines take the step\'s state with the payment, so work has started: final', () => {
    for (const step of ['in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up'] as const) expect([step, payIsFinal(order({ step }))]).toEqual([step, true])
    // but an order of stock items only, in production: its lines are ready, as Not paid after all allows
    expect(payIsFinal(order({ step: 'in_production', items: [fromStock] }))).toBe(false)
    expect(payIsFinal(order({ step: 'built', items: [fromStock] }))).toBe(false)
    expect(payIsFinal(order({ step: 'delivered', items: [fromStock] }))).toBe(true)
  })

  test('at Placed with a line already started, or a finished build task: final', () => {
    expect(payIsFinal(order({ items: [toMake, { fromStock: false, state: 'building', taskOpen: null }] }))).toBe(true)
    expect(payIsFinal(order({ items: [{ fromStock: false, state: 'ready', taskOpen: null }] }))).toBe(true)
    expect(payIsFinal(order({ items: [{ fromStock: false, state: 'to_build', taskOpen: false }] }))).toBe(true)
    expect(payIsFinal(order({ items: [{ fromStock: false, state: 'to_build', taskOpen: true }] }))).toBe(false)
  })

  test('Stripe holding money of it, or a shipment row: final, whatever its lines', () => {
    expect(payIsFinal(order({ stripeHolds: true }))).toBe(true)
    expect(payIsFinal(order({ hasShipment: true }))).toBe(true)
  })

  test('it is the unpay rule itself, asked of the lines as the payment leaves them', () => {
    for (const step of ['placed', 'in_production', 'delivered'] as const) {
      for (const line of [toMake, fromStock, { fromStock: false, state: 'building', taskOpen: null }, { fromStock: true, state: 'ready', taskOpen: false }] as const) {
        const after = [{ ...line, state: lineStateWhenPaid(step, line) }]
        expect([step, line, payIsFinal(order({ step, items: [line] }))]).toEqual([step, line, unpayProblem(after) !== null])
      }
    }
  })
})
