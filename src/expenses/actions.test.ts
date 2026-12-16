import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { addExpenseCategory, addPaidBy, deleteExpense, saveExpense } from './actions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

// A stand-in database: every query is recorded as the chain of calls that built it, and each one awaited takes
// the next queued result (an empty list when none is queued).
const fake = vi.hoisted(() => ({
  connected: true,
  results: [] as unknown[],
  calls: [] as { chain: string[]; args: unknown[][] }[],
}))
vi.mock('@/db', () => {
  type Call = { chain: string[]; args: unknown[][] }
  function chain(call: Call): unknown {
    return new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') {
            const result = fake.results.length > 0 ? fake.results.shift() : []
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => Promise.resolve(result).then(resolve, reject)
          }
          return (...args: unknown[]) => {
            call.chain.push(String(prop))
            call.args.push(args)
            return chain(call)
          }
        },
      },
    )
  }
  const db = new Proxy(
    {},
    {
      get(_, prop) {
        return (...args: unknown[]) => {
          const call: Call = { chain: [String(prop)], args: [args] }
          fake.calls.push(call)
          return chain(call)
        }
      },
    },
  )
  return {
    get db() {
      return fake.connected ? db : null
    },
  }
})

const WRITES = ['insert', 'update', 'delete', 'execute']
const writes = () => fake.calls.filter((c) => WRITES.includes(c.chain[0]))
const executed = () => fake.calls.filter((c) => c.chain[0] === 'execute').map((c) => new PgDialect().sqlToQuery(c.args[0][0] as SQL))
/** What the one write handed to `values` or `set`. */
function written(): Record<string, unknown> {
  const [call] = writes()
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}

const admin = { id: 'u1', name: 'Thomas', email: 't@example.com', role: 'admin' as const }
const good = { day: '2026-03-05', name: ' Router bits ', vendor: ' Amazon ', category: 'Workshop', paidBy: 'Squarage', costCents: 1250, direction: 'out' }
/** The two lookup reads saveExpense makes first: the category and the paid-by, each found. */
const found = () => [[{ name: 'Workshop' }], [{ name: 'Squarage' }]]

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
})
afterEach(() => vi.restoreAllMocks())

test("a creator's session is refused by every action, under section expenses, and nothing is read or written", async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([saveExpense(good), deleteExpense({ id: 'e1' }), addExpenseCategory({ name: 'Snacks' }), addPaidBy({ name: 'Mateo' })])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['expenses'])
})

test('a new expense: a new id, the day at noon UTC, trimmed words, money out stored negative', async () => {
  fake.results = found()
  expect(await saveExpense(good)).toEqual({ ok: true, data: undefined })
  const row = written()
  expect(row).toMatchObject({ name: 'Router bits', vendor: 'Amazon', category: 'Workshop', paidBy: 'Squarage', costCents: -1250 })
  expect((row.date as Date).toISOString()).toBe('2026-03-05T12:00:00.000Z')
  expect(row.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(row.createdAt).toBeInstanceOf(Date)
  expect(row.updatedAt).toBeInstanceOf(Date)
})

test('money in is stored positive', async () => {
  fake.results = found()
  expect((await saveExpense({ ...good, direction: 'in' })).ok).toBe(true)
  expect(written().costCents).toBe(1250)
})

/** The stored row an edit reads first. */
const storedRow = (category = 'Workshop', paidBy = 'Squarage') => [{ category, paidBy }]

test('an edit writes the row by its id, with a new updated_at and no new created_at', async () => {
  fake.results = [storedRow(), ...found(), [{ id: 'e1' }]]
  expect(await saveExpense({ ...good, id: 'e1', direction: 'in', costCents: 5000 })).toEqual({ ok: true, data: undefined })
  expect(writes()[0].chain[0]).toBe('update')
  const row = written()
  expect(row).toMatchObject({ costCents: 5000, name: 'Router bits' })
  expect(row).not.toHaveProperty('createdAt')
  expect(row).not.toHaveProperty('id')
  expect(row.updatedAt).toBeInstanceOf(Date)
})

test('editing an expense that is gone says so, and writes nothing', async () => {
  fake.results = [[]]
  expect(await saveExpense({ ...good, id: 'gone' })).toEqual({ ok: false, message: 'That expense is gone.' })
  expect(writes()).toEqual([])
})

test('an expense deleted between the read and the write says so', async () => {
  fake.results = [storedRow(), ...found(), []]
  expect(await saveExpense({ ...good, id: 'gone' })).toEqual({ ok: false, message: 'That expense is gone.' })
})

test.each([
  [{ name: '   ' }, 'name'],
  [{ costCents: 0 }, 'costCents'],
  [{ costCents: -1250 }, 'costCents'],
  [{ costCents: null }, 'costCents'],
  [{ costCents: undefined }, 'costCents'],
  [{ costCents: 12.5 }, 'costCents'],
  [{ day: '2026-02-30' }, 'day'],
  [{ day: null }, 'day'],
  [{ direction: undefined }, 'direction'],
  [{ direction: 'sideways' }, 'direction'],
  [{ category: '' }, 'category'],
])('%j is refused with fields.%s, and nothing is read or written', async (change, field) => {
  const result = await saveExpense({ ...good, ...change })
  expect(result.ok).toBe(false)
  expect(!result.ok && result.fields?.[field]).toBeTruthy()
  expect(fake.calls).toEqual([])
})

test('a category that is not in its lookup is refused, and nothing is written', async () => {
  fake.results = [[], [{ name: 'Squarage' }]]
  expect(await saveExpense({ ...good, category: 'Snacks' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { category: 'Pick a category from the list.' } })
  expect(writes()).toEqual([])
})

test('a paid-by that is not in its lookup is refused, and nothing is written', async () => {
  fake.results = [[{ name: 'Workshop' }], []]
  expect(await saveExpense({ ...good, paidBy: 'Mateo' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { paidBy: 'Pick who paid from the list.' } })
  expect(writes()).toEqual([])
})

test('deleting an expense deletes it by id; one already gone is ok', async () => {
  expect(await deleteExpense({ id: 'e1' })).toEqual({ ok: true, data: undefined })
  expect(writes().map((c) => c.chain[0])).toEqual(['delete'])
})

for (const [label, add, table] of [
  ['category', addExpenseCategory, 'expense_categories'],
  ['paid-by', addPaidBy, 'expense_paid_by'],
] as const) {
  test(`a new ${label} is one insert, grey, only when no name matches without case`, async () => {
    fake.results = [{ rows: [{ id: 'x' }] }]
    expect(await add({ name: '  Shop supplies ' })).toEqual({ ok: true, data: undefined })
    const [statement] = executed()
    expect(statement.sql).toMatch(new RegExp(`insert into ${table}`))
    expect(statement.sql).toMatch(/where not exists \(select 1 from \w+ where lower\(name\) = lower\(\$\d\)\)/)
    expect(statement.params).toEqual(expect.arrayContaining(['Shop supplies', '#6b7280']))
  })

  test(`a ${label} whose name is there already is refused`, async () => {
    fake.results = [{ rows: [] }]
    const result = await add({ name: 'workshop' })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.fields?.name).toMatch(/already/)
  })

  test(`a blank ${label} name is refused and nothing is written`, async () => {
    const result = await add({ name: '  ' })
    expect(!result.ok && result.fields?.name).toBeTruthy()
    expect(fake.calls).toEqual([])
  })
}

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await deleteExpense({ id: 'e1' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

test('an edit keeps a category and paid-by no longer in their lookups when they are the row\'s own', async () => {
  // The old admin can delete lookup rows: an old row's amount can still be fixed without recategorizing it
  fake.results = [storedRow('Travel', 'Former partner'), [], [], [{ id: 'e1' }]]
  expect(await saveExpense({ ...good, id: 'e1', category: 'Travel', paidBy: 'Former partner', costCents: 999 })).toEqual({ ok: true, data: undefined })
  expect(written()).toMatchObject({ category: 'Travel', paidBy: 'Former partner', costCents: -999 })
})

test('an edit to a category that is neither in the lookup nor the row\'s own is refused', async () => {
  fake.results = [storedRow('Travel', 'Squarage'), [], [{ name: 'Squarage' }]]
  expect(await saveExpense({ ...good, id: 'e1', category: 'Snacks' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { category: 'Pick a category from the list.' } })
  expect(writes()).toEqual([])
})

test('a new expense needs lookup values, even one another row still stores', async () => {
  fake.results = [[], []]
  expect(await saveExpense({ ...good, category: 'Travel', paidBy: 'Former partner' })).toEqual({
    ok: false,
    message: 'Check the marked fields.',
    fields: { category: 'Pick a category from the list.', paidBy: 'Pick who paid from the list.' },
  })
  expect(writes()).toEqual([])
})
