import { getLeadTimeDays } from './queries'

// The settings table: the lead_time_days row, if any, or no database at all
const table = vi.hoisted(() => ({ rows: [] as { value: string }[], connected: true }))
vi.mock('@/db', () => {
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => table.rows }) }) }),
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
})

test('the stored lead time, in whole days', async () => {
  table.rows = [{ value: '45' }]
  expect(await getLeadTimeDays()).toBe(45)
  table.rows = [{ value: ' 7 ' }]
  expect(await getLeadTimeDays()).toBe(7)
})

test('30 when the setting is unset', async () => {
  expect(await getLeadTimeDays()).toBe(30)
})

test('30 when the stored value is not a whole number of days above zero', async () => {
  for (const value of ['', 'abc', '12.5', '-5', '0', '1e3', '30 days']) {
    table.rows = [{ value }]
    expect(await getLeadTimeDays()).toBe(30)
  }
})

test('30 with no database', async () => {
  table.connected = false
  expect(await getLeadTimeDays()).toBe(30)
})
