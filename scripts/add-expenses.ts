/**
 * Adds expenses from a JSON file, such as rows Claude read off a bank statement. A dry run unless `--apply`.
 *
 *   npx tsx scripts/add-expenses.ts <file.json> [--apply] [--include-duplicates]
 *
 * The file is an array of `{ date: 'YYYY-MM-DD', name, vendor?, category, paidBy, cost, direction? }`: a string
 * cost is dollars ("12.50", "$1,200"), a number is cents (1250), above zero either way; `direction` is 'out'
 * (the default, stored negative) or 'in' (stored positive). Category and paid-by must be names already in their
 * lookups. It prints the database's host label first, then a table of every row and what is wrong with it.
 * With `--apply` it adds only when no row failed, and skips rows that match a stored expense on date, name and
 * signed cost unless `--include-duplicates`. Rows are written as the app writes them (`src/expenses/actions.ts`).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { dayOfStoredDate, storedDateOfDay } from '@/expenses/dates'
import { checkRows, formatTable, rowsToAdd } from './expenseRows'
import { RunnerError, databaseLabel, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  console.log(`Database: ${databaseLabel(process.env.DATABASE_URL)}`)
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const includeDuplicates = args.includes('--include-duplicates')
  const file = args.find((a) => !a.startsWith('--'))
  if (!file) throw new RunnerError('Usage: npx tsx scripts/add-expenses.ts <file.json> [--apply] [--include-duplicates]')
  let input: unknown
  try {
    input = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new RunnerError(`Could not read ${file} as JSON.`)
  }
  if (!Array.isArray(input)) throw new RunnerError('The file must hold an array of rows.')
  if (!process.env.DATABASE_URL) throw new RunnerError('No database.')

  const sql = neon(process.env.DATABASE_URL)
  const [categories, paidBy, existing] = await Promise.all([
    sql`select name from expense_categories`,
    sql`select name from expense_paid_by`,
    sql`select name, cost_cents, to_char(date, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as date from expenses`,
  ])
  const rows = checkRows(input, {
    categories: categories.map((r) => String(r.name)),
    paidBy: paidBy.map((r) => String(r.name)),
    existing: existing.map((r) => ({ name: String(r.name), costCents: Number(r.cost_cents), day: dayOfStoredDate(r.date ? new Date(String(r.date)) : null) })),
  })
  console.log(formatTable(rows))

  const failed = rows.filter((r) => r.problems.length > 0).length
  const duplicates = rows.filter((r) => r.duplicate).length
  const toAdd = rowsToAdd(rows, includeDuplicates)
  console.log(`\n${rows.length} rows: ${failed} failed, ${duplicates} match a stored expense.`)
  if (toAdd === null) {
    console.log('Nothing added: fix the failed rows first.')
    return failed > 0 ? 1 : 0
  }
  if (!apply) {
    console.log(`Dry run: would add ${toAdd.length}${duplicates > 0 && !includeDuplicates ? `, skipping ${duplicates} duplicates` : ''}. Add --apply to write.`)
    return 0
  }
  for (const row of toAdd) {
    const now = new Date().toISOString()
    // Noon UTC of the day, written as the zoneless timestamp's own wall clock
    const date = storedDateOfDay(row.date).toISOString().replace('T', ' ').replace('Z', '')
    await sql`insert into expenses (id, paid_by, name, vendor, cost_cents, date, category, created_at, updated_at)
      values (${crypto.randomUUID()}, ${row.paidBy}, ${row.name}, ${row.vendor}, ${row.storedCents}, ${date}::timestamp, ${row.category}, ${now}::timestamptz at time zone 'UTC', ${now}::timestamptz at time zone 'UTC')`
  }
  console.log(`Added ${toAdd.length}.`)
  return 0
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'add-expenses failed'))
    process.exit(1)
  },
)
