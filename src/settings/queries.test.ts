import { getTableName, type Table } from 'drizzle-orm'
import { BUILD_OWNER_KEY, getBuildOwnerId, getLeadTimeDays, getShippingSettings, getStripeSettings, listUsers } from './queries'

// The settings table: the rows a read finds (lead_time_days, or the Stripe switches), or no database at all. The users table: its rows, and
// what listUsers asked for (the columns it selected, the table it read). `owners` is what the build owner's read
// (the setting joined to the user it names) finds
const table = vi.hoisted(() => ({
  rows: [] as { key?: string; value: string }[],
  users: [] as Record<string, unknown>[],
  owners: [] as { id: string }[],
  selected: [] as { columns: Record<string, { name: string }>; from?: string; joined?: string }[],
  connected: true,
  broken: false,
}))
vi.mock('@/db', () => {
  const db = {
    select: (columns: Record<string, { name: string }>) => {
      const query: { columns: Record<string, { name: string }>; from?: string; joined?: string } = { columns }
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
            innerJoin: (joined: Table) => {
              query.joined = getTableName(joined)
              return { where: () => ({ limit: async () => table.owners }) }
            },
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
  table.owners = []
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

test('the build owner is the user the build_owner_id setting names', async () => {
  table.owners = [{ id: 'u1' }]
  expect(await getBuildOwnerId()).toBe('u1')
  expect(BUILD_OWNER_KEY).toBe('build_owner_id')
})

test('nobody when the setting is unset or no user has that id: it is read joined to users, so only a real user comes back', async () => {
  expect(await getBuildOwnerId()).toBeNull()
  const [query] = table.selected
  expect(query.from).toBe('settings')
  expect(query.joined).toBe('users')
  expect(Object.values(query.columns).map((column) => column.name)).toEqual(['id'])
})

test('the build owner with no database throws, as the lead time does', async () => {
  table.connected = false
  await expect(getBuildOwnerId()).rejects.toThrow()
})

// The Stripe Tax switch (the bank switch is gone: payment methods are Stripe's)

test('the Stripe switch unset: tax off', async () => {
  expect(await getStripeSettings()).toEqual({ tax: false })
})

test('the Stripe switches as stored, flipped from their defaults', async () => {
  // The old pay_by_bank row is left in the table and no longer read
  table.rows = [{ key: 'stripe_tax', value: 'true' }, { key: 'pay_by_bank', value: 'false' }]
  expect(await getStripeSettings()).toEqual({ tax: true })
  const [query] = table.selected
  expect(query.from).toBe('settings')
  expect(Object.keys(query.columns).sort()).toEqual(['key', 'value'])
})

test('a Stripe switch holding junk reads as its default', async () => {
  table.rows = [{ key: 'stripe_tax', value: 'yes' }]
  expect(await getStripeSettings()).toEqual({ tax: false })
})

test('the Stripe switches with no database, or a failed read, throw', async () => {
  table.broken = true
  await expect(getStripeSettings()).rejects.toThrow('the query failed')
  table.broken = false
  table.connected = false
  await expect(getStripeSettings()).rejects.toThrow()
})

// The shipping settings: three rows, each JSON, read in one query

const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }

test('nothing stored: ship-from and local delivery are not set, handling is 0', async () => {
  expect(await getShippingSettings()).toEqual({ shipFrom: null, localDelivery: null, handling: { cents: 0 } })
})

test('the three rows as stored', async () => {
  table.rows = [
    { key: 'ship_from', value: JSON.stringify(SHIP_FROM) },
    { key: 'local_delivery', value: JSON.stringify({ enabled: true, radiusMiles: 15, feeCents: 2500 }) },
    { key: 'shipping_handling', value: '{"cents":300}' },
  ]
  expect(await getShippingSettings()).toEqual({ shipFrom: SHIP_FROM, localDelivery: { enabled: true, radiusMiles: 15, feeCents: 2500 }, handling: { cents: 300 } })
  expect(table.selected[0].from).toBe('settings')
})

test('a row that is not valid JSON, or not a valid value, reads as not set', async () => {
  table.rows = [
    { key: 'ship_from', value: '{"name":"x"}' },
    { key: 'local_delivery', value: 'not json' },
    { key: 'shipping_handling', value: '{"cents":-5}' },
  ]
  expect(await getShippingSettings()).toEqual({ shipFrom: null, localDelivery: null, handling: { cents: 0 } })
})

test('the shipping settings with no database, or a failed read, throw', async () => {
  table.broken = true
  await expect(getShippingSettings()).rejects.toThrow('the query failed')
  table.broken = false
  table.connected = false
  await expect(getShippingSettings()).rejects.toThrow()
})
