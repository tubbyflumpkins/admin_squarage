import { addMonths, endOfMonth, formatMonth, shortMonth, startOfMonth, type Day } from '@/kit/days'
import { directionOf, type ExpenseRow } from './expense'

/** The periods "Where the money goes" can show, as they appear in the address (`?period=`). */
export const PERIODS = [
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'this-year', label: 'This year' },
  { value: 'last-year', label: 'Last year' },
  { value: 'all', label: 'All' },
] as const
export type Period = (typeof PERIODS)[number]['value']

/** The period in an address; anything else, or none, is this year. */
export function readPeriod(value: string | string[] | undefined): Period {
  return PERIODS.find((p) => p.value === value)?.value ?? 'this-year'
}

/** The address of a period: this year is the bare page. */
export function periodHref(period: Period): string {
  return period === 'this-year' ? '/expenses/breakdown' : `/expenses/breakdown?period=${period}`
}

/** The first and last day of a period (both null for All), and its name ("December 2026", "2026", "All years"). */
export function periodRange(period: Period, today: Day): { from: Day | null; to: Day | null; name: string } {
  const year = Number(today.slice(0, 4))
  switch (period) {
    case 'this-month':
      return { from: startOfMonth(today), to: endOfMonth(today), name: formatMonth(today) }
    case 'last-month': {
      const month = addMonths(startOfMonth(today), -1)
      return { from: month, to: endOfMonth(month), name: formatMonth(month) }
    }
    case 'this-year':
      return { from: `${year}-01-01`, to: `${year}-12-31`, name: String(year) }
    case 'last-year':
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, name: String(year - 1) }
    case 'all':
      return { from: null, to: null, name: 'All years' }
  }
}

export type Share = { name: string; cents: number }

export type Breakdown = {
  /** Money out in the period, as a positive amount. */
  spentCents: number
  /** Money in in the period. */
  inCents: number
  /** How many expenses went out. */
  outCount: number
  /** Money out by category, then by who paid: largest first, then by name. */
  byCategory: Share[]
  byPaidBy: Share[]
  /**
   * Money out over time: month by month for a year (this year up to the current month, or a later one an expense is dated in), year by year for All
   * (from the first year with an expense), none for a single month.
   */
  timeline: { unit: 'month' | 'year'; points: { label: string; cents: number }[] } | null
}

function shares(totals: Map<string, number>): Share[] {
  return [...totals].map(([name, cents]) => ({ name, cents })).sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name))
}

function add(totals: Map<string, number>, key: string, cents: number) {
  totals.set(key, (totals.get(key) ?? 0) + cents)
}

/**
 * Where the money went in a period, from the expenses as stored: money out is the negative rows (`directionOf`,
 * the one reader of the sign), shown as positive amounts. A row with no day counts only toward All, and is in no
 * month or year. Pure: works on whatever rows it is handed, typed in, imported or fed from a bank.
 */
export function breakdown(rows: readonly ExpenseRow[], period: Period, today: Day): Breakdown {
  const { from, to } = periodRange(period, today)
  const inPeriod = rows.filter((row) => from === null || (row.day !== null && to !== null && row.day >= from && row.day <= to))
  let spentCents = 0
  let inCents = 0
  let outCount = 0
  const byCategory = new Map<string, number>()
  const byPaidBy = new Map<string, number>()
  const byTime = new Map<string, number>()
  for (const row of inPeriod) {
    // A $0.00 row moves no money: in no count and no bar
    if (row.costCents === 0) continue
    if (directionOf(row.costCents) === 'in') {
      inCents += row.costCents
      continue
    }
    const cents = 0 - row.costCents
    spentCents += cents
    outCount += 1
    add(byCategory, row.category, cents)
    add(byPaidBy, row.paidBy, cents)
    if (row.day !== null) add(byTime, period === 'all' ? row.day.slice(0, 4) : row.day.slice(0, 7), cents)
  }
  return { spentCents, inCents, outCount, byCategory: shares(byCategory), byPaidBy: shares(byPaidBy), timeline: timelineOf(period, today, byTime) }
}

function timelineOf(period: Period, today: Day, byTime: Map<string, number>): Breakdown['timeline'] {
  const year = Number(today.slice(0, 4))
  if (period === 'this-year' || period === 'last-year') {
    const shown = period === 'this-year' ? year : year - 1
    // This year runs to the current month, or to a later month an expense is already dated in (one paid ahead)
    const dated = [...byTime.keys()].map((key) => Number(key.slice(5, 7)))
    const last = period === 'this-year' ? Math.max(Number(today.slice(5, 7)), ...dated) : 12
    const points = Array.from({ length: last }, (_, i) => {
      const key = `${shown}-${String(i + 1).padStart(2, '0')}`
      return { label: shortMonth(i + 1), cents: byTime.get(key) ?? 0 }
    })
    return { unit: 'month', points }
  }
  if (period === 'all') {
    const years = [...byTime.keys()].map(Number)
    if (years.length === 0) return { unit: 'year', points: [] }
    const first = Math.min(...years)
    const last = Math.max(year, ...years)
    return { unit: 'year', points: Array.from({ length: last - first + 1 }, (_, i) => ({ label: String(first + i), cents: byTime.get(String(first + i)) ?? 0 })) }
  }
  return null
}
