import { PgDialect, type PgColumn } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { getDesign, getSavedDesignThumb, listDesigns } from './queries'
import { PRESETS } from './presets'

// A stand-in database: each query records what it selected and its where and order, and answers the next
// queued rows. The SQL is rendered to read what it asks for.
const fake = vi.hoisted(() => ({
  results: [] as unknown[][],
  queries: [] as { fields: Record<string, unknown>; where?: unknown; orderBy?: unknown[] }[],
}))
vi.mock('@/db', () => {
  const db = {
    select(fields: Record<string, unknown>) {
      const query: (typeof fake.queries)[number] = { fields }
      fake.queries.push(query)
      const chain = {
        from: () => chain,
        where: (where: unknown) => ((query.where = where), chain),
        orderBy: (...order: unknown[]) => ((query.orderBy = order), chain),
        limit: () => chain,
        then: (resolve: (rows: unknown[]) => unknown) => resolve(fake.results.shift() ?? []),
      }
      return chain
    },
  }
  return { db }
})

const dialect = new PgDialect()
const sqlOf = (part: unknown) => dialect.sqlToQuery(part as SQL).sql
const columnsOf = (fields: Record<string, unknown>) => Object.values(fields).map((column) => (column as PgColumn).name)

beforeEach(() => {
  fake.results = []
  fake.queries = []
})

const savedRow = { id: 'design-1765000000000', name: 'Invented design', collection: 'pose', variant: 'chair' }

describe('listDesigns', () => {
  test("the presets in labs' order, then the saved designs not deleted, newest first, never selecting the drawing", async () => {
    fake.results = [[savedRow, { ...savedRow, id: 'design-1', variant: null }]]
    const designs = await listDesigns()
    expect(designs.slice(0, PRESETS.length).map((d) => d.id)).toEqual(PRESETS.map((p) => p.id))
    expect(designs.slice(0, PRESETS.length).every((d) => d.kind === 'preset')).toBe(true)
    expect(designs.slice(PRESETS.length)).toEqual([
      { ...savedRow, kind: 'saved', thumbUrl: '/products/designs/design-1765000000000/thumb' },
      { ...savedRow, id: 'design-1', variant: null, kind: 'saved', thumbUrl: '/products/designs/design-1/thumb' },
    ])
    expect(fake.queries).toHaveLength(1)
    const [query] = fake.queries
    expect(columnsOf(query.fields)).toEqual(['id', 'name', 'collection', 'variant'])
    expect(sqlOf(query.where)).toBe('"labs_designs"."deleted_at" is null')
    expect(query.orderBy!.map(sqlOf)).toEqual(['"labs_designs"."created_at" desc', '"labs_designs"."id" desc'])
  })
})

describe('getDesign', () => {
  test('a preset in the manifest, without a read', async () => {
    const preset = PRESETS.find((p) => p.thumb)!
    expect(await getDesign(preset.id)).toEqual({
      id: preset.id,
      kind: 'preset',
      name: preset.name,
      collection: preset.collection,
      variant: preset.variant,
      thumbUrl: `/presets/${preset.id}.svg`,
    })
    expect(fake.queries).toEqual([])
  })

  test('a preset no longer in the manifest is null', async () => {
    expect(await getDesign('preset-not-in-labs')).toBeNull()
    expect(fake.queries).toEqual([])
  })

  test('a saved design: its row, only while not deleted, never selecting the drawing', async () => {
    fake.results = [[savedRow]]
    expect(await getDesign(savedRow.id)).toEqual({ ...savedRow, kind: 'saved', thumbUrl: '/products/designs/design-1765000000000/thumb' })
    const [query] = fake.queries
    expect(columnsOf(query.fields)).toEqual(['id', 'name', 'collection', 'variant'])
    expect(sqlOf(query.where)).toBe('("labs_designs"."id" = $1 and "labs_designs"."deleted_at" is null)')
  })

  test('a soft-deleted or unknown saved design is null (the read finds no row)', async () => {
    fake.results = [[]]
    expect(await getDesign('design-gone')).toBeNull()
    expect(fake.queries).toHaveLength(1)
  })
})

describe('getSavedDesignThumb', () => {
  test("a saved design's drawing, only while not deleted and only that column", async () => {
    fake.results = [[{ svg: '<svg/>' }]]
    expect(await getSavedDesignThumb('design-1')).toBe('<svg/>')
    const [query] = fake.queries
    expect(columnsOf(query.fields)).toEqual(['svg_preview'])
    expect(sqlOf(query.where)).toBe('("labs_designs"."id" = $1 and "labs_designs"."deleted_at" is null)')
  })

  test('none, a blank one, or a preset id is null', async () => {
    fake.results = [[], [{ svg: null }], [{ svg: '' }]]
    expect(await getSavedDesignThumb('design-gone')).toBeNull()
    expect(await getSavedDesignThumb('design-1')).toBeNull()
    expect(await getSavedDesignThumb('design-2')).toBeNull()
    expect(await getSavedDesignThumb('preset-console')).toBeNull()
    expect(fake.queries).toHaveLength(3)
  })
})
