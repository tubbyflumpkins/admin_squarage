import { countedLines, monthSales, numbersFor, pickYear, yearsFor, type CountedOrder, type PaidLine, type Spend } from './numbers'

// The carried sales' shape, amounts only: the old tracker's Analysis tab's real month totals for 2025 and 2026
let next = 0
const line = (paidDay: string, cents: number, more: Partial<PaidLine> = {}): PaidLine => ({
  paidDay,
  cents,
  collection: 'Warped',
  channel: 'Website',
  orderId: `o${++next}`,
  ...more,
})
const LINES: PaidLine[] = [
  line('2025-01-04', 45000), line('2025-01-19', 88500, { collection: 'Posé', channel: 'Instagram' }),
  line('2025-02-11', 10000, { collection: '' }),
  line('2025-03-02', 37500),
  line('2025-04-30', 45000),
  line('2025-05-15', 35000, { channel: '' }),
  line('2025-06-01', 60000), line('2025-06-28', 50000, { collection: 'Posé' }),
  line('2025-07-07', 116000),
  line('2025-08-20', 50000),
  line('2025-10-10', 130000, { collection: 'Tiled', channel: 'Referral' }),
  line('2025-12-31', 55000),
  line('2026-01-01', 0), // paid on the first of a year: January of that year, not December before
  line('2026-12-03', 205000),
]
const LINES_2026 = LINES.filter((l) => l.paidDay !== '2026-01-01')

test('2025 by month is the old Analysis tab: twelve months, the empty ones zero', () => {
  const numbers = numbersFor(2025, LINES, [])
  expect(numbers.months.map((m) => m.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  expect(numbers.months.map((m) => m.revenueCents)).toEqual([133500, 10000, 37500, 45000, 35000, 110000, 116000, 50000, 0, 130000, 0, 55000])
  expect(numbers.revenueCents).toBe(722000)
})

test('2026 is December 205000 and nothing else', () => {
  const numbers = numbersFor(2026, LINES_2026, [])
  expect(numbers.months.map((m) => m.revenueCents)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 205000])
  expect(numbers.revenueCents).toBe(205000)
  expect(numbers.orders).toBe(1)
  expect(numbers.averageCents).toBe(205000)
})

test('a line paid 2025-12-31 is December 2025; one paid 2026-01-01 is January 2026', () => {
  const lines = [line('2025-12-31', 100), line('2026-01-01', 200)]
  expect(numbersFor(2025, lines, []).months[11].revenueCents).toBe(100)
  expect(numbersFor(2025, lines, []).months[0].revenueCents).toBe(0)
  expect(numbersFor(2026, lines, []).months[0].revenueCents).toBe(200)
  expect(numbersFor(2026, lines, []).months[11].revenueCents).toBe(0)
})

test('two lines of one order count as one order, and the average is revenue over orders, rounded', () => {
  const lines = [line('2025-03-01', 1000, { orderId: 'a' }), line('2025-03-01', 1001, { orderId: 'a' }), line('2025-03-09', 0, { orderId: 'b' })]
  const numbers = numbersFor(2025, lines, [])
  expect(numbers.orders).toBe(2)
  expect(numbers.averageCents).toBe(1001) // 2001 / 2 = 1000.5
})

test('with no orders the average is 0', () => {
  const numbers = numbersFor(2024, LINES, [])
  expect(numbers).toMatchObject({ revenueCents: 0, orders: 0, averageCents: 0, byCollection: [], byChannel: [] })
})

test('spend is counted in its own year and month', () => {
  const spend: Spend[] = [{ day: '2025-01-31', cents: 500 }, { day: '2025-01-01', cents: 250 }, { day: '2025-12-31', cents: 1 }, { day: '2026-01-01', cents: 9 }]
  const numbers = numbersFor(2025, [], spend)
  expect(numbers.months[0].expenseCents).toBe(750)
  expect(numbers.months[11].expenseCents).toBe(1)
  expect(numbers.expenseCents).toBe(751)
  expect(numbersFor(2026, [], spend).expenseCents).toBe(9)
})

test('by collection and by channel: largest first, distinct orders, an empty name is Not set', () => {
  const numbers = numbersFor(2025, LINES, [])
  expect(numbers.byCollection).toEqual([
    { name: 'Warped', cents: 443500, orders: 8 },
    { name: 'Posé', cents: 138500, orders: 2 },
    { name: 'Tiled', cents: 130000, orders: 1 },
    { name: 'Not set', cents: 10000, orders: 1 },
  ])
  expect(numbers.byChannel).toEqual([
    { name: 'Website', cents: 468500, orders: 9 },
    { name: 'Referral', cents: 130000, orders: 1 },
    { name: 'Instagram', cents: 88500, orders: 1 },
    { name: 'Not set', cents: 35000, orders: 1 },
  ])
})

test('one order with lines in two collections counts once in each', () => {
  const lines = [line('2025-03-01', 1000, { orderId: 'a', collection: 'Warped' }), line('2025-03-01', 500, { orderId: 'a', collection: 'Tiled' })]
  const numbers = numbersFor(2025, lines, [])
  expect(numbers.byCollection).toEqual([{ name: 'Warped', cents: 1000, orders: 1 }, { name: 'Tiled', cents: 500, orders: 1 }])
  expect(numbers.orders).toBe(1)
})

test("monthSales is the month's revenue and distinct orders", () => {
  const lines = [line('2026-12-01', 100, { orderId: 'a' }), line('2026-12-10', 50, { orderId: 'a' }), line('2026-12-31', 7, { orderId: 'b' }), line('2026-11-30', 1000), line('2025-12-10', 1000)]
  expect(monthSales(lines, '2026-12-10')).toEqual({ revenueCents: 157, orders: 2 })
  expect(monthSales([], '2026-12-10')).toEqual({ revenueCents: 0, orders: 0 })
})

test('the years: both lists and this year, newest first, once each', () => {
  expect(yearsFor([2025, 2026], [2024, 2025], 2026)).toEqual([2026, 2025, 2024])
  expect(yearsFor([], [], 2026)).toEqual([2026])
  expect(yearsFor([2027], [], 2026)).toEqual([2027, 2026])
})

test.each([
  [undefined, 2026],
  ['2025', 2025],
  ['2024', 2026],
  ['2025x', 2026],
  [' 2025', 2026],
  ['<b>', 2026],
  [['2025', '2024'], 2026],
  ['', 2026],
])('the year asked for, %j, is read only when it is in the list', (asked, year) => {
  expect(pickYear(asked, [2026, 2025])).toBe(year)
})

// What one order adds to Numbers: its lines, after a Stripe refund, and nothing while a bank payment clears

const counted = {
  id: 'r1',
  channel: 'Website',
  paidDay: '2026-12-05',
  paidVia: 'stripe',
  cancelled: false,
  paymentPendingAt: null,
  stripePaidCents: 108_000,
  refundedCents: null,
  items: [
    { collection: 'Warped', quantity: 1, unitCents: 60_000, state: 'to_build' },
    { collection: 'Posé', quantity: 1, unitCents: 40_000, state: 'to_build' },
  ],
} as const satisfies CountedOrder

test('a paid order adds each line, shipping and tax left out, as before', () => {
  expect(countedLines({ ...counted, paidVia: 'cash', stripePaidCents: null })).toEqual([
    { paidDay: '2026-12-05', collection: 'Warped', channel: 'Website', cents: 60_000, orderId: 'r1' },
    { paidDay: '2026-12-05', collection: 'Posé', channel: 'Website', cents: 40_000, orderId: 'r1' },
  ])
  expect(countedLines(counted).map((l) => l.cents)).toEqual([60_000, 40_000])
})

test('a part refund comes off the lines, shared by their size, to the cent', () => {
  expect(countedLines({ ...counted, refundedCents: 10_000 }).map((l) => l.cents)).toEqual([54_000, 36_000])
  const odd = countedLines({ ...counted, refundedCents: 1 }).map((l) => l.cents)
  expect(odd.reduce((a, b) => a + b, 0)).toBe(99_999)
  expect(numbersFor(2026, countedLines({ ...counted, refundedCents: 10_000 }), []).revenueCents).toBe(90_000)
})

test('a refund larger than the lines leaves them at nothing, still one order', () => {
  const lines = countedLines({ ...counted, refundedCents: 105_000 })
  expect(lines.map((l) => l.cents)).toEqual([0, 0])
  expect(numbersFor(2026, lines, []).orders).toBe(1)
})

test('an order refunded in full adds nothing, not even an order', () => {
  expect(countedLines({ ...counted, refundedCents: 108_000 })).toEqual([])
  expect(numbersFor(2026, countedLines({ ...counted, refundedCents: 108_000 }), [])).toMatchObject({ revenueCents: 0, orders: 0 })
})

test('a clearing order adds nothing, nor does an unpaid or a cancelled one', () => {
  const clearing = { ...counted, paidDay: null, paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-04T12:00:00Z') }
  expect(countedLines(clearing)).toEqual([])
  expect(countedLines({ ...clearing, paymentPendingAt: null })).toEqual([])
  expect(countedLines({ ...counted, cancelled: true })).toEqual([])
})

test('lines of nothing stay nothing after a refund', () => {
  const free = { ...counted, items: [{ collection: 'Warped', quantity: 1, unitCents: 0, state: 'to_build' }] } as const
  expect(countedLines({ ...free, refundedCents: 500 }).map((l) => l.cents)).toEqual([0])
})

test("a year in which every paid order was refunded in full is still offered, and its numbers are $0, never divided by", () => {
  // the order is still paid and not cancelled, so orderYears still names its year
  const refunded = { ...counted, paidDay: '2024-06-01', refundedCents: 108_000 } as const
  const lines = countedLines(refunded)
  expect(lines).toEqual([])
  expect(yearsFor([2024], [], 2026)).toEqual([2026, 2024])
  const numbers = numbersFor(2024, lines, [])
  expect(numbers).toMatchObject({ revenueCents: 0, orders: 0, averageCents: 0, expenseCents: 0, byCollection: [], byChannel: [] })
  expect(numbers.months.every((m) => m.revenueCents === 0)).toBe(true)
  expect(Number.isFinite(numbers.averageCents)).toBe(true)
})

test("Home's month: a clearing order adds nothing, a refunded one adds what was kept, one refunded in full adds nothing", () => {
  const clearing = { ...counted, id: 'c1', paidDay: null, paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-04T12:00:00Z') }
  const part = { ...counted, id: 'p1', refundedCents: 10_000 }
  const whole = { ...counted, id: 'w1', refundedCents: 108_000 }
  const lines = [clearing, part, whole].flatMap(countedLines)
  expect(monthSales(lines, '2026-12-10')).toEqual({ revenueCents: 90_000, orders: 1 })
})

test('a discount comes off the lines, shared by their size, as a refund does: the studio never had it', () => {
  expect(countedLines({ ...counted, stripePaidCents: 98_000, discountCents: 10_000 }).map((l) => l.cents)).toEqual([54_000, 36_000])
  expect(countedLines({ ...counted, stripePaidCents: 98_000, discountCents: 10_000, refundedCents: 9_000 }).map((l) => l.cents)).toEqual([48_600, 32_400])
  expect(countedLines({ ...counted, discountCents: 0 })).toEqual(countedLines(counted))
  expect(numbersFor(2026, countedLines({ ...counted, stripePaidCents: 98_000, discountCents: 10_000 }), []).revenueCents).toBe(90_000)
})
