import { LIST_TABS, MONEY_LABELS, MONEY_TONES, PAY_WAY_WORDS, STEP_TONES, TAB_LABELS, groupsFor, inTab, moneyMarkOf, moneyMenu, owesMoney, pickTab, rowNote, stepChoices, tabCounts } from './list'
import { ORDER_STEPS } from './order'
import type { OrderSummary } from './order'

const row = (number: number, over: Partial<OrderSummary> = {}): OrderSummary => ({
  id: `o${number}`, number, customerName: 'Sarah K.', delivery: 'shipping', step: 'placed', stepDays: {}, money: 'paid', cancelled: false, hasEmail: true,
  itemsLine: '', totalCents: 0, placedDay: '2026-12-01', paidDay: '2026-12-01', dueDay: '2026-12-31', stripeHolds: false, payIsFinal: false, refundLeftCents: null, ...over,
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
  test('the tab asked for is one of the three, and anything else is Open: the old Unpaid tab too', () => {
    expect(LIST_TABS).toEqual(['open', 'done', 'cancelled'])
    for (const tab of LIST_TABS) expect(pickTab(tab)).toBe(tab)
    for (const other of [undefined, null, '', 'unpaid', 'paid', 'Open', ['done'], 3]) expect(pickTab(other)).toBe('open')
    expect(TAB_LABELS).toEqual({ open: 'Open', done: 'Done', cancelled: 'Cancelled' })
  })

  test('an order owes money while it is not paid, a bank payment on its way included; paid or refunded, it owes none', () => {
    expect((['unpaid', 'clearing', 'paid', 'refunded'] as const).map((money) => owesMoney({ money }))).toEqual([true, true, false, false])
  })

  test('a paid order is in Open until it is handed over, then in Done; Cancelled is its own', () => {
    for (const step of ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup'] as const) {
      expect([step, inTab(row(1, { step }), 'open'), inTab(row(1, { step }), 'done')]).toEqual([step, true, false])
    }
    for (const step of ['delivered', 'picked_up'] as const) expect([step, inTab(row(1, { step }), 'open'), inTab(row(1, { step }), 'done')]).toEqual([step, false, true])
    // refunded in full owes nothing: it is done once it is handed over
    expect(LIST_TABS.filter((tab) => inTab(row(1, { step: 'delivered', money: 'refunded' }), tab))).toEqual(['done'])
    const cancelled = row(1, { cancelled: true, step: 'delivered', ...unpaid })
    expect(LIST_TABS.filter((tab) => inTab(cancelled, tab))).toEqual(['cancelled'])
  })

  test('an order that owes money is open whatever its step: delivered or picked up and not paid, it stays in Open until it is paid', () => {
    for (const step of ORDER_STEPS) {
      for (const money of ['unpaid', 'clearing'] as const) expect([step, money, LIST_TABS.filter((tab) => inTab(row(1, { ...unpaid, money, step }), tab))]).toEqual([step, money, ['open']])
    }
    // paid, the same order at its last step is done
    expect(LIST_TABS.filter((tab) => inTab(row(1, { step: 'picked_up' }), tab))).toEqual(['done'])
  })

  test('every order is on exactly one tab', () => {
    for (const step of ORDER_STEPS) for (const money of ['paid', 'unpaid', 'clearing', 'refunded'] as const) for (const cancelled of [false, true]) {
      expect(LIST_TABS.filter((tab) => inTab(row(1, { step, money, cancelled }), tab))).toHaveLength(1)
    }
  })

  test('the counts', () => {
    const rows = [row(1), row(2, unpaid), row(3, { step: 'delivered' }), row(4, { cancelled: true }), row(5, { step: 'built' }), row(6, { ...unpaid, step: 'delivered' }), row(7, { ...unpaid, money: 'clearing', step: 'picked_up' })]
    expect(tabCounts(rows)).toEqual({ open: 5, done: 1, cancelled: 1 })
    expect(tabCounts([])).toEqual({ open: 0, done: 0, cancelled: 0 })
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

  test('an order handed over and not paid has its own group in Open, after the others: Delivered, Picked up', () => {
    const groups = groupsFor('open', [row(1), row(2, { ...unpaid, placedDay: '2026-12-09' }), row(3, { ...unpaid, placedDay: '2026-12-03' }), row(4, { ...unpaid, step: 'picked_up', delivery: 'pickup' }), row(5, { ...unpaid, money: 'clearing', step: 'delivered' }), row(6, { step: 'delivered' })])
    expect(numbers(groups)).toEqual([['Placed', [3, 2, 1]], ['Delivered', [5]], ['Picked up', [4]]])
    // and Done does not hold them
    expect(numbers(groupsFor('done', [row(4, { ...unpaid, step: 'picked_up', delivery: 'pickup' }), row(6, { step: 'delivered' })]))).toEqual([['Done', [6]]])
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

test('every step has a tone, quiet at the start: nothing started is gray, the customer has it is green', () => {
  expect(Object.keys(STEP_TONES).sort()).toEqual([...ORDER_STEPS].sort())
  expect(STEP_TONES).toEqual({ placed: 'neutral', in_production: 'blue', built: 'orange', shipped: 'blue', ready_for_pickup: 'blue', delivered: 'green', picked_up: 'green' })
})

describe('what a row\'s money menu offers', () => {
  const of = (over: Partial<OrderSummary> = {}) => moneyMenu(row(1, { itemsLine: 'Chuck', ...over }))
  const labels = (menu: ReturnType<typeof moneyMenu>) => menu.choices.map((choice) => (choice.current ? `[${choice.label}]` : choice.label))

  test('not paid: the ways it was paid by hand, the order page\'s own, each saved at the pick', () => {
    const menu = of(unpaid)
    expect(labels(menu)).toEqual(['[Unpaid]', 'Paid by Shopify', 'Paid by cash', 'Paid by transfer', 'Paid another way'])
    expect(menu.choices.map((choice) => choice.act)).toEqual([null, { kind: 'pay', via: 'shopify', final: false }, { kind: 'pay', via: 'cash', final: false }, { kind: 'pay', via: 'transfer', final: false }, { kind: 'pay', via: 'other', final: false }])
    expect(menu.choices.map((choice) => choice.tone)).toEqual(['orange', 'green', 'green', 'green', 'green'])
    expect(menu.note).toBeNull()
  })

  test('not paid, and paying it could not be taken back: the same ways, each asking first (three dots), never saved at the pick', () => {
    const menu = of({ ...unpaid, step: 'delivered', payIsFinal: true })
    expect(labels(menu)).toEqual(['[Unpaid]', 'Paid by Shopify...', 'Paid by cash...', 'Paid by transfer...', 'Paid another way...'])
    expect(menu.choices.slice(1).map((choice) => choice.act)).toEqual([{ kind: 'pay', via: 'shopify', final: true }, { kind: 'pay', via: 'cash', final: true }, { kind: 'pay', via: 'transfer', final: true }, { kind: 'pay', via: 'other', final: true }])
    expect(menu.note).toBeNull()
  })

  test('the way picked, as the confirm says it after the amount', () => {
    expect(PAY_WAY_WORDS).toEqual({ shopify: 'by Shopify', cash: 'by cash', transfer: 'by transfer', other: 'another way' })
  })

  test('not paid and no items: nothing to pick, and the one line says why, as the order page words it', () => {
    for (const money of ['unpaid', 'clearing'] as const) {
      const menu = of({ ...unpaid, money, itemsLine: '' })
      expect(menu.choices.map((choice) => choice.act)).toEqual([null])
      expect(menu.note).toBe('Add an item first.')
    }
  })

  test('a bank payment clearing: Mark paid asks first, as the order page does', () => {
    const menu = of({ ...unpaid, money: 'clearing' })
    expect(labels(menu)).toEqual(['[Payment clearing]', 'Mark paid...'])
    expect(menu.choices[1].act).toEqual({ kind: 'ask_pay' })
    expect(menu.note).toBeNull()
  })

  test('paid, or refunded in full: Not paid after all, asked first; never while Stripe holds its money, which has no way back', () => {
    for (const [money, label] of [['paid', 'Paid'], ['refunded', 'Refunded']] as const) {
      const menu = of({ money })
      expect(labels(menu)).toEqual([`[${label}]`, 'Not paid after all...'])
      expect(menu.choices[1].act).toEqual({ kind: 'ask_unpay' })
      expect(menu.note).toBeNull()
    }
    expect(of({ stripeHolds: true })).toEqual({ choices: [], note: null })
  })

  test('an order Stripe paid that still holds money: Refund, asked first; nothing else, as there is no way back by hand', () => {
    const menu = of({ stripeHolds: true, refundLeftCents: 5000 })
    expect(labels(menu)).toEqual(['[Paid]', 'Refund...'])
    expect(menu.choices[1].act).toEqual({ kind: 'ask_refund' })
    expect(menu.note).toBeNull()
    // Stripe holds money of an order paid by hand (a stray payment): no Refund here, it is refunded in Stripe
    expect(of({ stripeHolds: true, refundLeftCents: null })).toEqual({ choices: [], note: null })
    // refunded in full: nothing left to refund, and Not paid after all is back
    expect(labels(of({ money: 'refunded', stripeHolds: false, refundLeftCents: null }))).toEqual(['[Refunded]', 'Not paid after all...'])
    // a cancelled order's row offers nothing: it is refunded from its page
    expect(of({ cancelled: true, stripeHolds: true, refundLeftCents: 5000 })).toEqual({ choices: [], note: null })
  })

  test('a cancelled order has no menu, whatever its money', () => {
    for (const money of ['paid', 'unpaid', 'clearing', 'refunded'] as const) expect(of({ cancelled: true, money })).toEqual({ choices: [], note: null })
  })

  test('the choice marked is the one the pill says, in the pill\'s own tone', () => {
    for (const money of ['paid', 'unpaid', 'clearing', 'refunded'] as const) {
      const [first, ...rest] = of({ money }).choices
      expect([first.label, first.tone, first.current]).toEqual([MONEY_LABELS[money], MONEY_TONES[money], true])
      expect(rest.some((choice) => choice.current)).toBe(false)
    }
  })
})
