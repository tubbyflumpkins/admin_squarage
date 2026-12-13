import { requireSectionForAction, AccessError } from '@/auth/access'
import { createProduct, deleteCollection, deleteProduct, moveCollection, saveCollection, saveProductDetails, setOnWebsite } from './actions'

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
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual(Array(7).fill(['products']))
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
