import { expect, test } from '@playwright/test'
import { runAddExpenses } from '../../scripts/addExpenses'
import { databaseDeps, insertExpenses } from '../../scripts/addExpensesDatabase'
import { checkRows } from '../../scripts/expenseRows'
import { deleteExpensesNamed, e2eDatabase as database, e2eDatabaseAddress } from './database'

// No browser: the import script's own --apply path, run for real against the tests' database (e2eDatabase checks the
// host as the rest of the run does). Every row it makes is named "E2E add-expenses: …" and deleted after each
// test, pass or fail. It uses a category and a paid-by already stored, and adds no lookup row.
const PREFIX = 'E2E add-expenses: '
const cleanUp = () => deleteExpensesNamed(PREFIX)

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** The script's run with its real database calls, the file stood in by `rows` and its lines kept. */
async function apply(rows: unknown[]) {
  const lines: string[] = []
  const deps = { ...databaseDeps(e2eDatabaseAddress()), readFile: () => JSON.stringify(rows), log: (line: string) => lines.push(line) }
  // The host label exactly as the script takes it, so --host names this database
  const code = await runAddExpenses(['rows.json', '--apply', '--host', deps.hostLabel], deps)
  return { code, out: lines.join('\n') }
}

const ours = () => database()`select name, cost_cents, to_char(date, 'YYYY-MM-DD HH24:MI') as date from expenses where left(name, length(${PREFIX})) = ${PREFIX} order by name`

async function aLookup(): Promise<{ category: string; paidBy: string }> {
  const [row] = await database()`select (select name from expense_categories order by name limit 1) as category, (select name from expense_paid_by order by name limit 1) as "paidBy"`
  return { category: String(row.category), paidBy: String(row.paidBy) }
}

test('--apply adds a batch with signed cents at noon UTC, and again adds nothing (duplicates)', async () => {
  const lookups = await database()`select (select count(*)::int from expense_categories) as c, (select count(*)::int from expense_paid_by) as p`
  const { category, paidBy } = await aLookup()
  const rows = [
    { date: '2026-12-03', name: `${PREFIX}one`, vendor: 'Store', category, paidBy, cost: '12.50' },
    { date: '2026-12-04', name: `${PREFIX}two`, category, paidBy, cost: 4000, direction: 'in' },
  ]

  const first = await apply(rows)
  expect(first.code, first.out).toBe(0)
  expect(first.out).toMatch(/Added 2\./)
  expect(await ours()).toEqual([
    { name: `${PREFIX}one`, cost_cents: -1250, date: '2026-12-03 12:00' },
    { name: `${PREFIX}two`, cost_cents: 4000, date: '2026-12-04 12:00' },
  ])

  const again = await apply(rows)
  expect(again.code, again.out).toBe(0)
  expect(again.out).toMatch(/2 rows: 0 failed, 2 duplicates\./)
  expect(again.out).toMatch(/Nothing to add, skipping 2 duplicates\./)
  expect(await ours()).toHaveLength(2)

  // No lookup row was added
  expect(await database()`select (select count(*)::int from expense_categories) as c, (select count(*)::int from expense_paid_by) as p`).toEqual(lookups)
})

test('a batch whose second row the database refuses adds neither row', async () => {
  const { category, paidBy } = await aLookup()
  const [good, bad] = checkRows(
    [
      { date: '2026-12-05', name: `${PREFIX}three`, category, paidBy, cost: 100 },
      { date: '2026-12-06', name: `${PREFIX}four`, category, paidBy, cost: 200 },
    ],
    { categories: [category], paidBy: [paidBy], existing: [] },
  )
  // Past the script's own checks: a cost the integer column cannot hold, so only the database refuses it
  const tooLarge = { ...bad, storedCents: 3_000_000_000 }
  // The database's own refusal (22003, out of range for integer), so the first insert did run and was rolled back
  await expect(insertExpenses(database(), [good, tooLarge])).rejects.toMatchObject({ code: '22003' })
  expect(await ours()).toEqual([])
})
