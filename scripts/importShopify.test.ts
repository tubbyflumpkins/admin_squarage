import type { ShopifyImage, ShopifyProduct, ShopifyVariant } from '@/catalog/shopifyImport'
import { MAX_PHOTO_BYTES } from '@/catalog/rules'
import { SHOPIFY_PHOTO_HOST, mapShopifyProduct, type NewImportPhoto } from '@/catalog/shopifyImport'
import { RunnerError } from './migrations'
import { fetchPhoto, headPhoto, planImport, readStorefront, runImport, type Existing, type ImportBatch, type ImportDeps, type StorefrontCatalog } from './importShopify'

// Invented catalog only: no real handle, id, store or address. The Storefront read, the photo fetch, the upload
// and the database are all stood in.
// Shopify's shared CDN host (every store's), with an invented path: never a real store's
const CDN = 'https://cdn.shopify.com/invented/files'
const STORE = 'example.myshopify.com'
let next = 1
function image(file: string): ShopifyImage {
  const url = `${CDN}/${file}?v=9`
  return { id: `gid://shopify/ProductImage/${next++}`, url, pngUrl: url, jpgUrl: url, altText: null, width: 800, height: 600 }
}
function variant(values: [string, string][], imageId: string | null = null): ShopifyVariant {
  return {
    id: `gid://shopify/ProductVariant/${next++}`,
    selectedOptions: values.map(([name, value]) => ({ name, value })),
    price: { amount: '450.0' },
    availableForSale: true,
    weight: 40,
    weightUnit: 'POUNDS',
    image: imageId ? { id: imageId } : null,
  }
}
function table(): ShopifyProduct {
  const images = [image('table_red.png'), image('table_blue.jpg')]
  return {
    id: 'gid://shopify/Product/101', handle: 'invented-table', title: 'Invented Table', description: '', productType: 'Furniture', tags: [], size: '1 x 2 ft', multisize: null,
    options: [{ name: 'Color', values: ['Red', 'Blue'] }],
    variants: [variant([['Color', 'Red']], images[0].id), variant([['Color', 'Blue']], images[1].id)],
    images,
  }
}
function shelf(): ShopifyProduct {
  const images = [image('birch_1.png'), image('oak_1.png'), image('walnut_1.png'), image('shelf_dimensions.png')]
  return {
    id: 'gid://shopify/Product/102', handle: 'invented-shelf', title: 'Invented Shelf', description: 'Wall mounted', productType: 'Shelves', tags: [], size: null, multisize: null,
    options: [{ name: 'Color', values: ['Birch', 'Oak', 'Walnut'] }],
    variants: ['Birch', 'Oak', 'Walnut'].map((w) => variant([['Color', w]], images[0].id)),
    images,
  }
}
function lonely(): ShopifyProduct {
  return {
    id: 'gid://shopify/Product/103', handle: 'invented-lonely', title: 'Invented Lonely', description: '', productType: '', tags: [], size: null, multisize: null,
    options: [{ name: 'Title', values: ['Default Title'] }], variants: [variant([['Title', 'Default Title']])], images: [],
  }
}
/** The same invented catalog each time: its ids start again at 1. */
function catalog(): StorefrontCatalog {
  next = 1
  const products = [table(), shelf(), lonely()]
  return {
    collections: [
      { handle: 'tables', title: 'Tables', productIds: [products[0].id] },
      { handle: 'shelves', title: 'Shelves', productIds: [products[1].id] },
    ],
    products,
  }
}
const nothing = (): Existing => ({ products: [], collectionHandles: new Set(), photoIds: new Set(), linkedProducts: 0 })

function deps(over: Partial<ImportDeps> = {}) {
  const out: string[] = []
  const shopify = catalog()
  const d: ImportDeps = {
    hostLabel: 'ep-copy-123',
    source: '.env.local',
    storeConnected: true,
    readShopify: vi.fn(async () => shopify),
    readExisting: vi.fn(async () => nothing()),
    headPhoto: vi.fn(async (photo) => ({ contentType: photo.format === 'PNG' ? 'image/png' : 'image/jpeg', bytes: 1_000_000 })),
    fetchPhoto: vi.fn(async (photo) => ({ contentType: photo.format === 'PNG' ? 'image/png' : 'image/jpeg', body: new Uint8Array(1234) })),
    upload: vi.fn(async (pathname: string) => ({ url: `https://store.example/${pathname}`, pathname })),
    insertAll: vi.fn(async (batch: ImportBatch) => ({
      collections: batch.collections.length,
      products: batch.products.length,
      variants: batch.products.reduce((n, p) => n + p.variants.length, 0),
      photos: batch.products.reduce((n, p) => n + p.photos.length, 0),
    })),
    log: (line) => out.push(line),
    ...over,
  }
  return { d, out, text: () => out.join('\n') }
}

const apply = ['--apply', '--host', 'ep-copy-123']

describe('planImport', () => {
  test('collections in the order listed, their products in theirs, then any in none; one line each', () => {
    const plan = planImport(catalog(), nothing())
    expect(plan.lines.map((l) => [l.handle, l.outcome, l.detail])).toEqual([
      ['invented-table', 'import', 'Color  2 variants  2 photos  2 tied  no dimensions drawing'],
      ['invented-shelf', 'import', 'Color  3 variants  4 photos  3 tied  dimensions: shelf_dimensions.png'],
      ['invented-lonely', 'import', 'no options  1 variant  0 photos  0 tied  no dimensions drawing'],
    ])
    expect(plan.lines.map((l) => l.row?.collection?.handle ?? null)).toEqual(['tables', 'shelves', null])
    expect(plan.problems).toEqual([])
    expect(plan.notes).toEqual(['invented-lonely is in no collection: imported with none.'])
    expect(plan.totals).toEqual([
      '2 collections: Tables 1, Shelves 1. 3 products, 6 variants, 6 photos, 1 dimensions drawing.',
      'To add: 3 products, 2 collections. Already imported: 0 products.',
    ])
  })

  test('a product already imported (by its Shopify id) is left whole; a collection already there is not added', () => {
    const plan = planImport(catalog(), { products: [{ handle: 'invented-table', shopifyId: 'gid://shopify/Product/101' }], collectionHandles: new Set(['tables']), photoIds: new Set(), linkedProducts: 0 })
    expect(plan.lines.map((l) => [l.handle, l.outcome, Boolean(l.row)])).toEqual([
      ['invented-table', 'already imported', false],
      ['invented-shelf', 'import', true],
      ['invented-lonely', 'import', true],
    ])
    expect(plan.collections.map((c) => c.handle)).toEqual(['shelves'])
    expect(plan.totals[1]).toBe('To add: 2 products, 1 collection. Already imported: 1 product.')
  })

  test('a handle taken by a product made here is a problem naming the handle', () => {
    const plan = planImport(catalog(), { products: [{ handle: 'invented-shelf', shopifyId: null }], collectionHandles: new Set(), photoIds: new Set(), linkedProducts: 0 })
    expect(plan.problems).toEqual(['invented-shelf: that handle is taken by a product that did not come from Shopify. Change one of the two handles first.'])
  })

  test('a product in two collections goes in the first, and the plan says so', () => {
    const shopify = catalog()
    shopify.collections[1].productIds.unshift(shopify.products[0].id)
    const plan = planImport(shopify, nothing())
    expect(plan.lines.map((l) => [l.handle, l.row?.collection?.handle])).toEqual([['invented-table', 'tables'], ['invented-shelf', 'shelves'], ['invented-lonely', undefined]])
    expect(plan.notes).toContain('invented-table is in two or more collections: Tables, Shelves. Imported into Tables.')
  })

  test("every photo on Shopify's CDN host, over https: one elsewhere stops the plan, naming the file and not the host", () => {
    const shopify = catalog()
    shopify.products[1].images[2] = { ...shopify.products[1].images[2], url: 'https://other.example.net/files/walnut_1.png?v=9', pngUrl: 'https://other.example.net/files/walnut_1.png?v=9' }
    expect(() => planImport(shopify, nothing())).toThrow("invented-shelf: the photo walnut_1.png is not at an https address on the photos' host. Nothing was written.")
    try {
      planImport(shopify, nothing())
    } catch (error) {
      expect(String(error)).not.toContain('other.example.net')
    }
    // The host is Shopify's, not whatever the answer's first image says: every photo moved to another host, the first is refused
    const moved = catalog()
    const elsewhere = (address: string) => address.replace('cdn.shopify.com', 'other.example.net')
    for (const p of moved.products) p.images = p.images.map((i) => ({ ...i, url: elsewhere(i.url), pngUrl: elsewhere(i.pngUrl), jpgUrl: elsewhere(i.jpgUrl) }))
    expect(() => planImport(moved, nothing())).toThrow("invented-table: the photo table_red.png is not at an https address on the photos' host. Nothing was written.")
    expect(SHOPIFY_PHOTO_HOST).toBe('cdn.shopify.com')
  })

  test('the collections it adds are the ones mapped: in NFC, and one the Collections dialog would refuse stops the plan', () => {
    const shopify = catalog()
    shopify.collections[0].title = 'Tables\u0301'
    expect(planImport(shopify, nothing()).collections[0].title).toBe('Table\u015b')
    shopify.collections[1].title = ' '
    expect(() => planImport(shopify, nothing())).toThrow(`${shopify.collections[1].handle}: the collection's title is blank. Nothing was written.`)
  })

  test("what Shopify's answer holds that the catalog cannot take stops the plan", () => {
    const shopify = catalog()
    shopify.products[0].variants[0].price.amount = '4.5e2'
    expect(() => planImport(shopify, nothing())).toThrow(RunnerError)
    expect(() => planImport(shopify, nothing())).toThrow('invented-table: the price "4.5e2" is not a plain amount. Nothing was written.')
  })
})

describe('runImport', () => {
  test('a dry run: the first line, one line a product, the totals, one HEAD a photo and the bytes; nothing fetched, uploaded or written', async () => {
    const { d, out, text } = deps()
    expect(await runImport([], d)).toBe(0)
    expect(out[0]).toBe('Database: ep-copy-123, from .env.local (the copy). Dry run, nothing will be written.')
    expect(text()).toMatch(/^invented-table +import +Color {2}2 variants {2}2 photos {2}2 tied {2}no dimensions drawing$/m)
    expect(text()).toMatch(/^2 collections: Tables 1, Shelves 1\. 3 products, 6 variants, 6 photos, 1 dimensions drawing\.$/m)
    expect(d.headPhoto).toHaveBeenCalledTimes(6)
    expect(text()).toMatch(/^Photos to copy: 6, 6,000,000 bytes \(6\.0 MB\): 5 image\/png, 1 image\/jpeg\.$/m)
    expect(out.at(-1)).toBe('Dry run: would add 3 products. Add --apply --host ep-copy-123 to write.')
    expect(d.fetchPhoto).not.toHaveBeenCalled()
    expect(d.upload).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
    // A photo's address is said by its file name only
    expect(text()).not.toContain('cdn.shopify.com')
  })

  test("a dry run says which photo the CDN would not hand over in its name's format, and ends without the apply's hint", async () => {
    const { d, text, out } = deps({ headPhoto: vi.fn(async () => ({ contentType: 'image/jpeg', bytes: 10 })) })
    expect(await runImport([], d)).toBe(1)
    expect(text()).toMatch(/^table_red\.png of invented-table: the CDN answers image\/jpeg, not image\/png\.$/m)
    expect(out.at(-1)).toBe('Dry run: 5 photos could not be read as their names say. An apply would stop.')
  })

  test('an apply with no photo store stops before anything is read, fetched or written', async () => {
    const { d, out } = deps({ storeConnected: false })
    expect(await runImport(apply, d)).toBe(1)
    expect(out).toEqual(['Database: ep-copy-123, from .env.local (the copy). APPLY: this run writes to it.', 'The photo store is not connected. Nothing was written.'])
    for (const call of [d.readShopify, d.readExisting, d.headPhoto, d.fetchPhoto, d.upload, d.insertAll]) expect(call).not.toHaveBeenCalled()
  })

  test('an apply copies each photo, one at a time, to its fixed pathname with the fetched type, then writes everything in one batch', async () => {
    const { d, out } = deps()
    expect(await runImport(apply, d)).toBe(0)
    expect(vi.mocked(d.upload).mock.calls.map(([pathname, body, type]) => [pathname, body.byteLength, type])).toEqual([
      [`catalog/shopify/invented-table/${catalog().products[0].images[0].id.split('/').pop()}-table_red.png`, 1234, 'image/png'],
      [expect.stringMatching(/^catalog\/shopify\/invented-table\/\d+-table_blue\.jpg$/), 1234, 'image/jpeg'],
      ...['birch_1.png', 'oak_1.png', 'walnut_1.png', 'shelf_dimensions.png'].map((f) => [expect.stringMatching(new RegExp(`^catalog/shopify/invented-shelf/\\d+-${f}$`)), 1234, 'image/png']),
    ])
    expect(d.headPhoto).not.toHaveBeenCalled()
    expect(d.insertAll).toHaveBeenCalledTimes(1)
    const [batch] = vi.mocked(d.insertAll).mock.calls[0]
    expect(batch.collections.map((c) => c.handle)).toEqual(['tables', 'shelves'])
    expect(batch.products.map((p) => p.product.handle)).toEqual(['invented-table', 'invented-shelf', 'invented-lonely'])
    expect(batch.products[0].photos[0]).toMatchObject({ fileName: 'table_red.png', stored: { url: expect.stringContaining('table_red.png'), contentType: 'image/png', bytes: 1234 } })
    expect(out).toContain('Copied invented-table: 2 photos, 2,468 bytes.')
    expect(out.at(-1)).toBe('Added 2 collections, 3 products, 6 variants, 6 photos.')
  })

  test('a photo that cannot be fetched, comes back in another format, or that the store refuses stops the run before any row is written', async () => {
    for (const over of [
      { fetchPhoto: vi.fn(async () => { throw Object.assign(new Error(`could not reach ${STORE}`), { code: 'ENOTFOUND' }) }) },
      { fetchPhoto: vi.fn(async () => ({ contentType: 'image/jpeg', body: new Uint8Array(1) })) },
      { upload: vi.fn(async () => { throw new Error('refused') }) },
    ] satisfies Partial<ImportDeps>[]) {
      const { d, text, out } = deps(over)
      expect(await runImport(apply, d)).toBe(1)
      expect(d.insertAll).not.toHaveBeenCalled()
      expect(text()).toMatch(/^table_red\.png of invented-table could not be copied: /m)
      expect(out.at(-1)).toBe('Nothing was written. The files copied so far stay in the store, where the next run puts the same ones.')
      expect(text()).not.toContain(STORE)
    }
  })

  test('a handle taken by a product made here stops the run before any upload, naming the handle', async () => {
    const { d, out } = deps({ readExisting: vi.fn(async () => ({ products: [{ handle: 'invented-shelf', shopifyId: null }], collectionHandles: new Set<string>(), photoIds: new Set<string>(), linkedProducts: 0 })) })
    expect(await runImport(apply, d)).toBe(1)
    expect(out.slice(-2)).toEqual(['invented-shelf: that handle is taken by a product that did not come from Shopify. Change one of the two handles first.', 'Nothing was written.'])
    expect(d.fetchPhoto).not.toHaveBeenCalled()
    expect(d.upload).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
  })

  test('a second run uploads nothing, writes nothing and says so last', async () => {
    const all = catalog().products
    const existing: Existing = {
      products: all.map((p) => ({ handle: p.handle, shopifyId: p.id })),
      collectionHandles: new Set(['tables', 'shelves']),
      photoIds: new Set(all.flatMap((p) => p.images.map((i) => i.id))),
      linkedProducts: 0,
    }
    const { d, out } = deps({ readExisting: vi.fn(async () => existing) })
    expect(await runImport(apply, d)).toBe(0)
    expect(d.fetchPhoto).not.toHaveBeenCalled()
    expect(d.upload).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
    expect(out.at(-1)).toBe('Nothing to add: every product is already imported. Nothing was added.')
    const dry = deps({ readExisting: vi.fn(async () => existing) })
    expect(await runImport([], dry.d)).toBe(0)
    expect(dry.d.headPhoto).not.toHaveBeenCalled()
    expect(dry.out.at(-1)).toBe('Dry run: nothing left to add.')
  })

  test('a photo whose row is already there is not copied again', async () => {
    const photo = catalog().products[0].images[0].id
    const { d } = deps({ readExisting: vi.fn(async () => ({ products: [], collectionHandles: new Set<string>(), photoIds: new Set([photo]), linkedProducts: 0 })) })
    expect(await runImport(apply, d)).toBe(0)
    expect(d.upload).toHaveBeenCalledTimes(5)
    expect(vi.mocked(d.insertAll).mock.calls[0][0].products[0].photos.map((p) => p.fileName)).toEqual(['table_blue.jpg'])
  })

  test('a batch the database refuses says so and that nothing, or all of it, landed', async () => {
    const { d, out } = deps({ insertAll: vi.fn(async () => { throw Object.assign(new Error('duplicate'), { code: '23505' }) }) })
    expect(await runImport(apply, d)).toBe(1)
    expect(out.slice(-3)).toEqual([
      'The batch failed (23505)',
      'The batch is one transaction, so most likely nothing was added. But if the database committed and its answer was lost, all of it was.',
      'Next: run the same command without --apply. "already imported" shows what landed. Then --apply again adds only what is missing.',
    ])
  })

  test('the flags: a usage line for anything unknown, --production only from the environment, --apply only with its --host', async () => {
    await expect(runImport(['--force'], deps().d)).rejects.toThrow('Usage: npx tsx scripts/import-shopify.ts [--production] [--link] [--apply --host <label>]')
    await expect(runImport(['--production'], deps().d)).rejects.toThrow(/--production, but DATABASE_URL came from \.env\.local/)
    await expect(runImport(['--apply'], deps().d)).rejects.toThrow(/--apply needs --host <label>/)
    await expect(runImport(['--apply', '--host', 'ep-other'], deps().d)).rejects.toThrow(/--host ep-other is not this database/)
    const { d, out } = deps({ source: 'environment' })
    expect(await runImport([], d)).toBe(0)
    expect(out[1]).toMatch(/^Caution: this run is not reading \.env\.local/)
    expect(d.readShopify).toHaveBeenCalled()
  })
})

describe('runImport --link: a preview whose photos stay on the CDN', () => {
  const link = ['--link']
  const linkApply = ['--link', '--apply', '--host', 'ep-copy-123']
  const headLink = vi.fn(async (photo: NewImportPhoto) => ({ contentType: photo.fileName.endsWith('.jpg') ? 'image/jpeg' : 'image/png', bytes: 2000 }))

  test('a dry run says it is a preview, HEADs each light address, needs no store and fetches, puts and writes nothing', async () => {
    const { d, out, text } = deps({ storeConnected: false, headPhoto: vi.fn(headLink) })
    expect(await runImport(link, d)).toBe(0)
    expect(out.slice(0, 2)).toEqual([
      'Database: ep-copy-123, from .env.local (the copy). Dry run, nothing will be written.',
      'Photos are linked to Shopify, not copied. This is a preview.',
    ])
    expect(text()).toMatch(/^2 collections: Tables 1, Shelves 1\. 3 products, 6 variants, 6 photos, 1 dimensions drawing\.$/m)
    const asked = vi.mocked(d.headPhoto).mock.calls.map(([photo]) => photo.source)
    expect(asked).toHaveLength(6)
    expect(asked.every((address) => address.endsWith('?v=9&width=1600'))).toBe(true)
    expect(text()).toMatch(/^Photos to link: 6, 12,000 bytes \(0\.0 MB\): 5 image\/png, 1 image\/jpeg\.$/m)
    expect(out.at(-1)).toBe('Dry run: would add 3 products. Add --apply --host ep-copy-123 to write, and keep --link.')
    for (const call of [d.fetchPhoto, d.upload, d.insertAll]) expect(call).not.toHaveBeenCalled()
    expect(text()).not.toContain('cdn.shopify.com')
  })

  test('an apply with no store writes every row in one batch, each photo pointing at its light CDN address with the HEAD type and size and its own pathname', async () => {
    const { d, out, text } = deps({ storeConnected: false, headPhoto: vi.fn(headLink) })
    expect(await runImport(linkApply, d)).toBe(0)
    expect(d.fetchPhoto).not.toHaveBeenCalled()
    expect(d.upload).not.toHaveBeenCalled()
    const [batch] = vi.mocked(d.insertAll).mock.calls[0]
    const table = batch.products[0]
    expect(table.photos.map((p) => p.stored)).toEqual([
      { url: `${CDN}/table_red.png?v=9&width=1600`, pathname: table.photos[0].pathname, contentType: 'image/png', bytes: 2000 },
      { url: `${CDN}/table_blue.jpg?v=9&width=1600`, pathname: table.photos[1].pathname, contentType: 'image/jpeg', bytes: 2000 },
    ])
    expect(table.photos[0].pathname).toMatch(/^catalog\/shopify\/invented-table\/\d+-table_red\.png$/)
    expect(table.photos.map((p) => [p.width, p.height, p.variantShopifyId !== null])).toEqual([[800, 600, true], [800, 600, true]])
    expect(batch.products[1].photos.map((p) => p.isDimensions)).toEqual([false, false, false, true])
    expect(out).toContain('Linked invented-table: 2 photos.')
    expect(out.at(-1)).toBe('Added 2 collections, 3 products, 6 variants, 6 photos.')
    expect(text()).not.toContain('cdn.shopify.com')
  })

  test('a linked address the CDN does not answer with a photo stops the apply before any row', async () => {
    const { d, out } = deps({ storeConnected: false, headPhoto: vi.fn(async () => ({ contentType: 'text/html', bytes: 10 })) })
    expect(await runImport(linkApply, d)).toBe(1)
    expect(out.slice(-2)).toEqual(['table_red.png of invented-table could not be linked: the CDN answered text/html, not a photo.', 'Nothing was written.'])
    expect(d.insertAll).not.toHaveBeenCalled()
  })

  test('--link with --production is refused before anything is read', async () => {
    const { d } = deps({ source: 'environment' })
    await expect(runImport(['--link', '--production'], d)).rejects.toThrow('Linked photos are for the copy only. Production holds its own files.')
    await expect(runImport(['--link', '--production', '--apply', '--host', 'ep-copy-123'], d)).rejects.toThrow('Linked photos are for the copy only.')
    expect(d.readShopify).not.toHaveBeenCalled()
    expect(d.readExisting).not.toHaveBeenCalled()
  })

  test("--link with a DATABASE_URL from the command's environment is refused before anything is read, --production or not", async () => {
    for (const args of [['--link'], ['--link', '--apply', '--host', 'ep-copy-123']]) {
      const { d, out } = deps({ source: 'environment', storeConnected: false })
      await expect(runImport(args, d)).rejects.toThrow('Linked photos are for the copy only. Production holds its own files.')
      for (const call of [d.readShopify, d.readExisting, d.headPhoto, d.insertAll]) expect(call).not.toHaveBeenCalled()
      expect(out.join('\n')).not.toMatch(/Caution/)
    }
  })

  test('a real run that finds products imported as links stops in the plan, before any fetch; a preview run does not', async () => {
    const linked = (): Existing => ({ ...nothing(), linkedProducts: 2 })
    for (const args of [[], apply]) {
      const { d, out } = deps({ readExisting: vi.fn(async () => linked()) })
      expect(await runImport(args, d)).toBe(1)
      expect(out.slice(-2)).toEqual(['2 products were imported as links. Remove them first: see the undo in the products skill.', 'Nothing was written.'])
      for (const call of [d.headPhoto, d.fetchPhoto, d.upload, d.insertAll]) expect(call).not.toHaveBeenCalled()
    }
    const preview = deps({ storeConnected: false, headPhoto: vi.fn(headLink), readExisting: vi.fn(async () => linked()) })
    expect(await runImport(link, preview.d)).toBe(0)
  })
})

describe('the photo fetch', () => {
  const photo = (): NewImportPhoto => mapShopifyProduct(table(), null, SHOPIFY_PHOTO_HOST).photos[0]
  /** A body that never ends: the read must stop at the cap and let go of it. */
  function endless() {
    let sent = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1024 * 1024
        controller.enqueue(new Uint8Array(1024 * 1024))
      },
      cancel() {
        cancelled = true
      },
    })
    return { stream, sent: () => sent, cancelled: () => cancelled }
  }
  const answer = (body: BodyInit | null, headers: Record<string, string>) => vi.fn(async () => new Response(body, { status: 200, headers })) as unknown as typeof fetch

  test('asks with no redirect followed, a 30-second limit and the Accept of its named type', async () => {
    const fetcher = answer(new Uint8Array(3), { 'content-type': 'image/png', 'content-length': '3' })
    expect(await fetchPhoto(photo(), fetcher)).toEqual({ contentType: 'image/png', body: new Uint8Array(3) })
    expect(await headPhoto(photo(), fetcher)).toEqual({ contentType: 'image/png', bytes: 3 })
    for (const [address, init] of vi.mocked(fetcher).mock.calls) {
      expect(address).toBe(photo().source)
      expect(init).toMatchObject({ redirect: 'error', headers: { accept: 'image/png' } })
      expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal)
    }
  })

  test('a size over the cap, said by the answer, is refused before any byte is read', async () => {
    const body = endless()
    const fetcher = answer(body.stream, { 'content-type': 'image/png', 'content-length': String(MAX_PHOTO_BYTES + 1) })
    await expect(fetchPhoto(photo(), fetcher)).rejects.toThrow('the CDN answered more than 25 MB')
    await expect(headPhoto(photo(), answer(null, { 'content-type': 'image/png', 'content-length': String(MAX_PHOTO_BYTES + 1) }))).rejects.toThrow('the CDN answered more than 25 MB')
  })

  test.each([
    ['no size given', {}],
    ['a size that lies', { 'content-length': '10' }],
  ])('a body past the cap with %s stops being read at the cap', async (_, headers) => {
    const body = endless()
    await expect(fetchPhoto(photo(), answer(body.stream, { 'content-type': 'image/png', ...headers }))).rejects.toThrow('the CDN answered more than 25 MB')
    expect(body.sent()).toBeLessThanOrEqual(MAX_PHOTO_BYTES + 3 * 1024 * 1024)
    expect(body.cancelled()).toBe(true)
  })

  test('a redirect, refused by the fetch itself, is a failure of that photo', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('unexpected redirect'), { code: 'ERR_REDIRECT' }) })
    }) as unknown as typeof fetch
    await expect(fetchPhoto(photo(), fetcher)).rejects.toThrow('fetch failed')
  })
})

describe('readStorefront', () => {
  /** A stood-in fetch answering the Storefront query with the given pages, recording what was asked. */
  function storefront(pages: unknown[]) {
    const asked: { url: string; init: RequestInit }[] = []
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      asked.push({ url, init })
      return new Response(JSON.stringify(pages[asked.length - 1]), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    return { fetcher: fetcher as unknown as typeof fetch, asked }
  }
  const node = (id: string, handle: string) => ({
    id, handle, title: handle, description: '', productType: '', tags: ['a'],
    options: [{ name: 'Title', values: ['Default Title'] }],
    size: { value: '1 ft' }, multisize: null,
    variants: { pageInfo: { hasNextPage: false }, nodes: [{ id: `${id}-v`, selectedOptions: [], price: { amount: '1.0' }, availableForSale: true, weight: 1, weightUnit: 'POUNDS', image: null }] },
    images: { pageInfo: { hasNextPage: false }, nodes: [] },
  })

  test('one query, at the pinned version, with the token in its header; paged by cursor; the metafields as plain text', async () => {
    const { fetcher, asked } = storefront([
      {
        data: {
          products: { pageInfo: { hasNextPage: true, endCursor: 'p1' }, nodes: [node('gid://shopify/Product/1', 'one')] },
          collections: { pageInfo: { hasNextPage: false, endCursor: 'c1' }, nodes: [{ handle: 'all', title: 'All', products: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'gid://shopify/Product/1' }] } }] },
        },
      },
      { data: { products: { pageInfo: { hasNextPage: false, endCursor: 'p2' }, nodes: [node('gid://shopify/Product/2', 'two')] } } },
    ])
    const result = await readStorefront(STORE, 'invented-token', fetcher)
    expect(asked.map((a) => a.url)).toEqual([`https://${STORE}/api/2026-01/graphql.json`, `https://${STORE}/api/2026-01/graphql.json`])
    expect((asked[0].init.headers as Record<string, string>)['X-Shopify-Storefront-Access-Token']).toBe('invented-token')
    expect(asked[0].init.signal).toBeInstanceOf(AbortSignal)
    const bodies = asked.map((a) => JSON.parse(String(a.init.body)))
    expect(bodies[0].query).toContain('url(transform: { preferredContentType: PNG })')
    expect(bodies[0].query).toContain('metafield(namespace: "custom", key: "multisize")')
    expect(bodies.map((b) => b.variables)).toEqual([
      { products: null, collections: null, withProducts: true, withCollections: true },
      { products: 'p1', collections: 'c1', withProducts: true, withCollections: false },
    ])
    expect(result.collections).toEqual([{ handle: 'all', title: 'All', productIds: ['gid://shopify/Product/1'] }])
    expect(result.products.map((p) => [p.handle, p.size, p.multisize, p.variants.length, p.images.length])).toEqual([['one', '1 ft', null, 1, 0], ['two', '1 ft', null, 1, 0]])
  })

  test("Shopify's errors are said without the store's address; more than one page of variants is refused", async () => {
    const failing = storefront([{ errors: [{ message: `Access denied for ${STORE}` }] }])
    await expect(readStorefront(STORE, 'invented-token', failing.fetcher)).rejects.toThrow('Shopify refused the query: Access denied for <store>')
    const many = node('gid://shopify/Product/1', 'many')
    many.variants.pageInfo.hasNextPage = true
    const paged = storefront([{ data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [many] }, collections: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }])
    await expect(readStorefront(STORE, 'invented-token', paged.fetcher)).rejects.toThrow('many: more than 250 variants or photos. The import reads one page of each.')
  })

  test('no store or token given: refused before anything is asked, naming the two variables', async () => {
    const { fetcher } = storefront([])
    await expect(readStorefront(undefined, 't', fetcher)).rejects.toThrow(/NEXT_PUBLIC_SHOPIFY_DOMAIN and NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN/)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
