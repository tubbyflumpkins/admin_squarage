import { getLeadTimeDays } from './queries'

// The settings table: the lead_time_days row, if any, or no database at all
const table = vi.hoisted(() => ({ rows: [] as { value: string }[], connected: true, broken: false }))
vi.mock('@/db', () => {
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (table.broken) throw new Error('the query failed')
            return table.rows
          },
        }),
      }),
    }),
  }
  return {
    get db() {
      return table.connected ? db : null
    },
  }
})

afterEach(() => {
  table.rows = []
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
