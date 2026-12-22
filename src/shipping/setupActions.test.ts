import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { AccessError, requireSectionForAction } from '@/auth/access'
import { clearVariantShipping, saveProductShipping } from './setupActions'
import { TOO_BIG } from './shippingSetup'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

// A stand-in database, as the catalog's actions are tested: every query is recorded, each one awaited takes the next queued result.
const fake = vi.hoisted(() => ({ connected: true, results: [] as unknown[], calls: [] as { chain: string[]; args: unknown[][] }[] }))
vi.mock('@/db', () => {
  type Call = { chain: string[]; args: unknown[][] }
  function chain(call: Call): unknown {
    return new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') {
            const result = fake.results.length > 0 ? fake.results.shift() : []
            const settled = result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => settled.then(resolve, reject)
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

const dialect = new PgDialect()
const kinds = () => fake.calls.map((c) => c.chain[0])
const sent = () => fake.calls.filter((c) => c.chain[0] === 'execute').map((c) => dialect.sqlToQuery(c.args[0][0] as SQL))
const rows = (...list: Record<string, unknown>[]) => ({ rows: list })
const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }
const LOCK = 'select id from catalog_products where id = $1 for update'
const box = (lengthIn: number, widthIn: number, heightIn: number, weightLb: number) => ({ lengthIn, widthIn, heightIn, weightLb })

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and touches nothing, from both actions, under section products', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([saveProductShipping({ id: 'p1', kind: 'freight', priceCents: 100 }), clearVariantShipping({ id: 'p1' })])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual([['products'], ['products']])
})

test('a signed-out call is told so, and nothing is read', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(401))
  expect(await saveProductShipping({ id: 'p1', kind: 'freight', priceCents: 100 })).toEqual({ ok: false, message: 'You are signed out. Sign in again.' })
  expect(fake.calls).toEqual([])
})

describe('saveProductShipping', () => {
  test('the same boxes for every variant: the lock, then one statement that writes the product and clears the variants, in one batch', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ saved: 1 })]]
    const result = await saveProductShipping({ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [box(20, 10, 8, 12.5)] }] })
    expect(result).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['execute', 'execute', 'batch'])
    const [lock, write] = sent()
    expect(lock.sql.replace(/\s+/g, ' ')).toBe(LOCK)
    expect(write.params).toContain(JSON.stringify({ kind: 'parcel', boxes: [box(20, 10, 8, 12.5)] }))
    expect(write.params).toContain('[]')
    expect(write.sql).toMatch(/update catalog_products/)
    expect(write.sql).toMatch(/update catalog_variants v set/)
  })

  test('boxes that differ by an option: each value gets its list, the product keeps the first', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ saved: 1 })]]
    const result = await saveProductShipping({
      id: 'p1',
      kind: 'parcel',
      differBy: 1,
      groups: [
        { value: 'Small', boxes: [box(20, 10, 8, 12)] },
        { value: 'Large', boxes: [box(30, 10, 8, 20), box(5, 5, 5, 2)] },
      ],
    })
    expect(result.ok).toBe(true)
    const write = sent()[1]
    expect(write.params).toContain(JSON.stringify({ kind: 'parcel', boxes: [box(20, 10, 8, 12)] }))
    const lists = write.params.find((param) => typeof param === 'string' && param.startsWith('[{"value"'))
    expect(JSON.parse(String(lists))).toEqual([
      { value: 'Small', shipping: { kind: 'parcel', boxes: [box(20, 10, 8, 12)] } },
      { value: 'Large', shipping: { kind: 'parcel', boxes: [box(30, 10, 8, 20), box(5, 5, 5, 2)] } },
    ])
    expect(write.params).toContain(1)
    // the product is written only while every variant has a value a list is for
    expect(write.sql.replace(/\s+/g, ' ')).toMatch(/not exists \( select 1 from catalog_variants v where v\.product_id = p\.id and not coalesce\(/)
  })

  test('freight is written for the product and clears every variant', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ saved: 1 })]]
    expect((await saveProductShipping({ id: 'p1', kind: 'freight', priceCents: 35000 })).ok).toBe(true)
    const write = sent()[1]
    expect(write.params).toContain(JSON.stringify({ kind: 'freight', priceCents: 35000 }))
    expect(write.params).toContain('[]')
  })

  test('a box the carriers cannot take is refused where it is, and nothing is sent', async () => {
    const result = await saveProductShipping({ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [box(20, 10, 8, 12), box(77, 77, 12, 60)] }] })
    expect(result).toEqual({ ok: false, message: 'Check the marked fields.', fields: { 'groups.0.boxes.1': TOO_BIG } })
    expect(fake.calls).toEqual([])
  })

  test('a blank measure, and a freight price with no value, are told and nothing is sent', async () => {
    expect(await saveProductShipping({ id: 'p1', kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [{ ...box(1, 1, 1, 1), widthIn: null }] }] })).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { 'groups.0.boxes.0.widthIn': 'Enter the width.' },
    })
    expect(await saveProductShipping({ id: 'p1', kind: 'freight', priceCents: null })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { priceCents: 'Enter the price.' } })
    expect(fake.calls).toEqual([])
  })

  test('input that is not the card shape is refused: a kind it does not have, extra keys, no id', async () => {
    for (const bad of [{ id: 'p1', kind: 'pallet' }, { id: 'p1', kind: 'freight', priceCents: 1, extra: true }, { kind: 'freight', priceCents: 1 }, null, 'x']) {
      expect((await saveProductShipping(bad)).ok).toBe(false)
    }
    expect(fake.calls).toEqual([])
  })

  test('a product that is gone locks nothing: That product is gone.', async () => {
    fake.results = [[rows(), rows({ saved: 0 })]]
    expect(await saveProductShipping({ id: 'p1', kind: 'freight', priceCents: 100 })).toEqual({ ok: false, message: 'That product is gone.' })
  })

  test('a variant the lists do not cover took nothing: the options changed, and a read says the product is there', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ saved: 0 })], [{ id: 'p1' }]]
    const result = await saveProductShipping({ id: 'p1', kind: 'parcel', differBy: 0, groups: [{ value: 'Small', boxes: [box(1, 1, 1, 1)] }] })
    expect(result).toEqual({ ok: false, message: 'The options have changed. Close this and look again.' })
  })

  test('a failure of the database is the plain failure, never its text', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.results = [new Error('connection string leaked')]
    const result = await saveProductShipping({ id: 'p1', kind: 'freight', priceCents: 100 })
    expect(result).toEqual({ ok: false, message: 'That did not save. Try again.' })
  })
})

describe('clearVariantShipping', () => {
  test("the lock, then the removal of every variant's own value, in one batch", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await clearVariantShipping({ id: 'p1' })).toEqual({ ok: true, data: undefined })
    const [lock, clear] = sent()
    expect(lock.sql.replace(/\s+/g, ' ')).toBe(LOCK)
    expect(clear.sql.replace(/\s+/g, ' ')).toBe('update catalog_variants set shipping = null, updated_at = now() where product_id = $1 and shipping is not null returning id')
  })
  test('a product that is gone: That product is gone.', async () => {
    fake.results = [[rows(), rows()]]
    expect(await clearVariantShipping({ id: 'p1' })).toEqual({ ok: false, message: 'That product is gone.' })
  })
  test('no id is refused before anything is sent', async () => {
    expect((await clearVariantShipping({})).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})
