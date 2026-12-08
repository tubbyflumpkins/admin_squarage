/**
 * The pure part of `scripts/add-expenses.ts`: reads the rows of a JSON file, says what is wrong with each, and
 * which match an expense already stored. A row is `{ date: 'YYYY-MM-DD', name, vendor?, category, paidBy,
 * cost, direction? }`: a string cost is dollars ("12.50", "$1,200"), a number is cents (1250); either way it is
 * above zero. `direction` is 'out' (the default, stored negative) or 'in' (stored positive).
 */
import { type Day, isDay } from '@/kit/days'
import { formatMoney, parseMoney } from '@/kit/money'
import { type Direction, MAX_COST_CENTS, signedCents } from '@/expenses/expense'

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
  /** It matches a stored expense, or another row of the file (`sameAs`), on date, name and signed cost. */
  duplicate: boolean
  storedMatch: boolean
  /** The other rows of the file it matches. */
  sameAs: number[]
}

export type Lookups = {
  categories: readonly string[]
  paidBy: readonly string[]
  /** Every stored expense: its day, name and signed cost. */
  existing: readonly { day: Day | null; name: string; costCents: number }[]
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Positive cents no larger than the column takes (the app's own cap), or null. */
function centsOf(cost: unknown): number | null {
  const cents = typeof cost === 'number' ? cost : typeof cost === 'string' ? parseMoney(cost) : null
  return cents !== null && Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_COST_CENTS ? cents : null
}

/** Each row checked against the lookups and the stored expenses. */
export function checkRows(input: readonly unknown[], lookups: Lookups): CheckedRow[] {
  const rows = input.map((raw, index): CheckedRow => {
    const line = index + 1
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { line, date: '', name: '', vendor: '', category: '', paidBy: '', direction: 'out', costCents: null, storedCents: null, problems: ['not a row'], duplicate: false, storedMatch: false, sameAs: [] }
    }
    const row = raw as Record<string, unknown>
    const problems: string[] = []
    const date = text(row.date)
    if (!isDay(date)) problems.push('bad date')
    const name = text(row.name)
    if (name === '') problems.push('no name')
    if (row.vendor !== undefined && typeof row.vendor !== 'string') problems.push('bad vendor')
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
    const storedMatch =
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
      duplicate: storedMatch,
      storedMatch,
      sameAs: [],
    }
  })
  // Two rows of the one file alike on date, name and signed cost: each is marked a duplicate of the other
  for (const row of rows) {
    if (row.storedCents === null || row.date === '') continue
    row.sameAs = rows
      .filter((other) => other !== row && other.storedCents === row.storedCents && other.date === row.date && sameName(other.name, row.name))
      .map((other) => other.line)
    if (row.sameAs.length > 0) row.duplicate = true
  }
  return rows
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
    [
      ...row.problems,
      ...(row.storedMatch ? ['duplicate of a stored expense'] : []),
      ...row.sameAs.map((line) => `same as row ${line}`),
    ].join('; ') || 'ok',
  ])
  const header = ['#', 'date', 'name', 'vendor', 'category', 'paid by', 'way', 'amount', 'check']
  const all = [header, ...cells]
  const widths = header.map((_, i) => Math.max(...all.map((r) => r[i].length)))
  return all.map((r) => r.map((cell, i) => (i === 7 ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join('  ').trimEnd()).join('\n')
}
