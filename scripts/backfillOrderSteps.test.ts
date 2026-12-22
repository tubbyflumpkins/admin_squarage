import { DELIVERIES, ITEM_STATES } from '@/orders/order'
import { stepAfterLines } from '@/orders/steps'
import { knownDays, planSteps, stepOfRows, summaryLines, type StepRows } from './backfillOrderSteps'

const order = (over: Partial<StepRows['orders'][number]> = {}): StepRows['orders'][number] => ({ id: 'o1', number: 102, delivery: 'shipping', paid: true, step: null, hasToken: true, ...over })
const line = (over: Partial<StepRows['items'][number]> = {}): StepRows['items'][number] => ({ orderId: 'o1', fromStock: false, state: 'to_build', builtDay: null, ...over })
const ship = (over: Partial<StepRows['shipments'][number]> = {}): StepRows['shipments'][number] => ({ orderId: 'o1', status: 'shipped', shippedDay: '2026-12-10', deliveredDay: null, ...over })

describe('the step an order has reached, from its rows', () => {
  test('an unpaid order is placed, whatever its lines say', () => {
    expect(stepOfRows(order({ paid: false }), [line({ state: 'ready' })], [])).toBe('placed')
  })

  test('a paid order with nothing shipped is what its lines to make say, as a line write would leave it', () => {
    for (const states of [['to_build', 'to_build'], ['building', 'to_build'], ['ready', 'to_build'], ['ready', 'ready']] as const) {
      const items = states.map((state) => line({ state }))
      expect(stepOfRows(order(), items, [])).toBe(stepAfterLines({ delivery: 'shipping', step: 'placed', paid: true, cancelled: false }, items))
    }
    expect(stepOfRows(order(), [line({ state: 'ready' }), line({ state: 'building' })], [])).toBe('in_production')
    expect(stepOfRows(order(), [line({ state: 'ready' }), line({ fromStock: true, state: 'ready' })], [])).toBe('built')
  })

  test('THE SHARED TABLE: with nothing shipped, the backfill reads the lines exactly as a line write leaves a new paid order, for every delivery and every one or two lines', () => {
    // a line from stock is never to build or being built
    const shapes = [false, true].flatMap((fromStock) => ITEM_STATES.filter((state) => !fromStock || state === 'ready' || state === 'delivered').map((state) => ({ fromStock, state })))
    const sets = [[], ...shapes.map((one) => [one]), ...shapes.flatMap((one) => shapes.map((two) => [one, two]))]
    let compared = 0
    for (const delivery of DELIVERIES) {
      for (const set of sets) {
        const items = set.map((one) => line(one))
        const live = stepAfterLines({ delivery, step: 'placed', paid: true, cancelled: false }, items)
        expect([delivery, set, stepOfRows(order({ delivery }), items, [])]).toEqual([delivery, set, live])
        compared++
      }
    }
    expect(compared).toBe(3 * (1 + 6 + 36))
  })

  test('a paid order of stock items only is placed, in the backfill as live, until a label, a handover or a person moves it; handed over once every one is delivered', () => {
    const ready = [line({ fromStock: true, state: 'ready' }), line({ fromStock: true, state: 'ready' })]
    expect(stepOfRows(order(), ready, [])).toBe('placed')
    expect(stepAfterLines({ delivery: 'shipping', step: 'placed', paid: true, cancelled: false }, ready)).toBe('placed')
    const gone = [line({ fromStock: true, state: 'delivered' })]
    expect(stepOfRows(order({ delivery: 'pickup' }), gone, [])).toBe('picked_up')
    expect(stepAfterLines({ delivery: 'pickup', step: 'placed', paid: true, cancelled: false }, gone)).toBe('picked_up')
  })

  test('only lines from stock, or no lines: placed', () => {
    expect(stepOfRows(order(), [line({ fromStock: true, state: 'ready' })], [])).toBe('placed')
    expect(stepOfRows(order(), [], [])).toBe('placed')
  })

  test('a live shipment out: shipped, or ready for pickup; a local delivery has no such step and reads its lines', () => {
    expect(stepOfRows(order(), [line({ state: 'ready' })], [ship()])).toBe('shipped')
    expect(stepOfRows(order({ delivery: 'pickup' }), [line({ state: 'ready' })], [ship()])).toBe('ready_for_pickup')
    expect(stepOfRows(order({ delivery: 'local_delivery' }), [line({ state: 'ready' })], [ship()])).toBe('built')
    // one being bought, or given back, is not a shipment
    expect(stepOfRows(order(), [line({ state: 'ready' })], [ship({ status: 'buying' }), ship({ status: 'voided' })])).toBe('built')
  })

  test('every live shipment arrived, or every line delivered: delivered, or picked up', () => {
    expect(stepOfRows(order(), [line({ state: 'ready' })], [ship({ deliveredDay: '2026-12-14' }), ship({ status: 'voided' })])).toBe('delivered')
    expect(stepOfRows(order(), [line({ state: 'ready' })], [ship({ status: 'delivered' })])).toBe('delivered')
    expect(stepOfRows(order(), [line({ state: 'ready' })], [ship({ deliveredDay: '2026-12-14' }), ship()])).toBe('shipped')
    expect(stepOfRows(order({ delivery: 'pickup' }), [line({ state: 'delivered' })], [])).toBe('picked_up')
    expect(stepOfRows(order({ delivery: 'local_delivery' }), [line({ state: 'delivered' }), line({ fromStock: true, state: 'delivered' })], [])).toBe('delivered')
    expect(stepOfRows(order(), [line({ state: 'delivered' }), line({ state: 'ready' })], [])).toBe('built')
  })
})

describe('the days that are known', () => {
  test('built on the day the last build task was ticked, only when every line to make has one', () => {
    const made = [line({ state: 'ready', builtDay: '2026-12-08' }), line({ state: 'ready', builtDay: '2026-12-11' }), line({ fromStock: true, state: 'ready' })]
    expect(knownDays('shipping', 'built', made, [])).toEqual({ built: '2026-12-11' })
    expect(knownDays('shipping', 'built', [...made, line({ state: 'ready' })], [])).toEqual({})
    expect(knownDays('shipping', 'built', [line({ fromStock: true, state: 'ready' })], [])).toEqual({})
  })

  test('shipped on the first live shipment, delivered on the last arrival; in production is never known', () => {
    const made = [line({ state: 'ready', builtDay: '2026-12-08' })]
    const ships = [ship({ shippedDay: '2026-12-10', deliveredDay: '2026-12-14' }), ship({ shippedDay: '2026-12-09', deliveredDay: '2026-12-13' }), ship({ status: 'voided', shippedDay: '2026-12-01' })]
    expect(knownDays('shipping', 'delivered', made, ships)).toEqual({ built: '2026-12-08', shipped: '2026-12-09', delivered: '2026-12-14' })
    expect(knownDays('shipping', 'shipped', made, ships)).toEqual({ built: '2026-12-08', shipped: '2026-12-09' })
    expect(knownDays('pickup', 'picked_up', made, [ship({ shippedDay: null, deliveredDay: '2026-12-12' })])).toEqual({ built: '2026-12-08', picked_up: '2026-12-12' })
    // delivered by its lines, with nothing to say when
    expect(knownDays('local_delivery', 'delivered', [line({ state: 'delivered' })], [])).toEqual({})
  })
})

test('the plan: an order with a step is kept, one that reads as placed is not written, the rest are set; an order with no link is listed', () => {
  const plan = planSteps({
    orders: [
      order({ id: 'a', number: 1, step: 'shipped' }),
      order({ id: 'b', number: 2, paid: false, hasToken: false }),
      order({ id: 'c', number: 3 }),
      order({ id: 'd', number: 4, delivery: 'pickup', hasToken: false }),
      // a word that is no step is not a step held
      order({ id: 'e', number: 5, step: 'to_make' }),
    ],
    items: [line({ orderId: 'a', state: 'to_build' }), line({ orderId: 'c', state: 'ready', builtDay: '2026-12-08' }), line({ orderId: 'd', state: 'building' }), line({ orderId: 'e' })],
    shipments: [ship({ orderId: 'c' })],
  })
  expect(plan).toEqual({
    updates: [
      { id: 'c', number: 3, delivery: 'shipping', step: 'shipped', stepDays: { built: '2026-12-08', shipped: '2026-12-10' } },
      { id: 'd', number: 4, delivery: 'pickup', step: 'in_production', stepDays: {} },
    ],
    kept: 1,
    placed: 2,
    needToken: ['b', 'd'],
  })
  expect(summaryLines(plan, 3, false)).toEqual([
    '5 orders: 2 to set, 2 read as Placed (nothing is written for those), 1 already hold a step (left as they are)',
    '  Shipped: 1',
    '  In production: 1',
    '1 of the 2 have at least one known day',
    '2 orders have no receipt link: each gets a new one',
    '3 order projects are not named as the order is now: each is renamed',
  ])
  expect(summaryLines(plan, 0, true)).toContain('  #0003 (shipping): Shipped (built 2026-12-08, shipped 2026-12-10)')
  expect(summaryLines(plan, 0, true)).toContain('  #0004 (pickup): In production')
})

test('run again after its own writes, the plan sets nothing', () => {
  const rows: StepRows = { orders: [order()], items: [line({ state: 'ready' })], shipments: [] }
  const first = planSteps(rows)
  expect(first.updates).toHaveLength(1)
  const second = planSteps({ ...rows, orders: [order({ step: first.updates[0].step })] })
  expect(second.updates).toEqual([])
  expect(second.kept).toBe(1)
})
