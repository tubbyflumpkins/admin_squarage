import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { shippingOf } from './queries'

const fake = vi.hoisted(() => ({ results: [] as unknown[][], queries: [] as { where?: unknown }[] }))
vi.mock('server-only', () => ({}))
vi.mock('@/db', () => ({
  db: {
    select() {
      const query: (typeof fake.queries)[number] = {}
      fake.queries.push(query)
      const chain = {
        from: () => chain,
        where: (where: unknown) => ((query.where = where), chain),
        then: (resolve: (rows: unknown[]) => unknown) => resolve(fake.results.shift() ?? []),
      }
      return chain
    },
  },
}))

const dialect = new PgDialect()
const PARCEL = { kind: 'parcel', boxes: [{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }] }
const FREIGHT = { kind: 'freight', priceCents: 30_000 }
beforeEach(() => {
  fake.results = []
  fake.queries = []
})

describe('shippingOf', () => {
  test('two reads for any number of lines, by the ids the lines carry (each once)', async () => {
    fake.results = [[], []]
    await shippingOf([
      { variantId: 'v1', productId: 'p1', quantity: 1, unitCents: 1 },
      { variantId: 'v2', productId: 'p1', quantity: 2, unitCents: 1 },
      { variantId: 'v3', productId: 'p2', quantity: 1, unitCents: 1 },
    ])
    expect(fake.queries).toHaveLength(2)
    const sqls = fake.queries.map((query) => dialect.sqlToQuery(query.where as SQL))
    expect(sqls.map((one) => one.sql)).toEqual(['"catalog_variants"."id" in ($1, $2, $3)', '"catalog_products"."id" in ($1, $2)'])
    expect(sqls.map((one) => one.params)).toEqual([['v1', 'v2', 'v3'], ['p1', 'p2']])
  })

  test('a variant\'s own shipping wins, else the product\'s; a line whose rows are gone, or with no ids, has none', async () => {
    fake.results = [
      [{ id: 'v1', shipping: FREIGHT }, { id: 'v2', shipping: null }],
      [{ id: 'p1', shipping: PARCEL }],
    ]
    const shipped = await shippingOf([
      { variantId: 'v1', productId: 'p1', quantity: 1, unitCents: 1 },
      { variantId: 'v2', productId: 'p1', quantity: 3, unitCents: 1 },
      { variantId: 'gone', productId: 'gone', quantity: 1, unitCents: 1 },
      { variantId: null, productId: null, quantity: 1, unitCents: 1 },
    ])
    expect(shipped).toEqual([
      { quantity: 1, shipping: FREIGHT },
      { quantity: 3, shipping: PARCEL },
      { quantity: 1, shipping: null },
      { quantity: 1, shipping: null },
    ])
  })

  test('a line whose variant is gone has no set-up even though its product holds one; a line that never had a variant keeps the product\'s', async () => {
    fake.results = [[], [{ id: 'p1', shipping: PARCEL }]]
    expect(await shippingOf([
      { variantId: 'gone', productId: 'p1', quantity: 1, unitCents: 1 },
      { variantId: null, productId: 'p1', quantity: 2, unitCents: 1 },
    ])).toEqual([{ quantity: 1, shipping: null }, { quantity: 2, shipping: PARCEL }])
  })

  test('a line with no ids at all reads nothing', async () => {
    expect(await shippingOf([{ variantId: null, productId: null, quantity: 1, unitCents: 1 }])).toEqual([{ quantity: 1, shipping: null }])
    expect(fake.queries).toHaveLength(0)
  })
})
