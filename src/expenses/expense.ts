import type { Day } from '@/kit/days'

/**
 * One expense as the list reads it. `costCents` is signed exactly as stored: negative is money out, positive is
 * money in. The sign is the truth; nothing here works it out again from the name, category or who paid.
 */
export type ExpenseRow = { id: string; day: Day | null; name: string; vendor: string; category: string; paidBy: string; costCents: number }

export type Direction = 'out' | 'in'

/** The largest amount an expense may have, in cents ($9,999,999.99): well inside the integer column, either sign. */
export const MAX_COST_CENTS = 999_999_999

/** Money in or money out, from the stored sign. The one place that reads it. */
export function directionOf(costCents: number): Direction {
  return costCents > 0 ? 'in' : 'out'
}

/** What to store for a typed amount (positive cents) and its direction. */
export function signedCents(cents: number, direction: Direction): number {
  return direction === 'in' ? cents : -cents
}

export type ExpenseSummary = { spentCents: number; inCents: number; top: { category: string; cents: number } | null }

/**
 * The page's figures, from the same rows the list shows: Spent (money out, as a positive amount), Money in, and
 * the category with the most money out (money in never counts toward it; a tie goes to the first by name).
 */
export function summarize(rows: readonly ExpenseRow[]): ExpenseSummary {
  let spentCents = 0
  let inCents = 0
  const byCategory = new Map<string, number>()
  for (const row of rows) {
    if (directionOf(row.costCents) === 'in') {
      inCents += row.costCents
    } else {
      spentCents -= row.costCents
      byCategory.set(row.category, (byCategory.get(row.category) ?? 0) - row.costCents)
    }
  }
  let top: ExpenseSummary['top'] = null
  for (const [category, cents] of [...byCategory].sort(([a], [b]) => a.localeCompare(b))) {
    if (cents > 0 && (top === null || cents > top.cents)) top = { category, cents }
  }
  return { spentCents, inCents, top }
}

/**
 * The money out among these rows, as positive amounts on their days: what Numbers draws beside revenue. The
 * direction is `directionOf`'s; a row with no day belongs to no month and is left out.
 */
export function spendOf(rows: readonly ExpenseRow[]): { day: Day; cents: number }[] {
  return rows.flatMap((row) => (row.day !== null && directionOf(row.costCents) === 'out' ? [{ day: row.day, cents: 0 - row.costCents }] : [])) // 0 - 0 is 0, never -0
}
