import { PgDialect, type PgColumn } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { photoPathname, readFeedRows } from './read'

// A stand-in database, as catalog/queries.test.ts has: each query records its fields and where, and answers the next queued rows
const fake = vi.hoisted(() => ({
  results: [] as unknown[][],
  queries: [] as { fields: Record<string, unknown>; where?: unknown }[],
}))
vi.mock('server-only', () => ({}))
vi.mock('@/db', () => ({
  db: {
    select(fields: Record<string, unknown>) {
      const query: (typeof fake.queries)[number] = { fields }
      fake.queries.push(query)
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: (where: unknown) => ((query.where = where), chain),
        orderBy: () => chain,
        limit: () => chain,
        then: (resolve: (rows: unknown[]) => unknown) => resolve(fake.results.shift() ?? []),
      }
      return chain
    },
  },
}))

const dialect = new PgDialect()
const sqlOf = (part: unknown) => dialect.sqlToQuery(part as SQL).sql
beforeEach(() => {
  fake.results = []
  fake.queries = []
})

test('a photo is looked up only with its product On the website: the condition is in the where', async () => {
  fake.results = [[{ pathname: 'catalog/shopify/a/1.png' }]]
  expect(await photoPathname('p1')).toBe('catalog/shopify/a/1.png')
  expect(sqlOf(fake.queries[0].where)).toBe('("catalog_photos"."id" = $1 and "catalog_products"."on_website" = $2)')
  expect(Object.values(fake.queries[0].fields).map((c) => (c as PgColumn).name)).toEqual(['pathname'])
})

test('no row is null', async () => {
  expect(await photoPathname('p1')).toBeNull()
})

test('the feed reads only products On the website, and their variants and photos by those products\' ids', async () => {
  fake.results = [[{ id: 'p1' }], [], [], []]
  await readFeedRows()
  expect(sqlOf(fake.queries[0].where)).toBe('"catalog_products"."on_website" = $1')
  expect(sqlOf(fake.queries[2].where)).toBe('"catalog_variants"."product_id" in ($1)')
  expect(sqlOf(fake.queries[3].where)).toBe('"catalog_photos"."product_id" in ($1)')
})

test('with no product On the website, no variant or photo is read at all', async () => {
  fake.results = [[], []]
  const rows = await readFeedRows()
  expect(rows.products).toEqual([])
  expect(fake.queries).toHaveLength(2)
})
