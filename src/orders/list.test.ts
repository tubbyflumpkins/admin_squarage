import { LIST_TABS, MONEY_LABELS, MONEY_TONES, TAB_LABELS, groupsFor, inTab, moneyMarkOf, pickTab, rowNote, stepChoices, tabCounts } from './list'
import type { OrderSummary } from './order'

const row = (number: number, over: Partial<OrderSummary> = {}): OrderSummary => ({
  id: `o${number}`, number, customerName: 'Sarah K.', delivery: 'shipping', step: 'placed', stepDays: {}, money: 'paid', cancelled: false, hasEmail: true,
  itemsLine: '', totalCents: 0, placedDay: '2026-12-01', paidDay: '2026-12-01', dueDay: '2026-12-31', ...over,
})
const unpaid = { money: 'unpaid', paidDay: null, dueDay: null } as const

describe('an order\'s money, beside its step', () => {
  const none = { paidDay: null, paidVia: null, paymentPendingAt: null, stripePaidCents: null, refundedCents: null }
  test('not paid is unpaid, or clearing while a bank payment is on its way', () => {
    expect(moneyMarkOf(none)).toBe('unpaid')
    expect(moneyMarkOf({ ...none, paymentPendingAt: new Date('2026-12-10T15:00:00Z') })).toBe('clearing')
  })
  test('paid is paid, or refunded once Stripe gave back all it took; a part refund, or one of a stray payment, is still paid', () => {
    const stripe = { ...none, paidDay: '2026-12-05', paidVia: 'stripe', stripePaidCents: 45_000 } as const
    expect(moneyMarkOf({ ...none, paidDay: '2026-12-05', paidVia: 'cash' })).toBe('paid')
    expect(moneyMarkOf(stripe)).toBe('paid')
    expect(moneyMarkOf({ ...stripe, refundedCents: 44_999 })).toBe('paid')
    expect(moneyMarkOf({ ...stripe, refundedCents: 45_000 })).toBe('refunded')
    expect(moneyMarkOf({ ...stripe, paidVia: 'cash', refundedCents: 45_000 })).toBe('paid')
  })
  test('each has a label and a tone', () => {
    expect(MONEY_LABELS).toEqual({ paid: 'Paid', unpaid: 'Unpaid', clearing: 'Payment clearing', refunded: 'Refunded' })
    expect(Object.keys(MONEY_TONES).sort()).toEqual(Object.keys(MONEY_LABELS).sort())
  })
})

describe('the tabs', () => {
  test('the tab asked for is one of the four, and anything else is Open', () => {
    for (const tab of LIST_TABS) expect(pickTab(tab)).toBe(tab)
    for (const other of [undefined, null, '', 'paid', 'Open', ['done'], 3]) expect(pickTab(other)).toBe('open')
    expect(TAB_LABELS).toEqual({ open: 'Open', unpaid: 'Unpaid', done: 'Done', cancelled: 'Cancelled' })
  })

  test('Open is every order not handed over and not cancelled; Done the ones handed over; Cancelled its own', () => {
    for (const step of ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup'] as const) {
      expect([step, inTab(row(1, { step }), 'open'), inTab(row(1, { step }), 'done')]).toEqual([step, true, false])
    }
    for (const step of ['delivered', 'picked_up'] as const) expect([step, inTab(row(1, { step }), 'open'), inTab(row(1, { step }), 'done')]).toEqual([step, false, true])
    const cancelled = row(1, { cancelled: true, step: 'delivered', ...unpaid })
    expect(LIST_TABS.filter((tab) => inTab(cancelled, tab))).toEqual(['cancelled'])
  })

  test('Unpaid cuts across: every order not paid, clearing too, whatever its step', () => {
    expect(LIST_TABS.filter((tab) => inTab(row(1, unpaid), tab))).toEqual(['open', 'unpaid'])
    expect(LIST_TABS.filter((tab) => inTab(row(1, { ...unpaid, money: 'clearing' }), tab))).toEqual(['open', 'unpaid'])
    expect(LIST_TABS.filter((tab) => inTab(row(1, { ...unpaid, step: 'picked_up' }), tab))).toEqual(['unpaid', 'done'])
    expect(inTab(row(1, { money: 'refunded' }), 'unpaid')).toBe(false)
    expect(inTab(row(1), 'unpaid')).toBe(false)
  })

  test('the counts', () => {
    expect(tabCounts([row(1), row(2, unpaid), row(3, { step: 'delivered' }), row(4, { cancelled: true }), row(5, { step: 'built' })])).toEqual({ open: 3, unpaid: 1, done: 1, cancelled: 1 })
    expect(tabCounts([])).toEqual({ open: 0, unpaid: 0, done: 0, cancelled: 0 })
  })
})

describe('the groups of a tab', () => {
  const numbers = (groups: { label: string; rows: OrderSummary[] }[]) => groups.filter((group) => group.rows.length > 0).map((group) => [group.label, group.rows.map((r) => r.number)])

  test('Open is grouped by step in the order an order moves, the oldest build-by day first, an order with none by the day it was placed; then by number', () => {
    const groups = groupsFor('open', [
      row(1, { step: 'in_production', dueDay: '2026-12-20' }),
      row(2, { step: 'in_production', dueDay: '2026-12-10' }),
      row(3, { step: 'in_production', ...unpaid, placedDay: '2026-12-15' }),
      row(4, { step: 'placed', dueDay: '2026-12-10' }),
      row(5, { step: 'placed', dueDay: '2026-12-10' }),
      row(6, { step: 'built', delivery: 'pickup' }),
      row(7, { step: 'ready_for_pickup', delivery: 'pickup' }),
      row(8, { step: 'shipped' }),
      row(9, { step: 'delivered' }),
      row(10, { cancelled: true }),
    ])
    expect(numbers(groups)).toEqual([['Placed', [4, 5]], ['In production', [2, 3, 1]], ['Built', [6]], ['Shipped', [8]], ['Ready for pickup', [7]]])
    // every group comes back, the empty ones too: the List leaves those out
    expect(groups.map((group) => group.key)).toEqual(['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up'])
  })

  test('Unpaid is grouped the same way, and holds an unpaid order that was handed over', () => {
    const groups = groupsFor('unpaid', [row(1), row(2, { ...unpaid, placedDay: '2026-12-09' }), row(3, { ...unpaid, placedDay: '2026-12-03' }), row(4, { ...unpaid, step: 'picked_up', delivery: 'pickup' })])
    expect(numbers(groups)).toEqual([['Placed', [3, 2]], ['Picked up', [4]]])
  })

  test('Done is one group, newest first by the day it was handed over, as far as that is known', () => {
    const groups = groupsFor('done', [
      row(1, { step: 'delivered', stepDays: { delivered: '2026-12-10' } }),
      row(2, { step: 'picked_up', delivery: 'pickup', stepDays: { picked_up: '2026-12-14' } }),
      // no day known: the day it was paid stands in
      row(3, { step: 'delivered', paidDay: '2026-12-12' }),
      row(4, { step: 'delivered', stepDays: { delivered: '2026-12-10' } }),
      row(5),
    ])
    expect(numbers(groups)).toEqual([['Done', [2, 3, 4, 1]]])
  })

  test('Cancelled is one group, newest placed first', () => {
    expect(numbers(groupsFor('cancelled', [row(1, { cancelled: true, placedDay: '2026-11-01' }), row(2, { cancelled: true, placedDay: '2026-12-01' }), row(3)]))).toEqual([['Cancelled', [2, 1]]])
  })
})

describe('the few words at the end of a row', () => {
  const today = '2026-12-10'
  test('before it is built, a paid order says its build-by day, late once that day is past; an unpaid one says when it was placed', () => {
    expect(rowNote(row(1, { dueDay: '2026-12-19' }), today)).toEqual({ text: 'Build by Dec 19', late: false })
    expect(rowNote(row(1, { step: 'in_production', dueDay: '2026-12-10' }), today)).toEqual({ text: 'Build by Today', late: false })
    expect(rowNote(row(1, { step: 'in_production', dueDay: '2026-12-08' }), today)).toEqual({ text: 'Build by Dec 8', late: true })
    expect(rowNote(row(1, { ...unpaid, placedDay: '2026-12-08' }), today)).toEqual({ text: 'Placed Dec 8', late: false })
  })
  test('built, it says how it goes out', () => {
    expect(rowNote(row(1, { step: 'built', dueDay: '2026-12-01' }), today)).toEqual({ text: 'Shipping', late: false })
    expect(rowNote(row(1, { step: 'built', delivery: 'pickup' }), today).text).toBe('Pickup')
    expect(rowNote(row(1, { step: 'built', delivery: 'local_delivery' }), today).text).toBe('Local delivery')
  })
  test('from shipped on, it says the step and its day, or nothing when the day is not known', () => {
    expect(rowNote(row(1, { step: 'shipped', stepDays: { shipped: '2026-12-08' } }), today).text).toBe('Shipped Dec 8')
    expect(rowNote(row(1, { step: 'ready_for_pickup', delivery: 'pickup', stepDays: { ready_for_pickup: '2026-12-09' } }), today).text).toBe('Ready for pickup Dec 9')
    expect(rowNote(row(1, { step: 'delivered', stepDays: { shipped: '2026-12-01' } }), today).text).toBe('')
    expect(rowNote(row(1, { step: 'picked_up', delivery: 'pickup', stepDays: { picked_up: '2026-12-02' } }), today).text).toBe('Picked up Dec 2')
  })
  test('a cancelled order says when it was placed', () => {
    expect(rowNote(row(1, { cancelled: true, step: 'shipped', placedDay: '2026-11-30' }), today)).toEqual({ text: 'Placed Nov 30', late: false })
  })
})

test('a row\'s menu offers its delivery\'s own steps; one that asks something first ends in three dots', () => {
  const asks = (step: string) => step === 'shipped'
  expect(stepChoices('shipping', asks)).toEqual([
    { value: 'placed', label: 'Placed' }, { value: 'in_production', label: 'In production' }, { value: 'built', label: 'Built' }, { value: 'shipped', label: 'Shipped...' }, { value: 'delivered', label: 'Delivered' },
  ])
  expect(stepChoices('pickup', asks).map((choice) => choice.label)).toEqual(['Placed', 'In production', 'Built', 'Ready for pickup', 'Picked up'])
  expect(stepChoices('local_delivery', asks).map((choice) => choice.value)).toEqual(['placed', 'in_production', 'built', 'delivered'])
})
