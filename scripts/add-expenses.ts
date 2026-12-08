/**
 * Adds expenses from a JSON file, such as rows Claude read off a bank statement. A dry run unless `--apply`.
 *
 *   npx tsx scripts/add-expenses.ts <file.json> [--include-duplicates]               dry run
 *   npx tsx scripts/add-expenses.ts <file.json> --apply --host <label>                 write
 *
 * The file is an array of `{ date: 'YYYY-MM-DD', name, vendor?, category, paidBy, cost, direction? }`: a string
 * cost is dollars ("12.50", "$1,200"), a number is cents (1250), above zero and at most $9,999,999.99 either way;
 * `direction` is 'out' (the default, stored negative) or 'in' (stored positive). Category and paid-by must be
 * names already in the lookups. It prints the database's host label first, then a table of every row and what
 * is wrong with it. `--apply` must name that label with `--host`; it adds only when no row failed, all rows in
 * one transaction, and skips duplicates (of a stored expense or of another row of the file, on date, name and
 * signed cost) unless `--include-duplicates`. Rows are written as the app writes them (`src/expenses/actions.ts`).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { dayOfStoredDate, storedDateOfDay } from '@/expenses/dates'
import { runAddExpenses } from './addExpenses'
import { RunnerError, databaseLabel, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const url = process.env.DATABASE_URL
  const sql = url ? neon(url) : null
  const database = () => {
    if (!sql) throw new RunnerError('No database.')
    return sql
  }
  return runAddExpenses(process.argv.slice(2), {
    hostLabel: databaseLabel(url),
    readFile: (path) => readFileSync(path, 'utf8'),
    log: (line) => console.log(line),
    async loadLookups() {
      const [categories, paidBy, existing] = await Promise.all([
        database()`select name from expense_categories`,
        database()`select name from expense_paid_by`,
        // The zoneless timestamp's own wall clock, read as UTC (the raw driver would read it in this machine's zone)
        database()`select name, cost_cents, to_char(date, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as date from expenses`,
      ])
      return {
        categories: categories.map((r) => String(r.name)),
        paidBy: paidBy.map((r) => String(r.name)),
        existing: existing.map((r) => ({ name: String(r.name), costCents: Number(r.cost_cents), day: dayOfStoredDate(r.date ? new Date(String(r.date)) : null) })),
      }
    },
    async insertAll(rows) {
      const db = database()
      const now = new Date().toISOString()
      // One non-interactive transaction over HTTP: every insert lands, or none does
      await db.transaction(
        rows.map((row) => {
          // Noon UTC of the day, written as the zoneless timestamp's own wall clock
          const date = storedDateOfDay(row.date).toISOString().replace('T', ' ').replace('Z', '')
          return db`insert into expenses (id, paid_by, name, vendor, cost_cents, date, category, created_at, updated_at)
            values (${crypto.randomUUID()}, ${row.paidBy}, ${row.name}, ${row.vendor}, ${row.storedCents}, ${date}::timestamp, ${row.category},
              ${now}::timestamptz at time zone 'UTC', ${now}::timestamptz at time zone 'UTC')`
        }),
      )
    },
  })
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'add-expenses failed'))
    process.exit(1)
  },
)
