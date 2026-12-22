import { DELIVERIES, ORDER_STEPS, orderNumber, type ItemState } from './order'
import {
  CUSTOMER_STEP_LABELS, STEPS_FOR, STEP_LABELS, STEP_RANK, isDone, lineStateFor, lineStateWhenPaid, nextStep, stepAfterLines, stepDaysAfter, stepDaysOf, stepFromLines, stepOf,
  stepProblem, trackerOf, asksFirst, stepEmailOf, STEP_EMAILS, stepOfLines, lastStepOf } from './steps'

const made = (state: ItemState) => ({ fromStock: false, state })
const stock = (state: ItemState) => ({ fromStock: true, state })

test('the steps mirror the schema, and every one has a rank and both labels', async () => {
  const schema = await import('@/db/schema')
  expect([...ORDER_STEPS]).toEqual([...schema.ORDER_STEPS])
  for (const step of ORDER_STEPS) {
    expect(STEP_RANK[step]).toBeGreaterThanOrEqual(0)
    expect(STEP_LABELS[step]).not.toBe('')
    expect(CUSTOMER_STEP_LABELS[step]).not.toBe('')
  }
  expect(CUSTOMER_STEP_LABELS.placed).toBe('Order placed')
})

test('each delivery has its own steps, in order, starting at placed', () => {
  expect(STEPS_FOR.shipping).toEqual(['placed', 'in_production', 'built', 'shipped', 'delivered'])
  expect(STEPS_FOR.pickup).toEqual(['placed', 'in_production', 'built', 'ready_for_pickup', 'picked_up'])
  expect(STEPS_FOR.local_delivery).toEqual(['placed', 'in_production', 'built', 'delivered'])
  for (const delivery of DELIVERIES) {
    const ranks = STEPS_FOR[delivery].map((step) => STEP_RANK[step])
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
    expect(new Set(ranks).size).toBe(ranks.length)
  }
})

test('nothing stored, or a word that is no step, is placed', () => {
  expect(stepOf('shipping', null)).toBe('placed')
  expect(stepOf('pickup', undefined)).toBe('placed')
  expect(stepOf('shipping', 'to_make')).toBe('placed')
})

test("a stored step the delivery lacks reads as the delivery's own step at the same place, or the one before", () => {
  expect(stepOf('shipping', 'ready_for_pickup')).toBe('shipped')
  expect(stepOf('shipping', 'picked_up')).toBe('delivered')
  expect(stepOf('pickup', 'shipped')).toBe('ready_for_pickup')
  expect(stepOf('pickup', 'delivered')).toBe('picked_up')
  expect(stepOf('local_delivery', 'shipped')).toBe('built')
  expect(stepOf('local_delivery', 'picked_up')).toBe('delivered')
  expect(stepOf('pickup', 'built')).toBe('built')
})

test("an order is set only to a step its delivery has", () => {
  expect(stepProblem('shipping', 'shipped')).toBeNull()
  expect(stepProblem('pickup', 'shipped')).toBe('This order has no such step.')
  expect(stepProblem('local_delivery', 'ready_for_pickup')).toBe('This order has no such step.')
  expect(stepProblem('local_delivery', 'delivered')).toBeNull()
})

test('the next step follows the delivery, and the last has none', () => {
  expect(nextStep('shipping', 'built')).toBe('shipped')
  expect(nextStep('pickup', 'built')).toBe('ready_for_pickup')
  expect(nextStep('local_delivery', 'built')).toBe('delivered')
  expect(nextStep('pickup', 'picked_up')).toBeNull()
  expect(isDone('delivered')).toBe(true)
  expect(isDone('picked_up')).toBe(true)
  expect(isDone('shipped')).toBe(false)
})

test('a line takes the state its order is set to: to build, building, ready until handed over, then delivered; one from stock is never to build or building', () => {
  expect(lineStateFor('placed', false)).toBe('to_build')
  expect(lineStateFor('placed', true)).toBe('ready')
  expect(lineStateFor('in_production', false)).toBe('building')
  expect(lineStateFor('in_production', true)).toBe('ready')
  for (const step of ['built', 'shipped', 'ready_for_pickup'] as const) for (const fromStock of [true, false]) expect(lineStateFor(step, fromStock)).toBe('ready')
  for (const step of ['delivered', 'picked_up'] as const) for (const fromStock of [true, false]) expect(lineStateFor(step, fromStock)).toBe('delivered')
})

test('the lines to make say placed, in production or built; lines from stock say nothing', () => {
  expect(stepFromLines([made('to_build'), made('to_build')])).toBe('placed')
  expect(stepFromLines([made('building'), made('to_build')])).toBe('in_production')
  expect(stepFromLines([made('ready'), made('to_build')])).toBe('in_production')
  expect(stepFromLines([made('ready'), made('delivered')])).toBe('built')
  // a line from stock is ready from the start: it starts nothing and holds nothing back
  expect(stepFromLines([stock('ready'), made('to_build')])).toBe('placed')
  expect(stepFromLines([stock('ready'), made('ready')])).toBe('built')
  expect(stepFromLines([stock('ready')])).toBeNull()
  expect(stepFromLines([])).toBeNull()
})

test('a line moves the step only on a paid order that is not cancelled and has not shipped', () => {
  const lines = [made('ready')]
  expect(stepAfterLines({ delivery: 'shipping', step: 'placed', paid: true, cancelled: false }, lines)).toBe('built')
  expect(stepAfterLines({ delivery: 'shipping', step: 'built', paid: true, cancelled: false }, [made('building')])).toBe('in_production')
  expect(stepAfterLines({ delivery: 'shipping', step: 'in_production', paid: true, cancelled: false }, [made('to_build')])).toBe('placed')
  expect(stepAfterLines({ delivery: 'shipping', step: 'placed', paid: false, cancelled: false }, lines)).toBe('placed')
  expect(stepAfterLines({ delivery: 'shipping', step: 'placed', paid: true, cancelled: true }, lines)).toBe('placed')
  expect(stepAfterLines({ delivery: 'shipping', step: 'shipped', paid: true, cancelled: false }, [made('building')])).toBe('shipped')
  expect(stepAfterLines({ delivery: 'shipping', step: 'picked_up', paid: true, cancelled: false }, [made('to_build')])).toBe('picked_up')
  // nothing to make: the step is whatever it was set to
  expect(stepAfterLines({ delivery: 'shipping', step: 'in_production', paid: true, cancelled: false }, [stock('ready')])).toBe('in_production')
})

test('the days after a move: earlier steps keep theirs, later ones go, the step keeps its own or takes today', () => {
  expect(stepDaysAfter({}, 'in_production', '2026-12-08')).toEqual({ in_production: '2026-12-08' })
  expect(stepDaysAfter({ in_production: '2026-12-08' }, 'built', '2026-12-16')).toEqual({ in_production: '2026-12-08', built: '2026-12-16' })
  // skipped steps have no day
  expect(stepDaysAfter({}, 'shipped', '2026-12-17')).toEqual({ shipped: '2026-12-17' })
  // moved back: the later days go, and the step it is back at keeps the day it was first reached
  expect(stepDaysAfter({ in_production: '2026-12-08', built: '2026-12-16', shipped: '2026-12-17' }, 'in_production', '2026-12-20')).toEqual({ in_production: '2026-12-08' })
  expect(stepDaysAfter({ in_production: '2026-12-08', built: '2026-12-16' }, 'placed', '2026-12-20')).toEqual({})
  // a step of the other delivery at the same place does not stay beside this one
  expect(stepDaysAfter({ built: '2026-12-16', ready_for_pickup: '2026-12-17' }, 'shipped', '2026-12-18')).toEqual({ built: '2026-12-16', shipped: '2026-12-18' })
})

test('the stored days are read as days by step, and anything else is dropped', () => {
  expect(stepDaysOf(null)).toEqual({})
  expect(stepDaysOf('not json')).toEqual({})
  expect(stepDaysOf([1])).toEqual({})
  expect(stepDaysOf({ built: '2026-12-16', nonsense: '2026-12-01', shipped: 'soon', placed: '2026-12-01', delivered: 5 })).toEqual({ built: '2026-12-16' })
  expect(stepDaysOf('{"picked_up":"2026-12-20"}')).toEqual({ picked_up: '2026-12-20' })
})

test("the row of steps: the delivery's steps, each reached or not, the placed day the order's own, an unknown day blank", () => {
  const order = { delivery: 'shipping' as const, step: 'built' as const, placedDay: '2026-12-05', stepDays: { built: '2026-12-16' } }
  expect(trackerOf(order)).toEqual([
    { key: 'placed', reached: true, day: '2026-12-05' },
    { key: 'in_production', reached: true, day: null },
    { key: 'built', reached: true, day: '2026-12-16' },
    { key: 'shipped', reached: false, day: null },
    { key: 'delivered', reached: false, day: null },
  ])
  // a day stored for a step not reached is not shown
  expect(trackerOf({ ...order, step: 'placed', stepDays: { built: '2026-12-16' } }).map((step) => step.day)).toEqual(['2026-12-05', null, null, null, null])
  expect(trackerOf({ ...order, delivery: 'pickup', step: 'picked_up', stepDays: {} }).map((step) => [step.key, step.reached])).toEqual([
    ['placed', true], ['in_production', true], ['built', true], ['ready_for_pickup', true], ['picked_up', true],
  ])
  expect(trackerOf({ ...order, delivery: 'local_delivery' }).map((step) => step.key)).toEqual(['placed', 'in_production', 'built', 'delivered'])
})

test('an order number is shown with at least four digits', () => {
  expect(orderNumber(102)).toBe('#0102')
  expect(orderNumber(7)).toBe('#0007')
  expect(orderNumber(9999)).toBe('#9999')
  expect(orderNumber(12345)).toBe('#12345')
})

test('asksFirst: a move forward to Shipped asks for the tracking, and one forward to Ready for pickup whether to email; back to either asks nothing, and no other step does', () => {
  for (const from of ['placed', 'in_production', 'built'] as const) {
    expect(asksFirst(from, 'shipped')).toBe(true)
    expect(asksFirst(from, 'ready_for_pickup')).toBe(true)
  }
  expect(asksFirst('delivered', 'shipped')).toBe(false)
  expect(asksFirst('shipped', 'shipped')).toBe(false)
  expect(asksFirst('picked_up', 'ready_for_pickup')).toBe(false)
  expect(asksFirst('ready_for_pickup', 'ready_for_pickup')).toBe(false)
  for (const to of ['placed', 'in_production', 'built', 'delivered', 'picked_up'] as const) expect(asksFirst('placed', to)).toBe(false)
})

test('asksFirst: an order with no email address is asked nothing at Ready for pickup; Shipped still asks for the tracking', () => {
  expect(asksFirst('built', 'ready_for_pickup', false)).toBe(false)
  expect(asksFirst('built', 'shipped', false)).toBe(true)
})

test('the steps that offer an email: in production, built and ready for pickup; Shipped has its own with the tracking', () => {
  expect([...STEP_EMAILS]).toEqual(['in_production', 'built', 'ready_for_pickup'])
  for (const step of STEP_EMAILS) expect(stepEmailOf(step)).toBe(step)
  for (const step of ['placed', 'shipped', 'delivered', 'picked_up'] as const) expect(stepEmailOf(step)).toBeNull()
})

test('every line delivered, from stock included, is handed over: the delivery\'s last step; one line short of it is not', () => {
  expect(lastStepOf('shipping')).toBe('delivered')
  expect(lastStepOf('pickup')).toBe('picked_up')
  expect(lastStepOf('local_delivery')).toBe('delivered')
  expect(stepOfLines('shipping', [made('delivered'), stock('delivered')])).toBe('delivered')
  expect(stepOfLines('pickup', [made('delivered')])).toBe('picked_up')
  expect(stepOfLines('local_delivery', [stock('delivered')])).toBe('delivered')
  // a stock line still here: the lines to make say built, no more
  expect(stepOfLines('shipping', [made('delivered'), stock('ready')])).toBe('built')
  expect(stepOfLines('shipping', [made('delivered'), made('ready')])).toBe('built')
  expect(stepOfLines('shipping', [])).toBeNull()
})

test('an order of stock items only says nothing until it is handed over: it stays where it is', () => {
  expect(stepOfLines('shipping', [stock('ready'), stock('ready')])).toBeNull()
  for (const step of ['placed', 'in_production', 'built'] as const) {
    expect(stepAfterLines({ delivery: 'shipping', step, paid: true, cancelled: false }, [stock('ready')])).toBe(step)
    expect(stepAfterLines({ delivery: 'pickup', step, paid: true, cancelled: false }, [stock('delivered')])).toBe('picked_up')
  }
})

test('stepAfterLines: every line delivered moves an order at Built or below to its last step; one shipped or later, not paid or cancelled stays', () => {
  const all = [made('delivered'), stock('delivered')]
  for (const step of ['placed', 'in_production', 'built'] as const) {
    expect(stepAfterLines({ delivery: 'shipping', step, paid: true, cancelled: false }, all)).toBe('delivered')
    expect(stepAfterLines({ delivery: 'pickup', step, paid: true, cancelled: false }, all)).toBe('picked_up')
    expect(stepAfterLines({ delivery: 'local_delivery', step, paid: true, cancelled: false }, all)).toBe('delivered')
    expect(stepAfterLines({ delivery: 'shipping', step, paid: false, cancelled: false }, all)).toBe(step)
    expect(stepAfterLines({ delivery: 'shipping', step, paid: true, cancelled: true }, all)).toBe(step)
  }
  expect(stepAfterLines({ delivery: 'shipping', step: 'shipped', paid: true, cancelled: false }, all)).toBe('shipped')
})

test('a line when its order is marked paid: at placed only a line from stock still to build becomes ready; past placed every line takes what the step means', () => {
  const states = ['to_build', 'building', 'ready', 'delivered'] as const
  // placed: a line to make keeps whatever it holds; one from stock that was to build or being built is ready
  expect(states.map((state) => lineStateWhenPaid('placed', { fromStock: false, state }))).toEqual(['to_build', 'building', 'ready', 'delivered'])
  expect(states.map((state) => lineStateWhenPaid('placed', { fromStock: true, state }))).toEqual(['ready', 'ready', 'ready', 'delivered'])
  // moved past placed while not paid: the step decides, whatever the line held
  for (const step of ORDER_STEPS.filter((one) => one !== 'placed')) {
    for (const fromStock of [false, true]) for (const state of states) expect([step, fromStock, state, lineStateWhenPaid(step, { fromStock, state })]).toEqual([step, fromStock, state, lineStateFor(step, fromStock)])
  }
})
