import { checkRows, formatTable, rowsToAdd } from './expenseRows'

const lookups = {
  categories: ['Materials', 'Workshop', 'Revenue'],
  paidBy: ['Squarage', 'Dylan'],
  existing: [{ day: '2026-03-05', name: 'Plywood', costCents: -5500 }],
}
const good = { date: '2026-03-06', name: 'Router bits', vendor: 'Amazon', category: 'Workshop', paidBy: 'Squarage', cost: '12.5' }

test("'12.5' is 1250 cents and 1250 is 1250 cents, stored as money out by default", () => {
  const [a] = checkRows([good], lookups)
  const [b] = checkRows([{ ...good, cost: 1250 }], lookups)
  for (const row of [a, b]) expect(row).toMatchObject({ problems: [], costCents: 1250, direction: 'out', storedCents: -1250, duplicate: false })
})

test('money in is stored positive', () => {
  expect(checkRows([{ ...good, direction: 'in', category: 'Revenue' }], lookups)[0]).toMatchObject({ problems: [], storedCents: 1250, direction: 'in' })
})

test.each([
  [{ date: '2026-02-30' }, 'bad date'],
  [{ date: undefined }, 'bad date'],
  [{ category: 'Snacks' }, 'unknown category "Snacks"'],
  [{ paidBy: 'Mateo' }, 'unknown paid by "Mateo"'],
  [{ cost: 'twelve' }, 'unreadable cost'],
  [{ cost: '12.345' }, 'unreadable cost'],
  [{ cost: '-12' }, 'unreadable cost'],
  [{ cost: -1250 }, 'unreadable cost'],
  [{ cost: 12.5 }, 'unreadable cost'],
  [{ cost: '0' }, 'unreadable cost'],
  [{ cost: undefined }, 'unreadable cost'],
  [{ name: '  ' }, 'no name'],
  [{ direction: 'sideways' }, 'bad direction'],
  [{ cost: 3000000000 }, 'unreadable cost'],
  [{ cost: '30,000,000.00' }, 'unreadable cost'],
  [{ cost: 1_000_000_000 }, 'unreadable cost'],
  [{ vendor: 42 }, 'bad vendor'],
  [{ vendor: null }, 'bad vendor'],
])('%j is flagged: %s', (change, reason) => {
  const [row] = checkRows([{ ...good, ...change }], lookups)
  expect(row.problems).toContain(reason)
})

test('a row that is not an object is flagged', () => {
  expect(checkRows(['nope'], lookups)[0].problems).toEqual(['not a row'])
})

test('lookup names match without case and are stored as the lookup spells them', () => {
  expect(checkRows([{ ...good, category: 'workshop', paidBy: 'dylan' }], lookups)[0]).toMatchObject({ problems: [], category: 'Workshop', paidBy: 'Dylan' })
})

test('a row matching an existing expense on date, name and the signed cost is a duplicate; another sign is not', () => {
  const same = { ...good, date: '2026-03-05', name: 'plywood ', category: 'Materials', cost: '55' }
  expect(checkRows([same], lookups)[0].duplicate).toBe(true)
  expect(checkRows([{ ...same, direction: 'in' }], lookups)[0].duplicate).toBe(false)
  expect(checkRows([{ ...same, cost: '55.01' }], lookups)[0].duplicate).toBe(false)
})

test('nothing is added while any row fails; duplicates are skipped unless asked for', () => {
  const dup = { ...good, date: '2026-03-05', name: 'Plywood', category: 'Materials', cost: 5500 }
  const checked = checkRows([good, dup], lookups)
  expect(rowsToAdd(checked, false)?.map((r) => r.name)).toEqual(['Router bits'])
  expect(rowsToAdd(checked, true)?.map((r) => r.name)).toEqual(['Router bits', 'Plywood'])
  expect(rowsToAdd(checkRows([good, { ...good, category: 'Snacks' }], lookups), true)).toBeNull()
})

test('the table shows each row with its direction and what is wrong', () => {
  const table = formatTable(checkRows([good, { ...good, category: 'Snacks' }], lookups))
  expect(table).toMatch(/2026-03-06.*Router bits.*Workshop.*Squarage.*out.*\$12\.50/)
  expect(table).toMatch(/unknown category "Snacks"/)
})

test('the largest cost the column takes passes; one cent more is flagged', () => {
  expect(checkRows([{ ...good, cost: 999_999_999 }], lookups)[0].problems).toEqual([])
  expect(checkRows([{ ...good, cost: '9,999,999.99' }], lookups)[0].problems).toEqual([])
  expect(checkRows([{ ...good, cost: '10,000,000.00' }], lookups)[0].problems).toContain('unreadable cost')
})

test('a missing vendor is blank', () => {
  const noVendor: Partial<typeof good> = { ...good }
  delete noVendor.vendor
  expect(checkRows([noVendor], lookups)[0]).toMatchObject({ problems: [], vendor: '' })
})

test('two rows of one file with the same date, name and signed cost are duplicates of each other', () => {
  const rows = checkRows([good, { ...good, name: 'router BITS', cost: 1250 }, { ...good, direction: 'in' }], lookups)
  expect(rows.map((r) => r.duplicate)).toEqual([true, true, false])
  expect(formatTable(rows)).toMatch(/same as row 2/)
  expect(formatTable(rows)).toMatch(/same as row 1/)
  expect(rowsToAdd(rows, false)?.map((r) => r.line)).toEqual([3])
})
