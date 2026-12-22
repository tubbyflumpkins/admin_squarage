import { PgDialect, type PgColumn } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { getDesign, getProduct, getSavedDesignThumb, listDesigns, listPickable, listProducts, productExists } from './queries'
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
        leftJoin: () => chain,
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

// One invented backup in the manifest: a photo the import brought in, under its pathname
vi.mock('./photoBackup.json', () => ({
  default: { 'catalog/shopify/the-chuck/1-front.png': { path: '/photo-backup/catalog/shopify/the-chuck/1-front.png.jpg', width: 1600, height: 2000, bytes: 150_000 } },
}))

const dialect = new PgDialect()
const sqlOf = (part: unknown) => dialect.sqlToQuery(part as SQL).sql
const columnsOf = (fields: Record<string, unknown>) => Object.values(fields).map((column) => (column as PgColumn).name)

beforeEach(() => {
  fake.results = []
  fake.queries = []
})
afterEach(() => vi.unstubAllEnvs())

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

describe('listPickable', () => {
  test("every product with its variants in their order and its lead photo's address; off the website and not for sale included; a product with no variant left out", async () => {
    fake.results = [
      [
        { id: 'p1', title: 'The Chuck', collectionTitle: 'Tiled', onWebsite: true },
        { id: 'p2', title: 'The Holly', collectionTitle: null, onWebsite: false },
        { id: 'p3', title: 'Half made', collectionTitle: null, onWebsite: false },
      ],
      [
        { id: 'v1', productId: 'p1', optionValues: ['Yellow'], priceCents: 45_000, forSale: true },
        { id: 'v2', productId: 'p2', optionValues: [], priceCents: 30_000, forSale: false },
        { id: 'v3', productId: 'p1', optionValues: ['Green'], priceCents: 46_000, forSale: false },
      ],
      [
        { productId: 'p1', url: 'https://x.test/d.png', pathname: 'catalog/p1/d.png', alt: 'drawing', position: 0, isDimensions: true },
        { productId: 'p1', url: 'https://x.test/1.jpg', pathname: 'catalog/p1/1.jpg', alt: 'front', position: 1, isDimensions: false },
      ],
    ]
    expect(await listPickable()).toEqual([
      {
        id: 'p1', title: 'The Chuck', collectionTitle: 'Tiled', onWebsite: true, leadPhoto: { url: 'https://x.test/1.jpg', alt: 'front' },
        variants: [
          { id: 'v1', optionValues: ['Yellow'], priceCents: 45_000, forSale: true },
          { id: 'v3', optionValues: ['Green'], priceCents: 46_000, forSale: false },
        ],
      },
      { id: 'p2', title: 'The Holly', collectionTitle: null, onWebsite: false, leadPhoto: null, variants: [{ id: 'v2', optionValues: [], priceCents: 30_000, forSale: false }] },
    ])
    expect(fake.queries).toHaveLength(3)
    // no photo's bytes, nothing of a product but what the picker shows; every list in its order
    expect(columnsOf(fake.queries[0].fields)).toEqual(['id', 'title', 'title', 'on_website'])
    expect(columnsOf(fake.queries[1].fields)).toEqual(['id', 'product_id', 'option_values', 'price_cents', 'for_sale'])
    expect(columnsOf(fake.queries[2].fields)).toEqual(['product_id', 'url', 'pathname', 'alt', 'position', 'is_dimensions'])
    expect(fake.queries.map((query) => query.where)).toEqual([undefined, undefined, undefined])
    expect(fake.queries[1].orderBy!.map(sqlOf)).toEqual(['"catalog_variants"."position" asc', '"catalog_variants"."id" asc'])
  })
})

test('productExists: one row by id, true when there is one', async () => {
  fake.results = [[{ id: 'p1' }]]
  expect(await productExists('p1')).toBe(true)
  expect(sqlOf(fake.queries[0].where)).toBe('"catalog_products"."id" = $1')
  expect(await productExists('gone')).toBe(false)
})

// The repo backup (PHOTO_BACKUP=on while the photo store is blocked): every read that hands a page a photo's
// address gives the backup's site path for a photo the manifest has, the stored address for any other
describe('photo addresses with the backup', () => {
  const STORED = 'https://teststore123.public.blob.vercel-storage.com/catalog/shopify/the-chuck/1-front.png'
  const BACKUP = '/photo-backup/catalog/shopify/the-chuck/1-front.png.jpg'
  const OWN = 'https://teststore123.public.blob.vercel-storage.com/catalog/p1/desk-Ab12.jpg'
  const photoRows = () => [
    { id: 'ph1', productId: 'p1', url: STORED, pathname: 'catalog/shopify/the-chuck/1-front.png', alt: 'front', position: 0, isDimensions: false, variantId: null, optionValues: ['Black'] },
    { id: 'ph2', productId: 'p1', url: OWN, pathname: 'catalog/p1/desk-Ab12.jpg', alt: '', position: 1, isDimensions: false, variantId: null, optionValues: [] },
  ]
  // getProduct selects no productId
  const productPhotos = () => photoRows().map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'productId')))
  const product = { id: 'p1', handle: 'the-chuck', title: 'The Chuck', description: '', sizeText: '', productType: '', tags: [], collectionId: null, collectionTitle: null, optionNames: [], designId: null, onWebsite: true }

  test.each([
    ['on', BACKUP],
    [undefined, STORED],
  ])('PHOTO_BACKUP %j: the lead photo on the Products grid and in the order picker is %s', async (setting, lead) => {
    vi.stubEnv('PHOTO_BACKUP', setting)
    fake.results = [[{ id: 'p1', handle: 'the-chuck', title: 'The Chuck', collectionTitle: null, onWebsite: true }], [{ productId: 'p1', priceCents: 1 }], photoRows()]
    expect((await listProducts())[0].leadPhoto).toEqual({ url: lead, alt: 'front' })
    expect(columnsOf(fake.queries[2].fields)).toContain('pathname')
    fake.results = [[{ id: 'p1', title: 'The Chuck', collectionTitle: null, onWebsite: true }], [{ id: 'v1', productId: 'p1', optionValues: [], priceCents: 1, forSale: true }], photoRows()]
    expect((await listPickable())[0].leadPhoto).toEqual({ url: lead, alt: 'front' })
  })

  test("on: a product's photos are the backup where there is one, the stored address where not; no pathname reaches the page", async () => {
    vi.stubEnv('PHOTO_BACKUP', 'on')
    fake.results = [[product], [], productPhotos()]
    const found = await getProduct('p1')
    expect(found!.photos).toEqual([
      { id: 'ph1', url: BACKUP, alt: 'front', position: 0, isDimensions: false, variantId: null, optionValues: ['Black'] },
      { id: 'ph2', url: OWN, alt: '', position: 1, isDimensions: false, variantId: null, optionValues: [] },
    ])
    expect(columnsOf(fake.queries[2].fields)).toEqual(['id', 'url', 'pathname', 'alt', 'position', 'is_dimensions', 'variant_id', 'option_values'])
  })

  test('off: exactly the stored addresses', async () => {
    fake.results = [[product], [], productPhotos()]
    expect((await getProduct('p1'))!.photos.map((p) => p.url)).toEqual([STORED, OWN])
  })
})
