import { getTableName, type Table } from 'drizzle-orm'
import { getLeadTimeDays, listUsers } from './queries'

// The settings table: the lead_time_days row, if any, or no database at all. The users table: its rows, and
// what listUsers asked for (the columns it selected, the table it read)
const table = vi.hoisted(() => ({
  rows: [] as { value: string }[],
  users: [] as Record<string, unknown>[],
  selected: [] as { columns: Record<string, { name: string }>; from?: string }[],
  connected: true,
  broken: false,
}))
vi.mock('@/db', () => {
  const db = {
    select: (columns: Record<string, { name: string }>) => {
      const query: { columns: Record<string, { name: string }>; from?: string } = { columns }
      table.selected.push(query)
      return {
        from: (from: Table) => {
          query.from = getTableName(from)
          return {
            where: () => ({
              limit: async () => {
                if (table.broken) throw new Error('the query failed')
                return table.rows
              },
            }),
            orderBy: async () => {
              if (table.broken) throw new Error('the query failed')
              return table.users
            },
          }
        },
      }
    },
  }
  return {
    get db() {
      return table.connected ? db : null
    },
  }
})

afterEach(() => {
  table.rows = []
  table.users = []
  table.selected = []
  table.connected = true
  table.broken = false
})

test('the stored lead time, a whole number of days from 1 to 365', async () => {
  for (const [value, days] of [['45', 45], [' 7 ', 7], ['1', 1], ['365', 365]] as const) {
    table.rows = [{ value }]
    expect(await getLeadTimeDays()).toBe(days)
  }
})

test('30 when the setting is unset', async () => {
  expect(await getLeadTimeDays()).toBe(30)
})

test('30 when the stored value is not a whole number from 1 to 365', async () => {
  for (const value of ['', 'abc', '12.5', '-5', '0', '366', '99999999999999999999', '1e3', '30 days']) {
    table.rows = [{ value }]
    expect(await getLeadTimeDays()).toBe(30)
  }
})

test('with no database it throws: a page that cannot read settings fails visibly', async () => {
  table.connected = false
  await expect(getLeadTimeDays()).rejects.toThrow()
})

test('a query that fails is thrown on, not turned into the default', async () => {
  table.broken = true
  await expect(getLeadTimeDays()).rejects.toThrow('the query failed')
})

test('listUsers selects named columns only: never the password hash', async () => {
  table.users = [{ id: 'u1', name: 'Mateo', email: 'm@example.com', role: 'creator', createdAt: new Date('2025-02-03T04:05:06Z') }]
  await listUsers()
  const [query] = table.selected
  expect(query.from).toBe('users')
  expect(Object.keys(query.columns).sort()).toEqual(['createdAt', 'email', 'id', 'name', 'role'])
  expect(Object.values(query.columns).map((column) => column.name)).not.toContain('password')
})

test('listUsers reads every stored role through roleOf, and the created time as a string', async () => {
  const at = new Date('2025-02-03T04:05:06Z')
  table.users = [
    { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin', createdAt: at },
    { id: 'u2', name: 'Old', email: 'o@example.com', role: 'user', createdAt: at },
    { id: 'u3', name: 'Caps', email: 'c@example.com', role: 'ADMIN', createdAt: at },
  ]
  expect(await listUsers()).toEqual([
    { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin', createdAt: '2025-02-03T04:05:06.000Z' },
    { id: 'u2', name: 'Old', email: 'o@example.com', role: 'creator', createdAt: '2025-02-03T04:05:06.000Z' },
    { id: 'u3', name: 'Caps', email: 'c@example.com', role: 'creator', createdAt: '2025-02-03T04:05:06.000Z' },
  ])
})

test('listUsers with no database throws, as the lead time does', async () => {
  table.connected = false
  await expect(listUsers()).rejects.toThrow()
})
