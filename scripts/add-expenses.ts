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
 * The run is `scripts/addExpenses.ts`; its database calls are `scripts/addExpensesDatabase.ts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { runAddExpenses } from './addExpenses'
import { databaseDeps } from './addExpensesDatabase'
import { safeErrorLine } from './migrations'

async function main(): Promise<number> {
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  return runAddExpenses(process.argv.slice(2), {
    ...databaseDeps(process.env.DATABASE_URL),
    readFile: (path) => readFileSync(path, 'utf8'),
    log: (line) => console.log(line),
  })
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'add-expenses failed'))
    process.exit(1)
  },
)
