/**
 * The pure part of `scripts/add-expenses.ts`: reads the rows of a JSON file, says what is wrong with each, and
 * which match an expense already stored. A row is `{ date: 'YYYY-MM-DD', name, vendor?, category, paidBy,
 * cost, direction? }`: a string cost is dollars ("12.50", "$1,200"), a number is cents (1250); either way it is
 * above zero. `direction` is 'out' (the default, stored negative) or 'in' (stored positive).
 */
import { type Day, isDay } from '@/kit/days'
import { formatMoney, parseMoney } from '@/kit/money'
import { type Direction, signedCents } from '@/expenses/expense'

export type CheckedRow = {
  line: number
  date: string
  name: string
  vendor: string
  category: string
  paidBy: string
  direction: Direction
  /** The amount, positive; null when it cannot be read. */
  costCents: number | null
  /** What would be stored: negative for money out. */
  storedCents: number | null
  problems: string[]
  duplicate: boolean
}

export type Lookups = {
  categories: readonly string[]
  paidBy: readonly string[]
  /** Every stored expense: its day, name and signed cost. */
  existing: readonly { day: Day | null; name: string; costCents: number }[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

function centsOf(cost: unknown): number | null {
  if (typeof cost === 'number') return Number.isSafeInteger(cost) && cost > 0 ? cost : null
  if (typeof cost === 'string') {
    const cents = parseMoney(cost)
    return cents !== null && cents > 0 ? cents : null
  }
  return null
}

/** Each row checked against the lookups and the stored expenses. */
export function checkRows(input: readonly unknown[], lookups: Lookups): CheckedRow[] {
  return input.map((raw, index) => {
    const line = index + 1
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { line, date: '', name: '', vendor: '', category: '', paidBy: '', direction: 'out', costCents: null, storedCents: null, problems: ['not a row'], duplicate: false }
    }
    const row = raw as Record<string, unknown>
    const problems: string[] = []
    const date = text(row.date)
    if (!isDay(date)) problems.push('bad date')
    const name = text(row.name)
    if (name === '') problems.push('no name')
    const category = lookups.categories.find((c) => sameName(c, text(row.category)))
    if (category === undefined) problems.push(`unknown category "${text(row.category)}"`)
    const paidBy = lookups.paidBy.find((p) => sameName(p, text(row.paidBy)))
    if (paidBy === undefined) problems.push(`unknown paid by "${text(row.paidBy)}"`)
    const direction = row.direction === undefined ? 'out' : row.direction
    if (direction !== 'out' && direction !== 'in') problems.push('bad direction')
    const costCents = centsOf(row.cost)
    if (costCents === null) problems.push('unreadable cost')
    const way: Direction = direction === 'in' ? 'in' : 'out'
    const storedCents = costCents === null ? null : signedCents(costCents, way)
    const duplicate =
      storedCents !== null && lookups.existing.some((e) => e.day === date && e.costCents === storedCents && sameName(e.name, name))
    return {
      line,
      date,
      name,
      vendor: text(row.vendor),
      category: category ?? text(row.category),
      paidBy: paidBy ?? text(row.paidBy),
      direction: way,
      costCents,
      storedCents,
      problems,
      duplicate,
    }
  })
}

/** The rows to add: null when any row failed (nothing is added then); matches are skipped unless `includeDuplicates`. */
export function rowsToAdd(rows: readonly CheckedRow[], includeDuplicates: boolean): CheckedRow[] | null {
  if (rows.some((row) => row.problems.length > 0)) return null
  return rows.filter((row) => includeDuplicates || !row.duplicate)
}

/** One line per row: line, date, name, vendor, category, paid by, direction, amount, then what is wrong or "duplicate". */
export function formatTable(rows: readonly CheckedRow[]): string {
  const cells = rows.map((row) => [
    String(row.line),
    row.date || '?',
    row.name || '?',
    row.vendor,
    row.category || '?',
    row.paidBy || '?',
    row.direction,
    row.costCents === null ? '?' : formatMoney(row.costCents, { cents: 'always' }),
    [...row.problems, ...(row.duplicate ? ['duplicate of a stored expense'] : [])].join('; ') || 'ok',
  ])
  const header = ['#', 'date', 'name', 'vendor', 'category', 'paid by', 'way', 'amount', 'check']
  const all = [header, ...cells]
  const widths = header.map((_, i) => Math.max(...all.map((r) => r[i].length)))
  return all.map((r) => r.map((cell, i) => (i === 7 ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join('  ').trimEnd()).join('\n')
}
