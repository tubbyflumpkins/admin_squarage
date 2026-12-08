import { RunnerError } from './migrations'
import { runAddExpenses, type AddExpensesDeps } from './addExpenses'

const good = { date: '2026-12-01', name: 'Router bits', vendor: 'Amazon', category: 'Workshop', paidBy: 'Squarage', cost: '42.18' }

function deps(rows: unknown, over: Partial<AddExpensesDeps> = {}) {
  const lines: string[] = []
  const d: AddExpensesDeps = {
    hostLabel: 'ep-copy-123',
    readFile: () => JSON.stringify(rows),
    loadLookups: vi.fn(async () => ({ categories: ['Workshop'], paidBy: ['Squarage'], existing: [] })),
    insertAll: vi.fn(async () => {}),
    log: (line) => lines.push(line),
    ...over,
  }
  return { d, lines, out: () => lines.join('\n') }
}

test('a dry run prints the host label first and writes nothing', async () => {
  const { d, lines } = deps([good])
  expect(await runAddExpenses(['rows.json'], d)).toBe(0)
  expect(lines[0]).toBe('Database: ep-copy-123')
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('--apply without --host is refused before anything is read or written', async () => {
  const { d } = deps([good])
  await expect(runAddExpenses(['rows.json', '--apply'], d)).rejects.toThrow(RunnerError)
  expect(d.loadLookups).not.toHaveBeenCalled()
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('--apply naming another database is refused before anything is read or written', async () => {
  const { d } = deps([good])
  await expect(runAddExpenses(['rows.json', '--apply', '--host', 'ep-production-9'], d)).rejects.toThrow(/ep-production-9.*ep-copy-123|ep-copy-123.*ep-production-9/)
  expect(d.loadLookups).not.toHaveBeenCalled()
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('--apply naming this database adds every row in one batch', async () => {
  const { d, out } = deps([good, { ...good, name: 'Clamps' }])
  expect(await runAddExpenses(['rows.json', '--apply', '--host', 'ep-copy-123'], d)).toBe(0)
  expect(d.insertAll).toHaveBeenCalledTimes(1)
  expect(vi.mocked(d.insertAll).mock.calls[0][0].map((r) => r.name)).toEqual(['Router bits', 'Clamps'])
  expect(out()).toMatch(/Added 2\./)
})

test('a failing batch prints its safe error line and how to see what landed, never the error message', async () => {
  const failure = Object.assign(new Error('connect to ep-secret-host.example refused for role owner'), { code: 'ECONNRESET' })
  const { d, out } = deps([good, { ...good, name: 'Clamps' }], { insertAll: vi.fn(async () => Promise.reject(failure)) })
  expect(await runAddExpenses(['rows.json', '--apply', '--host', 'ep-copy-123'], d)).toBe(1)
  expect(out()).toMatch(/The batch failed \(ECONNRESET\)/)
  expect(out()).toMatch(/most likely nothing was added/)
  expect(out()).toMatch(/Next: run the same command without --apply/)
  expect(out()).not.toMatch(/ep-secret-host|role owner/)
  expect(out()).not.toMatch(/Added/)
})

test('--apply adds nothing while any row fails', async () => {
  const { d, out } = deps([good, { ...good, category: 'Snacks' }])
  expect(await runAddExpenses(['rows.json', '--apply', '--host', 'ep-copy-123'], d)).toBe(1)
  expect(d.insertAll).not.toHaveBeenCalled()
  expect(out()).toMatch(/Nothing added: fix the failed rows first/)
})

test('a file that is not an array is refused', async () => {
  const { d } = deps({ rows: [] })
  await expect(runAddExpenses(['rows.json'], d)).rejects.toThrow(/array/)
})

test('--apply with only duplicates adds nothing and calls no batch', async () => {
  const { d, out } = deps([good], {
    loadLookups: vi.fn(async () => ({ categories: ['Workshop'], paidBy: ['Squarage'], existing: [{ day: '2026-12-01', name: 'Router bits', costCents: -4218 }] })),
  })
  expect(await runAddExpenses(['rows.json', '--apply', '--host', 'ep-copy-123'], d)).toBe(0)
  expect(d.insertAll).not.toHaveBeenCalled()
  expect(out()).toMatch(/Nothing to add, skipping 1 duplicate\./)
})
