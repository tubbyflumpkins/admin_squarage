import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { requireSectionForAction, AccessError } from '@/auth/access'
import {
  addVariant, createProduct, deleteCollection, deleteProduct, moveCollection, moveVariant, removeVariant, saveCollection, saveOptionNames, saveProductDetails,
  saveVariant, setOnWebsite, setProductDesign,
} from './actions'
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
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(getDesign).not.toHaveBeenCalled()
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual(Array(13).fill(['products']))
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
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'new' })]]
    const result = await addVariant(variant)
    expect(result.ok).toBe(true)
    expect(result.ok && result.data.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(kinds()).toEqual(['execute', 'execute', 'batch'])
    const [lock, insert] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(insert).toMatch(/^insert into catalog_variants .* where p\.id = \$\d+ and jsonb_array_length\(p\.option_names\) = jsonb_array_length\(.*\) and not exists \(/)
    const params = dialect.sqlToQuery(fake.calls[1].args[0][0] as SQL).params
    expect(params).toContain('["Black"]')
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
    fake.results = [[rows({ id: 'p1' }), rows()], [{ optionNames: ['Color'] }], [{ optionValues: ['black'] }, { optionValues: ['Natural'] }]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'Another one already has these options.' })
  })

  test('the options changed since the dialog opened: one value for each option', async () => {
    fake.results = [[rows({ id: 'p1' }), rows()], [{ optionNames: ['Color', 'Size'] }], [{ optionValues: ['Natural', 'Large'] }]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'Give it one value for each option.' })
  })

  test('a product that is gone locks nothing: That product is gone.', async () => {
    fake.results = [[rows(), rows()]]
    expect(await addVariant(variant)).toEqual({ ok: false, message: 'That product is gone.' })
  })
})

describe('saveVariant', () => {
  const variant = { id: 'v1', values: ['Black'], priceCents: 45000, weightLb: null, forSale: false }

  test("the product's lock found from the variant, then the update that checks the count and the other variants' values", async () => {
    fake.results = [[rows({ id: 'p1' }), rows({ id: 'v1' })]]
    expect(await saveVariant(variant)).toEqual({ ok: true, data: undefined })
    const [lock, update] = batchSql()
    expect(lock).toBe(LOCK_OF_VARIANT)
    expect(update).toMatch(/^update catalog_variants v set option_values = .* and not exists \( select 1 from catalog_variants o where o\.product_id = v\.product_id and o\.id <> v\.id and /)
  })

  test('values another variant has are refused, said from a read of the others', async () => {
    fake.results = [[rows({ id: 'p1' }), rows()], [{ productId: 'p1' }], [{ optionNames: ['Color'] }], [{ optionValues: ['BLACK '] }]]
    expect(await saveVariant(variant)).toEqual({ ok: false, message: 'Another one already has these options.' })
    // gone while it waited for the lock
    fake.results = [[rows({ id: 'p1' }), rows()], []]
    expect(await saveVariant(variant)).toEqual({ ok: false, message: 'That one is gone.' })
  })

  test('one that is gone says so', async () => {
    fake.results = [[rows(), rows()]]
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
    fake.results = [[{ optionNames: [] }], [rows({ id: 'p1' }), rows({ saved: 1 })]]
    expect(await saveOptionNames({ id: 'p1', names: [' Color '], fill: ' Natural ' })).toEqual({ ok: true, data: undefined })
    expect(kinds()).toEqual(['select', 'execute', 'execute', 'batch'])
    const [lock, write] = batchSql()
    expect(lock).toBe(LOCK_PRODUCT)
    expect(write).toContain('option_values = v.option_values || jsonb_build_array(')
    const params = dialect.sqlToQuery(fake.calls[2].args[0][0] as SQL).params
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
