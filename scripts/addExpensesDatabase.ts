/**
 * The database side of `scripts/add-expenses.ts`: reading the lookups and stored expenses, and writing a batch
 * of rows in one transaction. Its own module so the e2e spec runs this very code against the copy.
 */
import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { dayOfStoredDate, storedDateOfDay } from '@/expenses/dates'
import type { AddExpensesDeps } from './addExpenses'
import type { CheckedRow, Lookups } from './expenseRows'
import { RunnerError, databaseLabel } from './migrations'

type Sql = NeonQueryFunction<false, false>

/** The category and paid-by names, and every stored expense's day, name and signed cost. */
export async function loadLookups(sql: Sql): Promise<Lookups> {
  const [categories, paidBy, existing] = await Promise.all([
    sql`select name from expense_categories`,
    sql`select name from expense_paid_by`,
    // The zoneless timestamp's own wall clock, read as UTC (the raw driver would read it in this machine's zone)
    sql`select name, cost_cents, to_char(date, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as date from expenses`,
  ])
  return {
    categories: categories.map((r) => String(r.name)),
    paidBy: paidBy.map((r) => String(r.name)),
    existing: existing.map((r) => ({ name: String(r.name), costCents: Number(r.cost_cents), day: dayOfStoredDate(r.date ? new Date(String(r.date)) : null) })),
  }
}

/**
 * Inserts prepared rows (checked by `checkRows`; this does not check them again) in one non-interactive
 * transaction over HTTP: every insert lands, or none does. Written as the app writes them: a new UUID, noon UTC
 * of the day, the signed cost, created and updated now.
 */
export async function insertExpenses(sql: Sql, rows: readonly CheckedRow[]): Promise<void> {
  const now = new Date().toISOString()
  await sql.transaction(
    rows.map((row) => {
      // Noon UTC of the day, written as the zoneless timestamp's own wall clock
      const date = storedDateOfDay(row.date).toISOString().replace('T', ' ').replace('Z', '')
      return sql`insert into expenses (id, paid_by, name, vendor, cost_cents, date, category, created_at, updated_at)
        values (${crypto.randomUUID()}, ${row.paidBy}, ${row.name}, ${row.vendor}, ${row.storedCents}, ${date}::timestamp, ${row.category},
          ${now}::timestamptz at time zone 'UTC', ${now}::timestamptz at time zone 'UTC')`
    }),
  )
}

/** The script's database dependencies for a connection string: its host label, and the two calls above. */
export function databaseDeps(url: string | undefined): Pick<AddExpensesDeps, 'hostLabel' | 'loadLookups' | 'insertAll'> {
  const sql = url ? neon(url) : null
  const database = () => {
    if (!sql) throw new RunnerError('No database.')
    return sql
  }
  return {
    hostLabel: databaseLabel(url),
    loadLookups: () => loadLookups(database()),
    insertAll: (rows) => insertExpenses(database(), rows),
  }
}
