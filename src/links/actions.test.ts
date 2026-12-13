import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { addLink, moveLink, removeLink, updateLink } from './actions'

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

const creator = { id: 'u2', name: 'Mateo', email: 'm@example.com', role: 'creator' as const }
const ADDRESS_MESSAGE = 'Use a web address that starts with http or https.'
// Three links in their order, as moveLink reads them
const three = () => [
  { id: 'a', orderIndex: 0 },
  { id: 'b', orderIndex: 1 },
  { id: 'c', orderIndex: 2 },
]

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and writes nothing, from every action, all under section home', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    addLink({ name: 'Shopify', url: 'https://example.com' }),
    updateLink({ id: 'a', name: 'Shopify', url: 'https://example.com' }),
    removeLink({ id: 'a' }),
    moveLink({ id: 'a', direction: 'up' }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['home'])
})

test.each(['javascript:alert(1)', 'data:text/html,x', '/relative', ''])('%j is refused as an address, with its message', async (url) => {
  expect(await addLink({ name: 'Shopify', url })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { url: ADDRESS_MESSAGE } })
  expect(await updateLink({ id: 'a', name: 'Shopify', url })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { url: ADDRESS_MESSAGE } })
  expect(fake.calls).toEqual([])
})

test('a blank name returns fields.name', async () => {
  const result = await addLink({ name: '  ', url: 'https://example.com' })
  expect(!result.ok && result.fields?.name).toBeTruthy()
  expect(fake.calls).toEqual([])
})

test("a creator may add a link: a new id, the address made safe, its site's icon, placed last", async () => {
  const result = await addLink({ name: ' Drive ', url: 'drive.google.com/x?usp=sharing' })
  expect(result).toEqual({ ok: true, data: undefined })
  const row = written()
  expect(row).toMatchObject({
    name: 'Drive',
    url: 'https://drive.google.com/x?usp=sharing',
    faviconUrl: 'https://www.google.com/s2/favicons?domain=drive.google.com&sz=64',
  })
  expect(row.id).toMatch(/^[0-9a-f-]{36}$/)
  // One more than the highest order, worked out in the same statement
  expect(new PgDialect().sqlToQuery(row.orderIndex as SQL).sql).toMatch(/coalesce\(max\(order_index\), -1\) \+ 1/)
})

test('moveLink at either end does nothing and writes nothing', async () => {
  fake.results = [three()]
  expect(await moveLink({ id: 'a', direction: 'up' })).toEqual({ ok: true, data: undefined })
  fake.results = [three()]
  expect(await moveLink({ id: 'c', direction: 'down' })).toEqual({ ok: true, data: undefined })
  expect(writes()).toEqual([])
})

test('a creator may move a link: it trades places with its neighbour, and no other row is written', async () => {
  fake.results = [three(), { rows: [] }]
  expect(await moveLink({ id: 'c', direction: 'up' })).toEqual({ ok: true, data: undefined })
  const [statement] = executed()
  expect(statement.sql.trim()).toMatch(/^update quick_links/)
  // c takes 1, b takes 2; a is not in the statement
  expect(statement.params).toEqual(expect.arrayContaining(['c', 1, 'b', 2]))
  expect(statement.params).not.toContain('a')
  // Only the moved link counts as edited
  expect(statement.params.filter((p) => p === 'c').length).toBeGreaterThanOrEqual(2)
})

test('moving down trades with the next one', async () => {
  fake.results = [three(), { rows: [] }]
  expect((await moveLink({ id: 'a', direction: 'down' })).ok).toBe(true)
  expect(executed()[0].params).toEqual(expect.arrayContaining(['a', 1, 'b', 0]))
})

test('moving a link that is gone says so; a bad direction is refused', async () => {
  fake.results = [three()]
  expect(await moveLink({ id: 'gone', direction: 'up' })).toEqual({ ok: false, message: 'That link is gone.' })
  expect((await moveLink({ id: 'a', direction: 'left' })).ok).toBe(false)
  expect(writes()).toEqual([])
})

test('a creator may edit a link; the stored icon stays while the address keeps its site', async () => {
  fake.results = [[{ url: 'https://shopify.com/admin' }], [{ id: 'a' }]]
  expect(await updateLink({ id: 'a', name: 'Shopify', url: 'https://shopify.com/store' })).toEqual({ ok: true, data: undefined })
  expect(written()).toMatchObject({ name: 'Shopify', url: 'https://shopify.com/store' })
  expect(written()).not.toHaveProperty('faviconUrl')
})

test("an edit that moves a link to another site stores the new site's icon in place of the old one", async () => {
  fake.results = [[{ url: 'https://shopify.com/admin' }], [{ id: 'a' }]]
  expect((await updateLink({ id: 'a', name: 'Shop', url: 'https://example.com/store?ref=1' })).ok).toBe(true)
  expect(written()).toMatchObject({ url: 'https://example.com/store?ref=1', faviconUrl: 'https://www.google.com/s2/favicons?domain=example.com&sz=64' })
})

test('a stored address without a scheme still counts as its site, so the icon stays', async () => {
  fake.results = [[{ url: 'shopify.com/admin' }], [{ id: 'a' }]]
  expect((await updateLink({ id: 'a', name: 'Shopify', url: 'https://shopify.com/store' })).ok).toBe(true)
  expect(written()).not.toHaveProperty('faviconUrl')
})

test('editing a link that is gone says so', async () => {
  expect(await updateLink({ id: 'gone', name: 'Shopify', url: 'https://example.com' })).toEqual({ ok: false, message: 'That link is gone.' })
  expect(writes()).toEqual([])
})

test('a creator may remove a link: one statement deletes it and closes the gap; one already gone is ok', async () => {
  fake.results = [{ rows: [] }]
  expect(await removeLink({ id: 'b' })).toEqual({ ok: true, data: undefined })
  const [statement] = executed()
  expect(statement.sql).toMatch(/delete from quick_links/)
  expect(statement.params).toContain('b')
  expect(writes()).toHaveLength(1)
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await addLink({ name: 'Shopify', url: 'https://example.com' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})
