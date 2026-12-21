import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { requireSectionForAction, AccessError } from '@/auth/access'
import {
  addPhoto, addVariant, createProduct, placePhoto, removePhoto, savePhoto, deleteCollection, deleteProduct, moveCollection, moveVariant, removeVariant, saveCollection, saveOptionNames, saveProductDetails,
  savePrices, saveVariant, setOnWebsite, setProductDesign, setVariantPhoto, undoPhotoMove,
} from './actions'
import { photoStoreConfigured, storedPhoto } from './blob'
import { getDesign } from './queries'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// Whether labs still has a design is read by getDesign (its own tests are in queries.test.ts)
vi.mock('./queries', () => ({ getDesign: vi.fn() }))
// The photo store (blob.ts has its own tests): whether it is connected, and what it holds at an address
vi.mock('./blob', () => ({ photoStoreConfigured: vi.fn(), storedPhoto: vi.fn() }))

// A stand-in database: every query is recorded as the chain of calls that built it, and each one awaited takes
// the next queued result (an empty list when none is queued); a queued Error is thrown instead.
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

/** A database refusal as the Neon driver throws it, wrapped as drizzle wraps it. */
function refusal(code: string, constraint: string): Error {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint'), { code, constraint })
  return Object.assign(new Error('Failed query'), { name: 'DrizzleQueryError', cause })
}
const HANDLE_TAKEN = () => refusal('23505', 'catalog_products_handle_unique')
const COLLECTION_HANDLE_TAKEN = () => refusal('23505', 'catalog_collections_handle_unique')
const COLLECTION_FK = () => refusal('23503', 'catalog_products_collection_id_catalog_collections_id_fk')

const kinds = () => fake.calls.map((c) => c.chain[0])
/** What a call handed to `values` or `set`. */
function given(call: { chain: string[]; args: unknown[][] }): Record<string, unknown> {
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}
const inserts = () => fake.calls.filter((c) => c.chain[0] === 'insert')

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
  vi.mocked(getDesign).mockReset()
  vi.mocked(photoStoreConfigured).mockReset().mockReturnValue(true)
  vi.mocked(storedPhoto).mockReset()
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and touches nothing, from every action, all under section products', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    createProduct({ title: 'Chuck', collectionId: null }),
    saveProductDetails({ id: 'p1', title: 'Chuck', handle: 'chuck', collectionId: null, description: '', sizeText: '', productType: '', tags: '' }),
    setOnWebsite({ id: 'p1', onWebsite: true }),
    deleteProduct({ id: 'p1' }),
    saveCollection({ title: 'Tiled', handle: 'tiled' }),
    moveCollection({ id: 'c1', direction: 'up' }),
    deleteCollection({ id: 'c1' }),
    saveOptionNames({ id: 'p1', names: ['Color'], fill: 'Natural' }),
    addVariant({ productId: 'p1', values: ['Black'], priceCents: 100, weightLb: null, forSale: true }),
    saveVariant({ id: 'v1', values: ['Black'], priceCents: 100, weightLb: null, forSale: true }),
    moveVariant({ id: 'v1', direction: 'up' }),
    removeVariant({ id: 'v1' }),
    setProductDesign({ id: 'p1', designId: 'preset-console' }),
    addPhoto({ productId: 'p1', url: 'https://s.public.blob.vercel-storage.com/catalog/p1/a.jpg', width: 10, height: 10 }),
    savePhoto({ id: 'ph1', alt: '', variantId: null, isDimensions: false }),
    placePhoto({ id: 'ph1', before: null }),
    removePhoto({ id: 'ph1' }),
    savePrices({ productId: 'p1', scope: { kind: 'all' }, priceCents: 100 }),
    setVariantPhoto({ variantId: 'v1', photoId: null }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(getDesign).not.toHaveBeenCalled()
  expect(storedPhoto).not.toHaveBeenCalled()
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual(Array(19).fill(['products']))
})

describe('createProduct', () => {
  test('a blank title is refused: Give it a name.', async () => {
    const result = await createProduct({ title: '   ', collectionId: null })
    expect(result).toEqual({ ok: false, message: 'Check the marked fields.', fields: { title: 'Give it a name.' } })
    expect(fake.calls).toEqual([])
  })

  test('the handle from the title, the product and its one $0 variant in one transaction, the id answered', async () => {
    fake.results = [[], [[], []]]
    const result = await createProduct({ title: '  The Short Corner ', collectionId: 'c1' })
    expect(result.ok).toBe(true)
    const id = result.ok ? result.data.id : ''
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(kinds()).toEqual(['select', 'insert', 'insert', 'batch'])
    const [product, variant] = inserts().map(given)
    expect(product).toMatchObject({ id, handle: 'the-short-corner', title: 'The Short Corner', collectionId: 'c1' })
    expect(variant).toMatchObject({ productId: id, priceCents: 0, position: 0 })
    expect(variant.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(variant.id).not.toBe(id)
  })

  test('a handle that is taken gets the first free number', async () => {
    fake.results = [[{ handle: 'chuck' }, { handle: 'chuck-2' }, { handle: 'chuck-board' }], [[], []]]
    expect((await createProduct({ title: 'Chuck', collectionId: null })).ok).toBe(true)
    expect(given(inserts()[0]).handle).toBe('chuck-3')
  })

  test('a title of only symbols makes the handle product', async () => {
    fake.results = [[{ handle: 'product' }], [[], []]]
    expect((await createProduct({ title: '★ ★', collectionId: null })).ok).toBe(true)
    expect(given(inserts()[0]).handle).toBe('product-2')
  })

  test('two adds of one name at once: the one refused by the unique handle reads again and takes the next number', async () => {
    fake.results = [[], HANDLE_TAKEN(), [{ handle: 'chuck' }], [[], []]]
    const result = await createProduct({ title: 'Chuck', collectionId: null })
    expect(result.ok).toBe(true)
    expect(kinds()).toEqual(['select', 'insert', 'insert', 'batch', 'select', 'insert', 'insert', 'batch'])
    expect(inserts().map((c) => given(c).handle).filter(Boolean)).toEqual(['chuck', 'chuck-2'])
  })

  test('a handle refused every time gives up with the plain failure, never the database error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.results = Array.from({ length: 5 }, () => [[], HANDLE_TAKEN()]).flat()
    expect(await createProduct({ title: 'Chuck', collectionId: null })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(kinds().filter((k) => k === 'batch')).toHaveLength(5)
  })

  test('a collection that is not there is refused', async () => {
    fake.results = [[], COLLECTION_FK()]
    expect(await createProduct({ title: 'Chuck', collectionId: 'gone' })).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { collectionId: 'That collection is gone.' },
    })
  })
})

describe('createProduct with a labs design', () => {
  const preset = { id: 'preset-console', kind: 'preset' as const, name: 'Console', collection: 'warped', variant: 'console', thumbUrl: '/presets/preset-console.svg' }

  test('a design labs has is checked, then stored on the product', async () => {
    vi.mocked(getDesign).mockResolvedValue(preset)
    fake.results = [[], [[], []]]
    expect((await createProduct({ title: 'Console', collectionId: null, designId: 'preset-console' })).ok).toBe(true)
    expect(vi.mocked(getDesign).mock.calls).toEqual([['preset-console']])
    expect(given(inserts()[0])).toMatchObject({ title: 'Console', designId: 'preset-console' })
  })

  test('none given, or null, stores none and reads nothing of labs', async () => {
    fake.results = [[], [[], []], [], [[], []]]
    expect((await createProduct({ title: 'Chuck', collectionId: null })).ok).toBe(true)
    expect((await createProduct({ title: 'Chuck', collectionId: null, designId: null })).ok).toBe(true)
    expect(inserts().filter((c) => 'handle' in given(c)).map((c) => given(c).designId)).toEqual([null, null])
    expect(getDesign).not.toHaveBeenCalled()
  })

  test('a design labs no longer has is refused before anything is written', async () => {
    vi.mocked(getDesign).mockResolvedValue(null)
    expect(await createProduct({ title: 'Chuck', collectionId: null, designId: 'design-gone' })).toEqual({ ok: false, message: 'That design is no longer in labs.' })
    expect(fake.calls).toEqual([])
  })
})

describe('setProductDesign', () => {
  test('a design labs has is checked, then written to the product alone', async () => {
    vi.mocked(getDesign).mockResolvedValue({ id: 'design-17', kind: 'saved', name: 'Invented', collection: 'pose', variant: 'chair', thumbUrl: '/products/designs/design-17/thumb' })
    fake.results = [[{ id: 'p1' }]]
    expect(await setProductDesign({ id: 'p1', designId: 'design-17' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(getDesign).mock.calls).toEqual([['design-17']])
    expect(kinds()).toEqual(['update'])
    expect(Object.keys(given(fake.calls[0])).sort()).toEqual(['designId', 'updatedAt'])
    expect(given(fake.calls[0]).designId).toBe('design-17')
  })

  test('null is no design, with no read of labs', async () => {
    fake.results = [[{ id: 'p1' }]]
    expect((await setProductDesign({ id: 'p1', designId: null })).ok).toBe(true)
    expect(given(fake.calls[0]).designId).toBeNull()
    expect(getDesign).not.toHaveBeenCalled()
  })

  test('an id labs does not know is refused and nothing is written', async () => {
    vi.mocked(getDesign).mockResolvedValue(null)
    expect(await setProductDesign({ id: 'p1', designId: 'preset-not-there' })).toEqual({ ok: false, message: 'That design is no longer in labs.' })
    expect(fake.calls).toEqual([])
  })

  test('a product that is gone says so; a missing design id is refused by the schema', async () => {
    fake.results = [[]]
    expect(await setProductDesign({ id: 'p1', designId: null })).toEqual({ ok: false, message: 'That product is gone.' })
    expect((await setProductDesign({ id: 'p1' })).ok).toBe(false)
  })
})

describe('saveProductDetails', () => {
  const details = { id: 'p1', title: 'The Chuck', handle: 'the-chuck', collectionId: 'c1', description: 'A desk.', sizeText: '48 x 24', productType: 'Desk', tags: '' }

  test('saves every field; tags trimmed, without blanks or repeats, in the order typed', async () => {
    fake.results = [[{ id: 'p1' }]]
    expect(await saveProductDetails({ ...details, tags: ' walnut, desk,,walnut , Oak ' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['update'])
    expect(given(fake.calls[0])).toMatchObject({
      title: 'The Chuck',
      handle: 'the-chuck',
      collectionId: 'c1',
      description: 'A desk.',
      sizeText: '48 x 24',
      productType: 'Desk',
      tags: ['walnut', 'desk', 'Oak'],
    })
  })

  test('a blank title and a handle that is not one are marked', async () => {
    const result = await saveProductDetails({ ...details, title: ' ', handle: 'The-Chuck' })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.fields).toEqual({ title: 'Give it a name.', handle: expect.any(String) })
    expect(fake.calls).toEqual([])
  })

  test('a handle that is taken is refused by the unique constraint, not a read', async () => {
    fake.results = [HANDLE_TAKEN()]
    expect(await saveProductDetails(details)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { handle: 'That address is taken.' } })
    expect(kinds()).toEqual(['update'])
  })

  test('a collection that is not there is refused', async () => {
    fake.results = [COLLECTION_FK()]
    expect(await saveProductDetails(details)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { collectionId: 'That collection is gone.' } })
  })

  test('a product that is gone says so', async () => {
    expect(await saveProductDetails(details)).toEqual({ ok: false, message: 'That product is gone.' })
  })
})

test('setOnWebsite writes the switch alone; a product that is gone says so', async () => {
  fake.results = [[{ id: 'p1' }]]
  expect(await setOnWebsite({ id: 'p1', onWebsite: false })).toEqual({ ok: true, data: undefined })
  expect(Object.keys(given(fake.calls[0])).sort()).toEqual(['onWebsite', 'updatedAt'])
  expect(given(fake.calls[0]).onWebsite).toBe(false)
  expect(await setOnWebsite({ id: 'gone', onWebsite: true })).toEqual({ ok: false, message: 'That product is gone.' })
  expect((await setOnWebsite({ id: 'p1', onWebsite: 'yes' })).ok).toBe(false)
})

test('deleteProduct is one statement (its variants and photo rows go by the foreign keys); one gone says so', async () => {
  fake.results = [[{ id: 'p1' }]]
  expect(await deleteProduct({ id: 'p1' })).toEqual({ ok: true, data: undefined })
  expect(kinds()).toEqual(['delete'])
  expect(await deleteProduct({ id: 'gone' })).toEqual({ ok: false, message: 'That product is gone.' })
})

describe('collections', () => {
  test('a new one: the title trimmed, the handle given, placed last', async () => {
    expect(await saveCollection({ title: ' Tiled ', handle: 'tiled' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['insert'])
    expect(given(fake.calls[0])).toMatchObject({ title: 'Tiled', handle: 'tiled' })
    expect(given(fake.calls[0]).id).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('a blank title or a bad handle is marked', async () => {
    const result = await saveCollection({ title: '', handle: 'Tiled Things' })
    expect(!result.ok && result.fields).toEqual({ title: 'Give it a name.', handle: expect.any(String) })
    expect(fake.calls).toEqual([])
  })

  test('a handle that is taken is refused by the unique constraint', async () => {
    fake.results = [COLLECTION_HANDLE_TAKEN()]
    expect(await saveCollection({ title: 'Tiled', handle: 'tiled' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { handle: 'That address is taken.' } })
  })

  test('renamed: an update; one gone says so', async () => {
    fake.results = [[{ id: 'c1' }]]
    expect(await saveCollection({ id: 'c1', title: 'Tiled tables', handle: 'tiled-tables' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['update'])
    expect(given(fake.calls[0])).toMatchObject({ title: 'Tiled tables', handle: 'tiled-tables' })
    expect(await saveCollection({ id: 'gone', title: 'Tiled', handle: 'tiled' })).toEqual({ ok: false, message: 'That collection is gone.' })
  })

  const three = () => [
    { id: 'a', position: 0 },
    { id: 'b', position: 1 },
    { id: 'c', position: 2 },
  ]

  test('moved later: trades places with the next one, in one statement', async () => {
    fake.results = [three()]
    expect(await moveCollection({ id: 'a', direction: 'down' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['select', 'execute'])
  })

  test('moved past either end does nothing; one gone says so', async () => {
    fake.results = [three()]
    expect(await moveCollection({ id: 'a', direction: 'up' })).toEqual({ ok: true, data: undefined })
    fake.results = [three()]
    expect(await moveCollection({ id: 'c', direction: 'down' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['select', 'select'])
    fake.results = [three()]
    expect(await moveCollection({ id: 'x', direction: 'down' })).toEqual({ ok: false, message: 'That collection is gone.' })
    expect((await moveCollection({ id: 'a', direction: 'sideways' })).ok).toBe(false)
  })

  test('one with products cannot be deleted: Move its products first., from the foreign key, not a read', async () => {
    fake.results = [COLLECTION_FK()]
    expect(await deleteCollection({ id: 'c1' })).toEqual({ ok: false, message: 'Move its products first.' })
    expect(kinds()).toEqual(['delete'])
  })

  test('an empty one is deleted; one gone says so', async () => {
    fake.results = [[{ id: 'c1' }]]
    expect(await deleteCollection({ id: 'c1' })).toEqual({ ok: true, data: undefined })
    expect(await deleteCollection({ id: 'gone' })).toEqual({ ok: false, message: 'That collection is gone.' })
  })
})

test('another database error is the plain failure, never its message', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fake.results = [refusal('23514', 'catalog_variants_price_cents_check')]
  expect(await deleteCollection({ id: 'c1' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
  fake.results = [refusal('23505', 'catalog_products_shopify_id_unique')]
  expect(await saveProductDetails({ id: 'p1', title: 'A', handle: 'a', collectionId: null, description: '', sizeText: '', productType: '', tags: '' })).toEqual({
    ok: false,
    message: 'That did not save. Try again.',
  })
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await createProduct({ title: 'Chuck', collectionId: null })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

// Options and variants. Every write is one batch: the product's row locked first, then the write, whose own
// WHERE carries its check. These tests read the batch's SQL as sent; the browser spec runs it for real.
const dialect = new PgDialect()
/** The SQL text of each statement handed to the last batch, in order. */
function batchSql(): string[] {
  return fake.calls.filter((c) => c.chain[0] === 'execute').map((c) => dialect.sqlToQuery(c.args[0][0] as SQL).sql.replace(/\s+/g, ' ').trim())
}
const rows = (...list: Record<string, unknown>[]) => ({ rows: list })
const LOCK_PRODUCT = 'select id from catalog_products where id = $1 for update'
const LOCK_OF_VARIANT = 'select p.id from catalog_products p where p.id = (select v.product_id from catalog_variants v where v.id = $1) for update'

describe('addVariant', () => {
  const variant = { productId: 'p1', values: [' Black '], priceCents: 45000, weightLb: 30, forSale: true }

  test('the lock, then the insert that checks the option count and that no other has these values, in one batch; its id answered', async () => {
    fake.results = [[], [rows({ id: 'p1' }), rows({ id: 'new' })]]
    const result = await addVariant(variant)
    expect(result.ok).toBe(true)
    expect(result.ok && result.data.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(kinds()).toEqual(['select', 'execute', 'execute', 'batch'])
    const [lock, insert] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(insert).toMatch(/^insert into catalog_variants .* where p\.id = \$\d+ and jsonb_array_length\(p\.option_names\) = jsonb_array_length\(.*\) and not exists \(/)
    const params = dialect.sqlToQuery(fake.calls[2].args[0][0] as SQL).params
    expect(params).toContain('["Black"]')
  })

  test("with no price and no weight sent, the insert itself reads the last variant's, behind the lock; sent, they are what is stored", async () => {
    fake.results = [[], [rows({ id: 'p1' }), rows({ id: 'new' })]]
    expect((await addVariant({ productId: 'p1', values: ['Black'], forSale: true })).ok).toBe(true)
    const last = (column: string) => `(select ${column} from catalog_variants v where v.product_id = p.id order by v.position desc, v.id desc limit 1)`
    expect(batchSql()[1]).toContain(`$2::jsonb, coalesce(${last('v.price_cents')}, 0), ${last('v.weight_lb')}, $3 from catalog_products p`)
    fake.calls = []
    fake.results = [[], [rows({ id: 'p1' }), rows({ id: 'new' })]]
    expect((await addVariant(variant)).ok).toBe(true)
    expect(batchSql()[1]).toMatch(/\$\d+::jsonb, \$\d+, \$\d+::int, \$\d+ from catalog_products p/)
    expect(dialect.sqlToQuery(fake.calls[2].args[0][0] as SQL).params).toEqual(expect.arrayContaining([45000, 30]))
  })

  test('a blank value, a price past the cap and a weight below zero are refused before anything is sent', async () => {
    const result = await addVariant({ ...variant, values: ['Black', '  '], priceCents: 1_000_000_000, weightLb: -1 })
    expect(result).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { values: 'Give each option a value.', priceCents: 'That is more than a price can be.', weightLb: 'A weight cannot be below zero.' },
    })
    expect(fake.calls).toEqual([])
  })

  test('values another variant already has: the insert took nothing, and a read says why', async () => {
    fake.results = [[], [rows({ id: 'p1' }), rows()], [{ optionNames: ['Color'] }], [{ optionValues: ['black'] }, { optionValues: ['Natural'] }]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'Another one already has these options.' })
  })

  test('the options changed since the dialog opened: one value for each option', async () => {
    fake.results = [[], [rows({ id: 'p1' }), rows()], [{ optionNames: ['Color', 'Size'] }], [{ optionValues: ['Natural', 'Large'] }]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'Give it one value for each option.' })
  })

  test('a product that is gone locks nothing: That product is gone.', async () => {
    fake.results = [[], [rows(), rows()]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'That product is gone.' })
  })
})

describe('values that are part of another value of the product (storefront rule 4)', () => {
  const variant = { productId: 'p1', values: ['Dark Oak'], priceCents: 45000, weightLb: 30, forSale: true }

  test('a new variant whose value contains one the product has is refused on the values, before the lock', async () => {
    fake.results = [[{ id: 'v0', optionValues: ['Oak'] }, { id: 'v9', optionValues: ['Birch'] }]]
    expect(await addVariant(variant)).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { values: '"Oak" is part of "Dark Oak". Use names that are not part of each other.' },
    })
    expect(kinds()).toEqual(['select'])
  })

  test('a value that sits inside one the product has is refused too, in either option', async () => {
    fake.results = [[{ id: 'v0', optionValues: ['Oak', 'Extra Large'] }]]
    const result = await addVariant({ ...variant, values: ['Birch', 'Large'] })
    expect(result).toMatchObject({ ok: false, fields: { values: '"Large" is part of "Extra Large". Use names that are not part of each other.' } })
  })

  test('saving a variant ignores its own old values, so an edit that keeps its value passes', async () => {
    fake.results = [[{ productId: 'p1' }], [{ id: 'v1', optionValues: ['Oak'] }, { id: 'v2', optionValues: ['Birch'] }], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant({ id: 'v1', values: ['Oak'], priceCents: 1, weightLb: null, forSale: true })).toEqual({ ok: true, data: undefined })
  })

  test('a product that already clashes: keeping a variant\'s own value saves, changing it to a new clash is refused', async () => {
    fake.results = [[{ productId: 'p1' }], [{ id: 'v1', optionValues: ['Oak'] }, { id: 'v2', optionValues: ['Dark Oak'] }], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant({ id: 'v1', values: ['Oak'], priceCents: 2, weightLb: null, forSale: true })).toEqual({ ok: true, data: undefined })
    fake.results = [[{ productId: 'p1' }], [{ id: 'v1', optionValues: ['Oak'] }, { id: 'v2', optionValues: ['Dark Oak'] }]]
    expect((await saveVariant({ id: 'v1', values: ['Walnut Oak'], priceCents: 2, weightLb: null, forSale: true })).ok).toBe(false)
  })

  test('saving a variant to a value another one contains is refused', async () => {
    fake.results = [[{ productId: 'p1' }], [{ id: 'v1', optionValues: ['Oak'] }, { id: 'v2', optionValues: ['Walnut'] }]]
    expect(await saveVariant({ id: 'v1', values: ['Wal'], priceCents: 1, weightLb: null, forSale: true })).toMatchObject({ ok: false, fields: { values: expect.stringContaining('"Wal" is part of "Walnut"') } })
  })

  test('a product that already holds a clash is not blamed when the new values are clear of it', async () => {
    fake.results = [[{ id: 'v0', optionValues: ['Oak'] }, { id: 'v8', optionValues: ['Dark Oak'] }], [rows({ id: 'p1' }), rows({ id: 'new' })]]
    expect((await addVariant({ ...variant, values: ['Birch'] })).ok).toBe(true)
  })

  test('the fill for an added option is checked against every value the product has', async () => {
    fake.results = [[{ optionNames: ['Color'] }], [{ id: 'v0', optionValues: ['Oak'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Color', 'Size'], fill: 'Large Oak' })).toMatchObject({
      ok: false,
      fields: { fill: '"Oak" is part of "Large Oak". Use names that are not part of each other.' },
    })
  })
})

describe('saveVariant', () => {
  const variant = { id: 'v1', values: ['Black'], priceCents: 45000, weightLb: null, forSale: false }

  test("the product's lock found from the variant, then the update that checks the count and the other variants' values", async () => {
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant(variant)).toEqual({ ok: true, data: undefined })
    const [lock, update, sync] = batchSql()
    expect(lock).toBe(LOCK_OF_VARIANT)
    expect(update).toMatch(/^update catalog_variants v set option_values = .* and not exists \( select 1 from catalog_variants o where o\.product_id = v\.product_id and o\.id <> v\.id and /)
    // in the same batch, after the write: the photos tied to a variant of the product show that variant's values
    expect(sync).toBe(
      'update catalog_photos ph set option_values = v.option_values, updated_at = now() from catalog_variants v where v.product_id = (select v.product_id from catalog_variants v where v.id = $1) and ph.variant_id = v.id and ph.product_id = v.product_id and ph.option_values <> v.option_values returning ph.id',
    )
    expect(batchSql()).toHaveLength(3)
  })

  test('its price and weight are written only when sent: the product page sends neither, so a page that is behind cannot put an old price back', async () => {
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant({ id: 'v1', values: ['Black'], forSale: true })).toEqual({ ok: true, data: undefined })
    let update = batchSql()[1]
    expect(update).toMatch(/^update catalog_variants v set option_values = \$\d+::jsonb, for_sale = \$\d+, updated_at = now\(\) from catalog_products p where v\.id = \$\d+ /)
    expect(update).not.toMatch(/price_cents|weight_lb/)
    fake.calls = []
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant({ ...variant, weightLb: 12 })).toEqual({ ok: true, data: undefined })
    update = batchSql()[1]
    expect(update).toMatch(/set option_values = \$\d+::jsonb, price_cents = \$\d+, weight_lb = \$\d+::int, for_sale = /)
    // a weight sent as none is written as none; one not sent is left
    fake.calls = []
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant({ id: 'v1', values: ['Black'], forSale: true, weightLb: null })).toEqual({ ok: true, data: undefined })
    expect(batchSql()[1]).toMatch(/set option_values = \$\d+::jsonb, weight_lb = \$\d+::int, for_sale = /)
  })

  test('values another variant has are refused, said from a read of the others', async () => {
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows()], [{ productId: 'p1' }], [{ optionNames: ['Color'] }], [{ optionValues: ['BLACK '] }]]
    expect(await saveVariant(variant)).toEqual({ ok: false, message: 'Another one already has these options.' })
    // gone while it waited for the lock
    fake.results = [[{ productId: 'p1' }], [], [rows({ id: 'p1' }), rows()], []]
    expect(await saveVariant(variant)).toEqual({ ok: false, message: 'That one is gone.' })
  })

  test('one that is gone says so', async () => {
    fake.results = [[{ productId: 'p1' }], [], [rows(), rows()]]
    expect(await saveVariant(variant)).toEqual({ ok: false, message: 'That one is gone.' })
  })
})

describe('removeVariant', () => {
  test('the lock, then a delete that counts the others in its own WHERE', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await removeVariant({ id: 'v1' })).toEqual({ ok: true, data: undefined })
    const [lock, remove] = batchSql()
    expect(lock).toBe(LOCK_OF_VARIANT)
    expect(remove).toBe('delete from catalog_variants v where v.id = $1 and (select count(*) from catalog_variants o where o.product_id = v.product_id) > 1 returning v.id')
  })

  test('the last one is refused: A product needs at least one.', async () => {
    fake.results = [[rows({ id: 'p1' }), rows()], [{ id: 'v1' }]]
    expect(await removeVariant({ id: 'v1' })).toEqual({ ok: false, message: 'A product needs at least one.' })
  })

  test('one already gone is fine', async () => {
    fake.results = [[rows(), rows()]]
    expect(await removeVariant({ id: 'v1' })).toEqual({ ok: true, data: undefined })
    fake.results = [[rows({ id: 'p1' }), rows()], []]
    expect(await removeVariant({ id: 'v1' })).toEqual({ ok: true, data: undefined })
  })
})

test('moveVariant: the lock, then the trade with its neighbour; one gone says so', async () => {
  fake.results = [[rows({ id: 'p1' }), rows()]]
  expect(await moveVariant({ id: 'v1', direction: 'down' })).toEqual({ ok: true, data: undefined })
  const [lock, move] = batchSql()
  expect(lock).toBe(LOCK_OF_VARIANT)
  expect(move).toMatch(/^with ordered as/)
  fake.results = [[rows(), rows()]]
  expect(await moveVariant({ id: 'v1', direction: 'up' })).toEqual({ ok: false, message: 'That one is gone.' })
  expect((await moveVariant({ id: 'v1', direction: 'left' })).ok).toBe(false)
})

describe('saveOptionNames', () => {
  test('a name added: the stored names read, then the lock and one statement that gives every variant the fill', async () => {
    fake.results = [[{ optionNames: [] }], [], [rows({ id: 'p1' }), rows({ saved: 1 })]]
    expect(await saveOptionNames({ id: 'p1', names: [' Color '], fill: ' Natural ' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['select', 'select', 'execute', 'execute', 'execute', 'batch'])
    const [lock, write, sync] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(write).toContain('option_values = v.option_values || jsonb_build_array(')
    // then, in the same batch, the photos tied to a variant take its new values
    expect(sync).toMatch(/^update catalog_photos ph set option_values = v\.option_values, updated_at = now\(\) from catalog_variants v where v\.product_id = \(\$1\) and ph\.variant_id = v\.id /)
    const params = dialect.sqlToQuery(fake.calls[3].args[0][0] as SQL).params
    // planned from what was read, and taken only while the names are still that
    expect(params).toEqual(expect.arrayContaining(['[]', '["Color"]', 'Natural']))
  })

  test('a name added needs what it is for the ones there are', async () => {
    fake.results = [[{ optionNames: ['Color'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Color', 'Size'] })).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { fill: 'Say what it is for the ones you have.' },
    })
    fake.results = [[{ optionNames: ['Color'] }]]
    expect((await saveOptionNames({ id: 'p1', names: ['Color', 'Size'], fill: '  ' })).ok).toBe(false)
    expect(kinds()).toEqual(['select', 'select'])
  })

  test('names that break the rules are marked, nothing read', async () => {
    expect(await saveOptionNames({ id: 'p1', names: ['Color', 'color'] })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { names: 'Two options cannot share a name.' } })
    expect((await saveOptionNames({ id: 'p1', names: ['A', 'B', 'C'] })).ok).toBe(false)
    expect((await saveOptionNames({ id: 'p1', names: [''] })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })

  test('a name removed: the variants lose that place, only while no two would be alike (in the same statement)', async () => {
    fake.results = [[{ optionNames: ['Color', 'Size'] }], [rows({ id: 'p1' }), rows({ saved: 1 })]]
    expect(await saveOptionNames({ id: 'p1', names: ['Size'] })).toEqual({ ok: true, data: undefined })
    const write = batchSql()[1]
    expect(write).toContain('option_values = v.option_values - $')
    expect(write).toMatch(/and not exists \( select 1 from catalog_variants a join catalog_variants b/)
  })

  test('two would be alike: refused, said from a read of the names (still as they were)', async () => {
    fake.results = [[{ optionNames: ['Color'] }], [rows({ id: 'p1' }), rows({ saved: 0 })], [{ optionNames: ['Color'] }]]
    expect(await saveOptionNames({ id: 'p1', names: [] })).toEqual({ ok: false, message: 'Two of them would be the same. Remove one first.' })
  })

  test('the names changed in between: nothing written, Look again', async () => {
    fake.results = [[{ optionNames: ['Color'] }], [rows({ id: 'p1' }), rows({ saved: 0 })], [{ optionNames: ['Finish'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Colour'] })).toEqual({ ok: false, message: 'The options have changed. Close this and look again.' })
  })

  test('renamed: no variant changes; two added at once, or a removal with a rename, are refused', async () => {
    fake.results = [[{ optionNames: ['Color'] }], [rows({ id: 'p1' }), rows({ saved: 1 })]]
    expect(await saveOptionNames({ id: 'p1', names: ['Colour'] })).toEqual({ ok: true, data: undefined })
    expect(batchSql()[1]).not.toContain('update catalog_variants')
    fake.results = [[{ optionNames: [] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Color', 'Size'], fill: 'x' })).toEqual({ ok: false, message: 'Add one option at a time.' })
    fake.results = [[{ optionNames: ['Color', 'Size'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Colour'] })).toEqual({ ok: false, message: 'Remove an option on its own, then rename.' })
  })

  test('names swapped are refused before anything is written: values would change meaning', async () => {
    fake.results = [[{ optionNames: ['Color', 'Size'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Size', 'Color'] })).toEqual({ ok: false, message: 'Options cannot swap places. Rename them one at a time.' })
    fake.results = [[{ optionNames: ['Color'] }]]
    expect(await saveOptionNames({ id: 'p1', names: ['Size', 'Color'], fill: 'Large' })).toEqual({ ok: false, message: 'Options cannot swap places. Rename them one at a time.' })
    expect(kinds()).toEqual(['select', 'select'])
  })

  test('a product that is gone says so', async () => {
    expect(await saveOptionNames({ id: 'p1', names: ['Color'], fill: 'x' })).toEqual({ ok: false, message: 'That product is gone.' })
  })
})

// Photos. Every write is one batch behind the product's lock, as the variants' are; the file itself is in the
// photo store, which addPhoto asks about (storedPhoto) and nothing ever deletes from.
const LOCK_OF_PHOTO = 'select p.id from catalog_products p where p.id = (select ph.product_id from catalog_photos ph where ph.id = $1) for update'
const IN_STORE = 'https://teststore123.public.blob.vercel-storage.com/catalog/p1/desk-Ab12Cd.jpg'
const inStore = { url: IN_STORE, pathname: 'catalog/p1/desk-Ab12Cd.jpg', contentType: 'image/jpeg', bytes: 1_234_567 }
/** The parameters of the batch's statement at this place. */
const batchParams = (at: number) => dialect.sqlToQuery(fake.calls.filter((c) => c.chain[0] === 'execute')[at].args[0][0] as SQL).params

describe('addPhoto', () => {
  const photo = { productId: 'p1', url: IN_STORE, width: 4032, height: 3024 }

  test("the store asked about the address, then the lock and the row, last, with what the store says and alt ''", async () => {
    vi.mocked(storedPhoto).mockResolvedValue(inStore)
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'new' })]]
    const result = await addPhoto(photo)
    expect(result.ok).toBe(true)
    expect(result.ok && result.data.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(vi.mocked(storedPhoto).mock.calls).toEqual([[IN_STORE]])
    const [lock, insert] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(insert).toMatch(
      /^insert into catalog_photos \(id, product_id, position, url, pathname, alt, width, height, content_type, bytes\) select \$1, p\.id, \(select coalesce\(max\(ph\.position\), -1\) \+ 1 from catalog_photos ph where ph\.product_id = p\.id\), .* from catalog_products p where p\.id = \$\d+ returning id$/,
    )
    expect(batchParams(1)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), IN_STORE, 'catalog/p1/desk-Ab12Cd.jpg', '', 4032, 3024, 'image/jpeg', 1_234_567, 'p1'])
  })

  test('the browser is trusted for the address and the size alone: the pathname, type and size are the store\'s', async () => {
    vi.mocked(storedPhoto).mockResolvedValue(inStore)
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'new' })]]
    expect((await addPhoto({ ...photo, pathname: 'catalog/p2/x.jpg', contentType: 'image/png', bytes: 1, alt: 'typed', isDimensions: true })).ok).toBe(true)
    expect(batchParams(1)).toEqual([expect.any(String), IN_STORE, 'catalog/p1/desk-Ab12Cd.jpg', '', 4032, 3024, 'image/jpeg', 1_234_567, 'p1'])
  })

  test('the repo backup on (the store is blocked): paused before the store is asked anything, nothing written', async () => {
    vi.stubEnv('PHOTO_BACKUP', 'on')
    try {
      vi.mocked(photoStoreConfigured).mockClear()
      vi.mocked(storedPhoto).mockClear()
      expect(await addPhoto(photo)).toEqual({ ok: false, message: 'Photo uploads are paused until the photo store is back.' })
      // storedPhoto is the one caller of the store's head: never reached
      expect(storedPhoto).not.toHaveBeenCalled()
      expect(photoStoreConfigured).not.toHaveBeenCalled()
      expect(fake.calls).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  test('an address the store does not know is refused, nothing written', async () => {
    vi.mocked(storedPhoto).mockResolvedValue(null)
    expect(await addPhoto(photo)).toEqual({ ok: false, message: 'That file is not in the photo store.' })
    expect(fake.calls).toEqual([])
  })

  test("a file in the store under another product's folder, or outside the catalog, is refused: it cannot be recorded here", async () => {
    for (const pathname of ['catalog/p2/desk.jpg', 'catalog/p1x/desk.jpg', 'catalog/shopify/desk.jpg', 'desk.jpg', 'catalog/p1']) {
      vi.mocked(storedPhoto).mockResolvedValue({ ...inStore, pathname })
      expect(await addPhoto(photo)).toEqual({ ok: false, message: 'That file is not in the photo store.' })
    }
    expect(fake.calls).toEqual([])
  })

  test('a width or height outside 1 to 20,000 is refused before the store is asked', async () => {
    for (const size of [{ width: 0 }, { height: 20_001 }, { width: 1.5 }, { height: -3 }]) {
      const result = await addPhoto({ ...photo, ...size })
      expect(result.ok).toBe(false)
      expect(!result.ok && result.message).toBe('Check the marked fields.')
    }
    expect((await addPhoto({ ...photo, width: 20_000, height: 1 })).ok).toBe(false) // the store is asked: nothing queued, so null
    expect(vi.mocked(storedPhoto).mock.calls).toHaveLength(1)
  })

  test('a product that is gone locks nothing: That product is gone.', async () => {
    vi.mocked(storedPhoto).mockResolvedValue(inStore)
    fake.results = [[rows(), rows()]]
    expect(await addPhoto(photo)).toEqual({ ok: false, message: 'That product is gone.' })
  })

  test('with no photo store connected it says so, and asks nothing', async () => {
    vi.mocked(photoStoreConfigured).mockReturnValue(false)
    expect(await addPhoto(photo)).toEqual({ ok: false, message: 'Photo storage is not connected yet.' })
    expect(storedPhoto).not.toHaveBeenCalled()
    expect(fake.calls).toEqual([])
  })

  test('the store failing to answer is the plain failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(storedPhoto).mockRejectedValue(new Error('service unavailable'))
    expect(await addPhoto(photo)).toEqual({ ok: false, message: 'That did not save. Try again.' })
  })
})

describe('savePhoto', () => {
  const photo = { id: 'ph1', alt: '  The desk from the front ', variantId: 'v1', isDimensions: false }

  test("the product's lock found from the photo, then one statement: a variant only of the photo's own product, in its WHERE", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'ph1' })]]
    expect(await savePhoto(photo)).toEqual({ ok: true, data: undefined })
    const [lock, update] = batchSql()
    expect(lock).toBe(LOCK_OF_PHOTO)
    expect(update).toMatch(
      /^with ok as \( select ph\.id, ph\.product_id from catalog_photos ph where ph\.id = \$\d+ and \(not \$\d+::boolean or \$\d+::text is null or exists \(select 1 from catalog_variants v where v\.id = \$\d+ and v\.product_id = ph\.product_id\)\) \)/,
    )
    // changed, it is tied to that variant; what it shows is the variant's, kept only when it is tied so already AND in that box by what it shows
    expect(update).toMatch(/update catalog_photos p set alt = \$\d+, is_dimensions = \$\d+::boolean, variant_id = case when \$\d+::boolean then null when \$\d+::boolean then \$\d+::text else p\.variant_id end, option_values = case when \$\d+::boolean then '\[\]'::jsonb when not \$\d+::boolean then p\.option_values when p\.variant_id is not distinct from \$\d+::text and \(jsonb_array_length\(p\.option_values\) > 0 and coalesce\(\(select \(.*\) from catalog_variants bv where bv\.id = \$\d+\), false\)\) then p\.option_values else coalesce\(\(select v\.option_values from catalog_variants v where v\.id = \$\d+\), '\[\]'::jsonb\) end, updated_at = now\(\) from ok where p\.id = ok\.id returning p\.id$/)
    expect(batchParams(1)).toEqual(expect.arrayContaining(['ph1', 'v1', 'The desk from the front', false, true]))
  })

  test('what it belongs to left out (the alt text alone): what it is tied to and what it shows are kept, whatever they are', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'ph1' })]]
    expect(await savePhoto({ id: 'ph1', alt: 'New words', isDimensions: false })).toEqual({ ok: true, data: undefined })
    const update = batchSql()[1]
    // the same statement, its "changing" false: the tie falls to p.variant_id and the values to p.option_values, and no variant is asked for
    expect(update).toMatch(/when \$\d+::boolean then \$\d+::text else p\.variant_id end/)
    expect(update).toMatch(/when not \$\d+::boolean then p\.option_values/)
    const params = batchParams(1)
    expect(params).toEqual(expect.arrayContaining(['ph1', 'New words', false, null]))
    expect(params).not.toContain(true)
    expect(params).not.toContain('v1')
  })

  test("to every option: null is a change like any other, and a photo tied to nothing that shows a variant's values then shows none (it is not in every option's box)", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'ph1' })]]
    expect(await savePhoto({ ...photo, variantId: null })).toEqual({ ok: true, data: undefined })
    const update = batchSql()[1]
    expect(update).toMatch(/when p\.variant_id is not distinct from \$\d+::text and \(jsonb_array_length\(p\.option_values\) = 0 or not exists \(select 1 from catalog_variants bv where bv\.product_id = p\.product_id and \(.*\)\)\) then p\.option_values else /)
    expect(batchParams(1)).toEqual(expect.arrayContaining(['ph1', true, null]))
  })

  test('the dimensions drawing: set on this one and cleared on the others of its product in the same statement, tied to no variant', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'ph1' })]]
    expect(await savePhoto({ ...photo, isDimensions: true })).toEqual({ ok: true, data: undefined })
    const update = batchSql()[1]
    expect(update).toMatch(
      /cleared as \( update catalog_photos o set is_dimensions = false, updated_at = now\(\) from ok where \$\d+::boolean and o\.product_id = ok\.product_id and o\.id <> ok\.id and o\.is_dimensions returning o\.id \)/,
    )
    // the drawing's own branches come first: tied to none, showing none, whatever was sent
    expect(update).toMatch(/variant_id = case when \$\d+::boolean then null /)
    const params = batchParams(1)
    expect(params).not.toContain('v1')
    expect(params).toEqual(expect.arrayContaining([true, null]))
  })

  test('a variant of another product, or one gone: the update took nothing, That option is gone.', async () => {
    fake.results = [[rows({ id: 'p1' }), rows()], [{ id: 'ph1' }]]
    expect(await savePhoto(photo)).toEqual({ ok: false, message: 'That option is gone.' })
  })

  test('a photo that is gone says so', async () => {
    fake.results = [[rows(), rows()]]
    expect(await savePhoto(photo)).toEqual({ ok: false, message: 'That photo is gone.' })
    fake.results = [[rows({ id: 'p1' }), rows()], []]
    expect(await savePhoto(photo)).toEqual({ ok: false, message: 'That photo is gone.' })
  })

  test('alt text past 500 characters is marked, nothing sent', async () => {
    expect(await savePhoto({ ...photo, alt: 'x'.repeat(501) })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { alt: 'Keep the alt text under 500 characters.' } })
    expect(fake.calls).toEqual([])
  })
})

describe('placePhoto', () => {
  // Whether a photo is in a variant's box, or every option's, in SQL: by what it shows, never by variant_id
  const IN_VARIANT_BOX = (row: string) => `\\(jsonb_array_length\\(${row}\\.option_values\\) > 0 and coalesce\\(\\(select \\(.*\\) from catalog_variants bv where bv\\.id = \\$\\d+\\), false\\)\\)`
  const IN_EVERY_BOX = (row: string) => `\\(jsonb_array_length\\(${row}\\.option_values\\) = 0 or not exists \\(select 1 from catalog_variants bv where bv\\.product_id = ${row}\\.product_id and \\(.*\\)\\)\\)`

  test("the product's lock found from the photo, then one statement that puts it before another by id among the photos it shares places with, and numbers them again", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 1, written: 2 })]]
    expect(await placePhoto({ id: 'ph1', before: 'ph3' })).toEqual({ ok: true, data: undefined })
    const [lock, place] = batchSql()
    expect(lock).toBe(LOCK_OF_PHOTO)
    expect(place).toMatch(/^with me as \( select ph\.id, ph\.product_id, \(\$\d+::boolean and not .*\) as changes_box from catalog_photos ph where ph\.id = \$\d+ and /)
    // with no box every photo of the product shares places: the classic take out and put before
    expect(place).toMatch(/members as \( select o\.id, o\.at from ordered o, me where o\.id = me\.id or true \)/)
    // where it goes is found by id among them, never by a place the page counted
    expect(place).toMatch(/when \$\d+::text is not null then \(select o\.nth from others o where o\.id = \$\d+\) else \(select count\(\*\)::int from others\) end as nth from me where \$\d+::boolean/)
    // they take, in their new order, the places they held
    expect(place).toMatch(/coalesce\(\(select p\.at from lined l join places p on p\.nth = l\.nth where l\.id = o\.id\), o\.at\) as position/)
    expect(place).toMatch(/update catalog_photos p set position = placed\.position, /)
    expect(batchParams(1)).toEqual(expect.arrayContaining(['ph1', 'ph3', false, true, null]))
  })

  test("to another box with no place: only while the variant is its own product's and it is not the drawing; nothing is lined up, so no place changes; it takes that box's variant and values", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 1, written: 1 })]]
    expect(await placePhoto({ id: 'ph1', box: { variantId: 'v2' } })).toEqual({ ok: true, data: undefined })
    const place = batchSql()[1]
    // the drawing is in no box, and the variant must be the photo's own product's
    expect(place).toMatch(/and \(not \$\d+::boolean or \(not ph\.is_dimensions and \(\$\d+::text is null or exists \(select 1 from catalog_variants v where v\.id = \$\d+ and v\.product_id = ph\.product_id\)\)\)\)/)
    // it changes box only when it is not already in that one
    expect(place).toMatch(new RegExp(`\\(\\$\\d+::boolean and not ${IN_VARIANT_BOX('ph')}\\) as changes_box`))
    expect(place).not.toMatch(/variant_id is not distinct from/)
    expect(place).toMatch(/\(o\.id = me\.id and me\.changes_box\) as boxed/)
    expect(place).toMatch(/variant_id = case when placed\.boxed then \$\d+::text else p\.variant_id end, option_values = case when placed\.boxed then coalesce\(\(select v\.option_values from catalog_variants v where v\.id = \$\d+\), '\[\]'::jsonb\) else p\.option_values end/)
    // no place asked: spot is empty (its last parameter is false), so lined is empty and every photo keeps the place it has
    expect(place).toMatch(/end as nth from me where \$\d+::boolean \), lined as \(.*where \(select nth from spot\) is not null \)/)
    expect(place).toMatch(/from ordered o, me where not \$\d+::boolean or \(select nth from spot\) is not null/)
    const params = batchParams(1)
    expect(params).toEqual(expect.arrayContaining(['ph1', 'v2', true, false]))
    // and a place is never taken from a box with none sent
    expect((await placePhoto({ id: 'ph1' })).ok).toBe(false)
  })

  test("a place in a box: among that box's photos only, by what they show; every option's box is the photos that show nothing or values no variant has", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 1, written: 2 })]]
    expect(await placePhoto({ id: 'ph1', before: null, box: { variantId: 'v2' } })).toEqual({ ok: true, data: undefined })
    expect(batchSql()[1]).toMatch(new RegExp(`members as \\( select o\\.id, o\\.at from ordered o, me where o\\.id = me\\.id or \\(not o\\.is_dimensions and ${IN_VARIANT_BOX('o')}\\) \\)`))
    fake.calls = []
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 1, written: 1 })]]
    expect(await placePhoto({ id: 'ph1', before: 'ph2', box: { variantId: null } })).toEqual({ ok: true, data: undefined })
    const every = batchSql()[1]
    expect(every).toMatch(new RegExp(`\\(\\$\\d+::boolean and not ${IN_EVERY_BOX('ph')}\\) as changes_box`))
    expect(every).toMatch(new RegExp(`where o\\.id = me\\.id or \\(not o\\.is_dimensions and ${IN_EVERY_BOX('o')}\\) \\)`))
    expect(batchParams(1)).toEqual(expect.arrayContaining(['ph1', 'ph2', true, null]))
    expect(batchParams(1)).not.toContain('v2')
  })

  test('a move with no box writes places only: nothing about what the photo is tied to or shows can change', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 1, written: 2 })]]
    await placePhoto({ id: 'ph1', before: 'ph3' })
    // changes_box is false with no box sent (the first parameter of its expression), and the two columns are written only when it is true
    expect(batchSql()[1]).toMatch(/\(\$1::boolean and not /)
    expect(batchParams(1)[0]).toBe(false)
  })

  test('the photo to go before is gone (a page that is behind): nothing written, The photos have changed.', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 1, placed: 0, written: 0 })]]
    expect(await placePhoto({ id: 'ph1', before: 'gone' })).toEqual({ ok: false, message: 'The photos have changed. Look again.' })
  })

  test("a box that is not its product's variant, or the drawing into a variant: That option is gone.; a photo that is gone says so", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ found: 0, placed: 0, written: 0 })]]
    expect(await placePhoto({ id: 'ph1', before: null, box: { variantId: 'other' } })).toEqual({ ok: false, message: 'That option is gone.' })
    fake.results = [[rows(), rows({ found: 0, placed: 0, written: 0 })]]
    expect(await placePhoto({ id: 'ph1', before: null })).toEqual({ ok: false, message: 'That photo is gone.' })
  })

  test('before itself is nothing to do, and nothing is sent; a place that is not one is refused', async () => {
    expect(await placePhoto({ id: 'ph1', before: 'ph1' })).toEqual({ ok: true, data: undefined })
    expect((await placePhoto({ id: 'ph1', before: 3 })).ok).toBe(false)
    expect((await placePhoto({ id: 'ph1', direction: 'up' })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})

describe('undoPhotoMove', () => {
  const undo = {
    id: 'ph1',
    rows: [{ id: 'ph0', left: 0, was: 0 }, { id: 'ph1', left: 1, was: 7 }, { id: 'ph2', left: 2, was: 3 }],
    left: { variantId: 'v2', optionValues: ['Birch', 'Large'] },
    was: { variantId: null, optionValues: ['birch'] },
  }

  test("the product's lock found from the photo, then one statement: only while every photo is as the move left it, each goes back to the position it had and the moved one to what it was tied to and showed", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ asleft: 1, allowed: 1, written: 2 })]]
    expect(await undoPhotoMove(undo)).toEqual({ ok: true, data: undefined })
    const [lock, restore] = batchSql()
    expect(lock).toBe(LOCK_OF_PHOTO)
    // the compare: the moved photo's tie and values as left, the same photos (none more, none fewer, none twice), each at the position left;
    // and no two photos put back at one place (gaps are fine): the order would fall to their ids
    expect(restore).toMatch(/asleft as \( select me\.id, me\.product_id, me\.is_dimensions from me where me\.variant_id is not distinct from \$\d+::text and me\.option_values = \$\d+::jsonb /)
    expect(restore).toMatch(/\(select count\(\*\) from sent\) = \(select count\(distinct s\.id\) from sent s\) and \(select count\(\*\) from sent\) = \(select count\(distinct s\.was\) from sent s\) and \(select count\(\*\) from sent\) = \(select count\(\*\) from catalog_photos p where p\.product_id = me\.product_id\)/)
    expect(restore).toMatch(/not exists \( select 1 from catalog_photos p left join sent s on s\.id = p\.id where p\.product_id = me\.product_id and \(s\.id is null or p\.position <> s\."left"\) \)/)
    // the set: from what was allowed only, the positions sent as was, and the tie and values on the moved photo alone
    expect(restore).toMatch(/update catalog_photos p set position = s\.was, variant_id = case when p\.id = a\.id then \$\d+::text else p\.variant_id end, option_values = case when p\.id = a\.id then \$\d+::jsonb else p\.option_values end, updated_at = now\(\) from allowed a, sent s where p\.id = s\.id and p\.product_id = a\.product_id/)
    const params = batchParams(1)
    expect(params).toEqual(expect.arrayContaining(['ph1', JSON.stringify(undo.rows), 'v2', JSON.stringify(['Birch', 'Large']), JSON.stringify(['birch']), null, false]))
  })

  test("what it showed is written only when it could have been there: not on the drawing, a variant of the product's own, no more values than options, each one of the product's own values", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ asleft: 1, allowed: 1, written: 1 })]]
    await undoPhotoMove(undo)
    const restore = batchSql()[1]
    expect(restore).toMatch(/allowed as \( select a\.id, a\.product_id from asleft a where \$\d+::boolean or \(not a\.is_dimensions and \(\$\d+::text is null or exists \(select 1 from catalog_variants v where v\.id = \$\d+ and v\.product_id = a\.product_id\)\)/)
    expect(restore).toMatch(/jsonb_array_length\(\$\d+::jsonb\) <= \(select jsonb_array_length\(pr\.option_names\) from catalog_products pr where pr\.id = a\.product_id\)/)
    expect(restore).toMatch(/not exists \( select 1 from jsonb_array_elements_text\(\$\d+::jsonb\) as e\(value\) where not exists \( select 1 from catalog_variants v, jsonb_array_elements_text\(v\.option_values\) as own\(value\) where v\.product_id = a\.product_id and lower\(regexp_replace\(own\.value, .*\) = lower\(regexp_replace\(e\.value, .*\) \) \)\)/)
  })

  test('a move that changed places only says so, and then nothing it showed is asked about', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ asleft: 1, allowed: 1, written: 2 })]]
    const tie = { variantId: 'v1', optionValues: ['Oak'] }
    expect((await undoPhotoMove({ ...undo, left: tie, was: tie })).ok).toBe(true)
    // the first parameter of allowed's test: the tie is the same on both sides
    expect(batchSql()[1]).toMatch(/from asleft a where \$(\d+)::boolean or /)
    expect(batchParams(1)).toContain(true)
  })

  test('the photos are no longer as the move left them: nothing written, That photo has moved since.; what it showed is no longer the product\'s: That option is gone.; a photo that is gone says so', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ asleft: 0, allowed: 0, written: 0 })]]
    expect(await undoPhotoMove(undo)).toEqual({ ok: false, message: 'That photo has moved since. Put it back by hand.' })
    fake.results = [[rows({ id: 'p1' }), rows({ asleft: 1, allowed: 0, written: 0 })]]
    expect(await undoPhotoMove(undo)).toEqual({ ok: false, message: 'That option is gone.' })
    fake.results = [[rows(), rows({ asleft: 0, allowed: 0, written: 0 })]]
    expect(await undoPhotoMove(undo)).toEqual({ ok: false, message: 'That photo is gone.' })
  })

  test('refused before anything is sent: no rows, rows without the photo itself, a position that is not a whole number', async () => {
    expect((await undoPhotoMove({ ...undo, rows: [] })).ok).toBe(false)
    expect((await undoPhotoMove({ ...undo, rows: [{ id: 'ph0', left: 0, was: 0 }] })).ok).toBe(false)
    expect((await undoPhotoMove({ ...undo, rows: [{ id: 'ph1', left: 0.5, was: 0 }] })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })

  test('admins only', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(403))
    expect((await undoPhotoMove(undo)).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})

describe('setVariantPhoto', () => {
  test("the product's lock found from the variant, then one statement: the photo is the variant's alone, the others it had belong to every option", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ variant: 1, allowed: 1, written: 2 })]]
    expect(await setVariantPhoto({ variantId: 'v1', photoId: 'ph2' })).toEqual({ ok: true, data: undefined })
    const [lock, write] = batchSql()
    expect(lock).toBe(LOCK_OF_VARIANT)
    expect(write).toMatch(/^with variant as \( select v\.id, v\.product_id, v\.option_values from catalog_variants v where v\.id = \$\d+ \)/)
    expect(write).toMatch(/exists \(select 1 from catalog_photos ph where ph\.id = \$\d+ and ph\.product_id = variant\.product_id and not ph\.is_dimensions\)/)
    expect(write).toMatch(/variant_id = case when p\.id = \$\d+::text then allowed\.id else null end, option_values = case when p\.id = \$\d+::text then allowed\.option_values else '\[\]'::jsonb end/)
    expect(write).toMatch(/where p\.product_id = allowed\.product_id and \(p\.id = \$\d+::text or p\.variant_id = allowed\.id\)/)
    expect(batchParams(1)).toEqual(expect.arrayContaining(['v1', 'ph2']))
  })

  test('none: null is sent, and the variant has no photo', async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ variant: 1, allowed: 1, written: 1 })]]
    expect(await setVariantPhoto({ variantId: 'v1', photoId: null })).toEqual({ ok: true, data: undefined })
    expect(batchParams(1)).toEqual(expect.arrayContaining(['v1', null]))
  })

  test("another product's photo, the drawing, or one gone: That photo cannot be used here.; a variant that is gone says so", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ variant: 1, allowed: 0, written: 0 })]]
    expect(await setVariantPhoto({ variantId: 'v1', photoId: 'ph9' })).toEqual({ ok: false, message: 'That photo cannot be used here.' })
    fake.results = [[rows(), rows({ variant: 0, allowed: 0, written: 0 })]]
    expect(await setVariantPhoto({ variantId: 'v1', photoId: 'ph2' })).toEqual({ ok: false, message: 'That one is gone.' })
  })
})

describe('savePrices', () => {
  test("one price for the product: the lock, then every variant of it and nothing but the price", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' }, { id: 'v2' })]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'all' }, priceCents: 45000 })).toEqual({ ok: true, data: undefined })
    const [lock, write] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(write).toBe('update catalog_variants v set price_cents = $1::int, updated_at = now() where v.product_id = $2 and true returning v.id')
    expect(batchParams(1)).toEqual([45000, 'p1'])
  })

  test("by an option's value: the variants whose value in that place is the same, trimmed and without case", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'option', at: 1, value: 'Small' }, priceCents: 35000 })).toEqual({ ok: true, data: undefined })
    const write = batchSql()[1]
    expect(write).toMatch(/^update catalog_variants v set price_cents = \$1::int, updated_at = now\(\) where v\.product_id = \$2 and \(coalesce\(\( select jsonb_agg\(lower\(/)
    expect(write).toContain('jsonb_array_elements_text(jsonb_build_array(v.option_values ->> $')
    expect(batchParams(1)).toEqual(expect.arrayContaining([35000, 'p1', 1, '["Small"]']))
  })

  test("one variant, only while it is the product's own", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'variant', variantId: 'v1' }, priceCents: 100 })).toEqual({ ok: true, data: undefined })
    expect(batchSql()[1]).toBe('update catalog_variants v set price_cents = $1::int, updated_at = now() where v.product_id = $2 and v.id = $3 returning v.id')
  })

  test('nothing matched: the value is no longer one of its options, or the variant is gone; a product that is gone says so', async () => {
    fake.results = [[rows({ id: 'p1' }), rows()]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'option', at: 0, value: 'Teal' }, priceCents: 100 })).toEqual({ ok: false, message: 'The options have changed. Close this and look again.' })
    fake.results = [[rows({ id: 'p1' }), rows()]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'variant', variantId: 'v9' }, priceCents: 100 })).toEqual({ ok: false, message: 'That one is gone.' })
    fake.results = [[rows(), rows()]]
    expect(await savePrices({ productId: 'p1', scope: { kind: 'all' }, priceCents: 100 })).toEqual({ ok: false, message: 'That product is gone.' })
  })

  test('a price below zero or past the cap, or a scope that is not one, is refused before anything is sent', async () => {
    expect(await savePrices({ productId: 'p1', scope: { kind: 'all' }, priceCents: -1 })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { priceCents: 'A price cannot be below zero.' } })
    expect(await savePrices({ productId: 'p1', scope: { kind: 'all' }, priceCents: 1_000_000_000 })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { priceCents: 'That is more than a price can be.' } })
    expect((await savePrices({ productId: 'p1', scope: { kind: 'some' }, priceCents: 100 })).ok).toBe(false)
    expect((await savePrices({ productId: 'p1', scope: { kind: 'option', at: -1, value: 'Small' }, priceCents: 100 })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})

test('removePhoto: the lock, then the row alone (never the file); one already gone is fine', async () => {
  fake.results = [[rows({ id: 'p1' }), rows({ id: 'ph1' })]]
  expect(await removePhoto({ id: 'ph1' })).toEqual({ ok: true, data: undefined })
  const [lock, remove] = batchSql()
  expect(lock).toBe(LOCK_OF_PHOTO)
  expect(remove).toBe('delete from catalog_photos where id = $1 returning id')
  fake.results = [[rows(), rows()]]
  expect(await removePhoto({ id: 'ph1' })).toEqual({ ok: true, data: undefined })
})
