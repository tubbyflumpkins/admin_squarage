/**
 * The body of `scripts/add-expenses.ts`, with its database and file handed in so a test can stand them in.
 * Prints the host label first; a dry run unless `--apply`, which must name the database (`--host <label>`, the
 * label the dry run prints) and adds every row in one all-or-nothing batch.
 */
import { checkRows, formatTable, rowsToAdd, type CheckedRow, type Lookups } from './expenseRows'
import { RunnerError, requireHostForApply, safeErrorLine } from './migrations'

export type AddExpensesDeps = {
  /** The first label of the connection's host. */
  hostLabel: string
  readFile: (path: string) => string
  loadLookups: () => Promise<Lookups>
  /** Every row in one transaction: all are added, or none. */
  insertAll: (rows: CheckedRow[]) => Promise<void>
  log: (line: string) => void
}

const USAGE = 'Usage: npx tsx scripts/add-expenses.ts <file.json> [--include-duplicates] [--apply --host <label>]'

export async function runAddExpenses(args: readonly string[], deps: AddExpensesDeps): Promise<number> {
  deps.log(`Database: ${deps.hostLabel}`)
  const apply = args.includes('--apply')
  const includeDuplicates = args.includes('--include-duplicates')
  const hostAt = args.indexOf('--host')
  const host = hostAt >= 0 ? args[hostAt + 1] : undefined
  const file = args.find((a, i) => !a.startsWith('--') && !(hostAt >= 0 && i === hostAt + 1))
  if (!file) throw new RunnerError(USAGE)
  // Before anything is read: a write must name the database it means
  requireHostForApply(args, deps.hostLabel)

  let input: unknown
  try {
    input = JSON.parse(deps.readFile(file))
  } catch {
    throw new RunnerError(`Could not read ${file} as JSON.`)
  }
  if (!Array.isArray(input)) throw new RunnerError('The file must hold an array of rows.')

  const rows = checkRows(input, await deps.loadLookups())
  deps.log(formatTable(rows))
  const failed = rows.filter((r) => r.problems.length > 0).length
  const duplicates = rows.filter((r) => r.duplicate).length
  const plural = duplicates === 1 ? 'duplicate' : 'duplicates'
  const toAdd = rowsToAdd(rows, includeDuplicates)
  deps.log(`\n${rows.length} rows: ${failed} failed, ${duplicates} ${plural}.`)
  if (toAdd === null) {
    deps.log('Nothing added: fix the failed rows first.')
    return 1
  }
  const skipping = duplicates > 0 && !includeDuplicates ? `, skipping ${duplicates} ${plural}` : ''
  if (!apply) {
    deps.log(`Dry run: would add ${toAdd.length}${skipping}. Add --apply --host ${deps.hostLabel} to write.`)
    return 0
  }
  if (toAdd.length === 0) {
    deps.log(`Nothing to add${skipping}.`)
    return 0
  }
  try {
    await deps.insertAll(toAdd)
  } catch (error) {
    deps.log(safeErrorLine(error, 'The batch failed'))
    deps.log('The batch is one transaction, so most likely nothing was added. But if the database committed and its answer was lost, all of it was.')
    deps.log('Next: run the same command without --apply. "duplicate of a stored expense" shows what landed. Then --apply again adds only what is missing.')
    return 1
  }
  deps.log(`Added ${toAdd.length}${skipping}.`)
  return 0
}
