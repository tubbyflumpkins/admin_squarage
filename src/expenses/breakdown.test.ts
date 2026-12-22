import { breakdown, periodHref, periodRange, readPeriod } from './breakdown'
import type { ExpenseRow } from './expense'

const today = '2026-03-14'

let n = 0
function row(day: string | null, costCents: number, category = 'Materials', paidBy = 'Squarage'): ExpenseRow {
  n += 1
  return { id: `e${n}`, day, name: `Expense ${n}`, vendor: '', category, paidBy, costCents }
}

const rows = [
  row('2026-03-02', -10000, 'Materials', 'Squarage'),
  row('2026-03-10', -2550, 'Tools', 'Dylan'),
  row('2026-03-11', 50000, 'Revenue', 'Revenue'),
  row('2026-02-20', -4000, 'Tools', 'Squarage'),
  row('2026-01-05', -1000, 'Snacks', 'Thomas'),
  row('2025-12-31', -7000, 'Materials', 'Squarage'),
  row('2025-06-01', -3000, 'Shipping', 'Squarage'),
  row(null, -999, 'Materials', 'Squarage'),
]

test('the period in the address: anything unreadable is this year, which is the bare page', () => {
  expect(readPeriod('last-month')).toBe('last-month')
  expect(readPeriod('soon')).toBe('this-year')
  expect(readPeriod(['all', 'x'])).toBe('this-year')
  expect(readPeriod(undefined)).toBe('this-year')
  expect(periodHref('this-year')).toBe('/expenses/breakdown')
  expect(periodHref('all')).toBe('/expenses/breakdown?period=all')
})

test('each period has its days and its name; last month from January is last December', () => {
  expect(periodRange('this-month', today)).toEqual({ from: '2026-03-01', to: '2026-03-31', name: 'March 2026' })
  expect(periodRange('last-month', '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31', name: 'December 2025' })
  expect(periodRange('last-year', today)).toEqual({ from: '2025-01-01', to: '2025-12-31', name: '2025' })
  expect(periodRange('all', today)).toEqual({ from: null, to: null, name: 'All years' })
})

test('this month: money out by category and by who paid, largest first, money in apart, no timeline', () => {
  const b = breakdown(rows, 'this-month', today)
  expect(b.spentCents).toBe(12550)
  expect(b.inCents).toBe(50000)
  expect(b.outCount).toBe(2)
  expect(b.byCategory).toEqual([
    { name: 'Materials', cents: 10000 },
    { name: 'Tools', cents: 2550 },
  ])
  expect(b.byPaidBy).toEqual([
    { name: 'Squarage', cents: 10000 },
    { name: 'Dylan', cents: 2550 },
  ])
  expect(b.timeline).toBeNull()
})

test('this year: month by month up to the current month, empty months at zero', () => {
  const b = breakdown(rows, 'this-year', today)
  expect(b.spentCents).toBe(17550)
  expect(b.timeline).toEqual({
    unit: 'month',
    points: [
      { label: 'Jan', cents: 1000 },
      { label: 'Feb', cents: 4000 },
      { label: 'Mar', cents: 12550 },
    ],
  })
})

test('this year runs on to a later month an expense is already dated in, so Spent and the bars agree', () => {
  const b = breakdown([...rows, row('2026-05-20', -600, 'Tools')], 'this-year', today)
  expect(b.timeline?.points.map((p) => p.label)).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May'])
  expect(b.timeline?.points.reduce((sum, p) => sum + p.cents, 0)).toBe(b.spentCents)
})

test('a $0.00 row is in no count and no split', () => {
  const b = breakdown([row('2026-03-02', 0, 'Odd'), row('2026-03-02', -100, 'Tools')], 'this-month', today)
  expect(b.outCount).toBe(1)
  expect(b.byCategory.map((s) => s.name)).toEqual(['Tools'])
})

test('last year: all twelve months', () => {
  const b = breakdown(rows, 'last-year', today)
  expect(b.spentCents).toBe(10000)
  expect(b.timeline?.points).toHaveLength(12)
  expect(b.timeline?.points[5]).toEqual({ label: 'Jun', cents: 3000 })
  expect(b.timeline?.points[11]).toEqual({ label: 'Dec', cents: 7000 })
})

test('All: every row, the undated one too, and year by year from the first year', () => {
  const b = breakdown(rows, 'all', today)
  expect(b.spentCents).toBe(28549)
  expect(b.byCategory[0]).toEqual({ name: 'Materials', cents: 17999 })
  expect(b.timeline).toEqual({
    unit: 'year',
    points: [
      { label: '2025', cents: 10000 },
      { label: '2026', cents: 17550 },
    ],
  })
})

test('a tie in amount goes by name; no rows is all zero', () => {
  const tied = breakdown([row('2026-03-01', -100, 'Zinc'), row('2026-03-01', -100, 'Ash')], 'this-month', today)
  expect(tied.byCategory.map((s) => s.name)).toEqual(['Ash', 'Zinc'])
  expect(breakdown([], 'all', today)).toEqual({ spentCents: 0, inCents: 0, outCount: 0, byCategory: [], byPaidBy: [], timeline: { unit: 'year', points: [] } })
})
