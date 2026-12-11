import { directionOf, signedCents, spendOf, summarize, type ExpenseRow } from './expense'

const row = (costCents: number, category = 'Materials'): ExpenseRow => ({ id: String(Math.random()), day: '2026-03-05', name: 'x', vendor: '', category, paidBy: 'Squarage', costCents })

test('a positive stored cost is money in; negative is money out', () => {
  expect(directionOf(1250)).toBe('in')
  expect(directionOf(-1250)).toBe('out')
})

test('money out is stored negative, money in positive', () => {
  expect(signedCents(1250, 'out')).toBe(-1250)
  expect(signedCents(1250, 'in')).toBe(1250)
})

test('Spent sums money out as a positive amount; Money in sums money in; the top category counts money out only', () => {
  const summary = summarize([row(-1000, 'Materials'), row(-2500, 'Workshop'), row(-2000, 'Materials'), row(90000, 'Revenue'), row(500, 'Workshop')])
  expect(summary).toEqual({ spentCents: 5500, inCents: 90500, top: { category: 'Materials', cents: 3000 } })
})

test('with no money out there is no top category', () => {
  expect(summarize([row(500, 'Revenue')])).toEqual({ spentCents: 0, inCents: 500, top: null })
  expect(summarize([])).toEqual({ spentCents: 0, inCents: 0, top: null })
})

test('a tie for the top category goes to the first by name', () => {
  expect(summarize([row(-100, 'Workshop'), row(-100, 'Admin')]).top).toEqual({ category: 'Admin', cents: 100 })
})

test('spend is money out alone, as a positive amount on its day; an expense with no day is on no month', () => {
  const rows = [row(-1000), row(2500), { ...row(-300), day: null }, { ...row(-75), day: '2026-04-01' }, row(0)]
  expect(spendOf(rows)).toEqual([{ day: '2026-03-05', cents: 1000 }, { day: '2026-04-01', cents: 75 }, { day: '2026-03-05', cents: 0 }])
})
