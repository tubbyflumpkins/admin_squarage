import { expect, test } from '@playwright/test'
import type { ShopifyImage, ShopifyProduct, ShopifyVariant } from '@/catalog/shopifyImport'
import { planImport, runImport, type ImportBatch, type ImportDeps, type StorefrontCatalog } from '../../scripts/importShopify'
import { importDatabaseDeps, insertCatalog, readExisting } from '../../scripts/importShopifyDatabase'
import { deleteCollectionsNamed, deleteProductsNamed, e2eDatabase as database, e2eDatabaseAddress } from './database'

// The Shopify import's own --apply path, run for real against the tests' database (e2eDatabase checks the host
// as the rest of the run does). No browser. Shopify's answer, the photo fetch and the photo store are stood in:
// no test calls Shopify, its CDN or the store. Every row is invented: products and collections titled
// "E2E catalog: import …", handles starting "e2e-catalog-import-", Shopify ids "gid://shopify/…/e2e-…". They are
// removed before the first test and after each, pass or fail, with the catalog spec's own clean-up.
const PREFIX = 'E2E catalog: '
const HANDLE = 'e2e-catalog-import-'
async function cleanUp() {
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, 'e2e-catalog-')
}
test.beforeAll(cleanUp)
test.afterEach(cleanUp)

// Shopify's shared CDN host (every store's, the one the import takes photos from), with an invented path
const CDN = 'https://cdn.shopify.com/invented/files'
function image(id: string, file: string, alt: string | null = null): ShopifyImage {
  const url = `${CDN}/${file}?v=1`
  return { id: `gid://shopify/ProductImage/e2e-${id}`, url, pngUrl: url, jpgUrl: url, altText: alt, width: 800, height: 600 }
}
function variant(id: string, values: [string, string][], amount: string, imageId: string | null): ShopifyVariant {
  return {
    id: `gid://shopify/ProductVariant/e2e-${id}`,
    selectedOptions: values.map(([name, value]) => ({ name, value })),
    price: { amount },
    availableForSale: id !== 'shelf-walnut',
    weight: 50,
    weightUnit: 'POUNDS',
    image: imageId ? { id: imageId } : null,
  }
}

/** Two invented products: a table in an invented collection, one photo a colour; a shelf in none, every variant pointing at photo 0, and a dimensions drawing. */
function shopify(): StorefrontCatalog {
  const tablePhotos = [image('t1', 'table_red.png', `${PREFIX}import red`), image('t2', 'table_blue.jpg')]
  const shelfPhotos = [image('s1', 'birch_1.png'), image('s2', 'oak_1.png'), image('s3', 'walnut_1.png'), image('s4', 'shelf_dimensions.png')]
  const products: ShopifyProduct[] = [
    {
      id: 'gid://shopify/Product/e2e-table', handle: `${HANDLE}table`, title: `${PREFIX}import Table`, description: 'Plain text.', productType: 'End Table',
      tags: ['furniture', 'tiled'], size: '1 x 2 x 1 ft', multisize: null,
      options: [{ name: 'Color', values: ['Red', 'Blue'] }],
      variants: [variant('table-red', [['Color', 'Red']], '500.0', tablePhotos[0].id), variant('table-blue', [['Color', 'Blue']], '1850.0', tablePhotos[1].id)],
      images: tablePhotos,
    },
    {
      id: 'gid://shopify/Product/e2e-shelf', handle: `${HANDLE}shelf`, title: `${PREFIX}import Shelf`, description: '', productType: '', tags: [], size: null, multisize: 'Small\nLarge',
      options: [{ name: 'Color', values: ['Birch', 'Oak', 'Walnut'] }],
      variants: ['Birch', 'Oak', 'Walnut'].map((w) => variant(`shelf-${w.toLowerCase()}`, [['Color', w]], '450.0', shelfPhotos[0].id)),
      images: shelfPhotos,
    },
  ]
  return { collections: [{ handle: `${HANDLE}tables`, title: `${PREFIX}import Tables`, productIds: [products[0].id] }], products }
}

/** The script's run with its real database calls and everything outside stood in; its lines kept. */
async function run(args: string[], over: Partial<ImportDeps> = {}) {
  const lines: string[] = []
  const upload = recorder<Parameters<ImportDeps['upload']>, { url: string; pathname: string }>(async (pathname) => ({ url: `https://store.example/${pathname}`, pathname }))
  const deps: ImportDeps = {
    ...importDatabaseDeps(e2eDatabaseAddress()),
    source: '.env.local',
    storeConnected: true,
    readShopify: async () => shopify(),
    headPhoto: async () => ({ contentType: 'image/png', bytes: 1 }),
    fetchPhoto: async (photo) => ({ contentType: photo.format === 'PNG' ? 'image/png' : 'image/jpeg', body: new Uint8Array(photo.fileName.length) }),
    upload: upload.fn,
    log: (line) => lines.push(line),
    ...over,
  }
  const code = await runImport(args, deps)
  return { code, out: lines.join('\n'), uploads: upload.calls }
}
/** A stand-in that records its calls. */
function recorder<A extends unknown[], R>(body: (...args: A) => Promise<R>) {
  const calls: A[] = []
  return { calls, fn: async (...args: A) => (calls.push(args), body(...args)) }
}
const apply = () => run(['--apply', '--host', importDatabaseDeps(e2eDatabaseAddress()).hostLabel])

const products = () => database()`
  select p.id, p.handle, p.title, p.description, p.size_text, p.product_type, p.tags, p.option_names, p.design_id, p.on_website, p.position, p.shopify_id, c.handle as collection
  from catalog_products p left join catalog_collections c on c.id = p.collection_id
  where left(p.handle, ${HANDLE.length}) = ${HANDLE} order by p.position`
const variantsOf = (productId: string) => database()`
  select id, position, option_values as values, price_cents as cents, weight_lb as lb, for_sale, shopify_id from catalog_variants where product_id = ${productId} order by position`
const photosOf = (productId: string) => database()`
  select ph.position, ph.url, ph.pathname, ph.alt, ph.width, ph.height, ph.content_type as type, ph.bytes, ph.is_dimensions as drawing, v.shopify_id as variant, ph.shopify_id
  from catalog_photos ph left join catalog_variants v on v.id = ph.variant_id where ph.product_id = ${productId} order by ph.position`
async function counts() {
  const [row] = await database()`
    select (select count(*)::int from catalog_collections where left(handle, ${HANDLE.length}) = ${HANDLE}) as collections,
      (select count(*)::int from catalog_products where left(handle, ${HANDLE.length}) = ${HANDLE}) as products,
      (select count(*)::int from catalog_variants where left(shopify_id, 32) = 'gid://shopify/ProductVariant/e2e') as variants,
      (select count(*)::int from catalog_photos where left(shopify_id, 31) = 'gid://shopify/ProductImage/e2e-') as photos`
  return row
}
const NOTHING = { collections: 0, products: 0, variants: 0, photos: 0 }

test('--apply writes both products with their variants and photos, each photo at its fixed pathname; again uploads and adds nothing', async () => {
  const [{ last }] = await database()`select coalesce(max(position), -1)::int as last from catalog_products`
  const first = await apply()
  expect(first.code, first.out).toBe(0)
  expect(first.out).toMatch(/^e2e-catalog-import-table +import +Color {2}2 variants {2}2 photos {2}2 tied {2}no dimensions drawing$/m)
  expect(first.out).toMatch(/^e2e-catalog-import-shelf +import +Color {2}3 variants {2}4 photos {2}3 tied {2}dimensions: shelf_dimensions\.png$/m)
  expect(first.out).toMatch(/^e2e-catalog-import-shelf is in no collection: imported with none\.$/m)
  expect(first.out).toMatch(/Added 1 collection, 2 products, 5 variants, 6 photos\.$/)
  expect(first.uploads.map(([pathname, , type]) => [pathname, type])).toEqual([
    [`catalog/shopify/${HANDLE}table/e2e-t1-table_red.png`, 'image/png'],
    [`catalog/shopify/${HANDLE}table/e2e-t2-table_blue.jpg`, 'image/jpeg'],
    [`catalog/shopify/${HANDLE}shelf/e2e-s1-birch_1.png`, 'image/png'],
    [`catalog/shopify/${HANDLE}shelf/e2e-s2-oak_1.png`, 'image/png'],
    [`catalog/shopify/${HANDLE}shelf/e2e-s3-walnut_1.png`, 'image/png'],
    [`catalog/shopify/${HANDLE}shelf/e2e-s4-shelf_dimensions.png`, 'image/png'],
  ])

  const [table, shelf] = await products()
  expect(table).toMatchObject({
    handle: `${HANDLE}table`, title: `${PREFIX}import Table`, description: 'Plain text.', size_text: '1 x 2 x 1 ft', product_type: 'End Table', tags: ['furniture', 'tiled'],
    option_names: ['Color'], design_id: null, on_website: true, position: last + 1, shopify_id: 'gid://shopify/Product/e2e-table', collection: `${HANDLE}tables`,
  })
  expect(shelf).toMatchObject({ size_text: 'Small\nLarge', product_type: '', tags: [], position: last + 2, collection: null, on_website: true })
  expect((await variantsOf(table.id)).map((v) => [v.position, v.values, v.cents, v.lb, v.for_sale])).toEqual([[0, ['Red'], 50000, 50, true], [1, ['Blue'], 185000, 50, true]])
  expect((await variantsOf(shelf.id)).map((v) => [v.values, v.cents, v.for_sale])).toEqual([[['Birch'], 45000, true], [['Oak'], 45000, true], [['Walnut'], 45000, false]])
  expect(await photosOf(table.id)).toEqual([
    {
      position: 0, url: `https://store.example/catalog/shopify/${HANDLE}table/e2e-t1-table_red.png`, pathname: `catalog/shopify/${HANDLE}table/e2e-t1-table_red.png`, alt: `${PREFIX}import red`,
      width: 800, height: 600, type: 'image/png', bytes: 'table_red.png'.length, drawing: false, variant: 'gid://shopify/ProductVariant/e2e-table-red', shopify_id: 'gid://shopify/ProductImage/e2e-t1',
    },
    expect.objectContaining({ position: 1, type: 'image/jpeg', alt: '', variant: 'gid://shopify/ProductVariant/e2e-table-blue' }),
  ])
  expect((await photosOf(shelf.id)).map((p) => [p.position, p.variant, p.drawing])).toEqual([
    [0, 'gid://shopify/ProductVariant/e2e-shelf-birch', false],
    [1, 'gid://shopify/ProductVariant/e2e-shelf-oak', false],
    [2, 'gid://shopify/ProductVariant/e2e-shelf-walnut', false],
    [3, null, true],
  ])

  const before = await counts()
  expect(before).toEqual({ collections: 1, products: 2, variants: 5, photos: 6 })
  const again = await apply()
  expect(again.code, again.out).toBe(0)
  expect(again.uploads).toEqual([])
  expect(again.out.split('\n').at(-1)).toBe('Nothing to add: every product is already imported. Nothing was added.')
  expect(await counts()).toEqual(before)
})

test('a batch whose last row the database refuses writes nothing: no collection, product, variant or photo', async () => {
  const plan = planImport(shopify(), await readExisting(database()))
  const rows = plan.lines.flatMap((line) => (line.row ? [line.row] : []))
  expect(rows).toHaveLength(2)
  const stored = (bytes: number) => ({ url: 'https://store.example/x', pathname: 'x', contentType: 'image/png', bytes })
  const batch: ImportBatch = {
    collections: plan.collections,
    products: rows.map((row, r) => ({
      ...row,
      // Past the script's own checks: the last photo with a size the table refuses, so only the database stops it
      photos: row.photos.map((photo, i) => ({ ...photo, stored: stored(r === rows.length - 1 && i === row.photos.length - 1 ? -1 : 10) })),
    })),
  }
  // The database's own refusal (23514, the bytes check): every statement before it ran and was rolled back
  await expect(insertCatalog(database(), batch)).rejects.toMatchObject({ code: '23514' })
  expect(await counts()).toEqual(NOTHING)
})

test('a handle taken by a product made here stops the run before any photo is fetched or uploaded, and nothing is written', async () => {
  const id = crypto.randomUUID()
  await database()`insert into catalog_products (id, handle, title) values (${id}, ${`${HANDLE}shelf`}, ${`${PREFIX}import made here`})`
  let fetched = 0
  const result = await run(['--apply', '--host', importDatabaseDeps(e2eDatabaseAddress()).hostLabel], {
    fetchPhoto: async () => {
      fetched++
      return { contentType: 'image/png', body: new Uint8Array(1) }
    },
  })
  expect(result.code).toBe(1)
  expect(result.out).toMatch(/^e2e-catalog-import-shelf: that handle is taken by a product that did not come from Shopify\. Change one of the two handles first\.\nNothing was written\.$/m)
  expect(fetched).toBe(0)
  expect(result.uploads).toEqual([])
  // Only the hand-made row: nothing of the import
  expect(await counts()).toEqual({ ...NOTHING, products: 1 })
  expect(await database()`select shopify_id from catalog_products where id = ${id}`).toEqual([{ shopify_id: null }])
})

test('--link writes the same rows with each photo left on the CDN at a light width, no store and no upload; a real run then stops until they are removed', async () => {
  const label = importDatabaseDeps(e2eDatabaseAddress()).hostLabel
  const heads: string[] = []
  const linked = await run(['--link', '--apply', '--host', label], {
    storeConnected: false,
    headPhoto: async (photo) => (heads.push(photo.source), { contentType: 'image/jpeg', bytes: 4321 }),
    fetchPhoto: async () => {
      throw new Error('a preview fetches no photo')
    },
  })
  expect(linked.code, linked.out).toBe(0)
  expect(linked.out).toMatch(/^Photos are linked to Shopify, not copied\. This is a preview\.$/m)
  expect(linked.out).toMatch(/Added 1 collection, 2 products, 5 variants, 6 photos\.$/)
  expect(linked.uploads).toEqual([])
  expect(heads).toHaveLength(6)

  const [table, shelf] = await products()
  expect(table).toMatchObject({ handle: `${HANDLE}table`, on_website: true, collection: `${HANDLE}tables` })
  expect(await photosOf(table.id)).toEqual([
    {
      position: 0, url: `${CDN}/table_red.png?v=1&width=1600`, pathname: `catalog/shopify/${HANDLE}table/e2e-t1-table_red.png`, alt: `${PREFIX}import red`,
      width: 800, height: 600, type: 'image/jpeg', bytes: 4321, drawing: false, variant: 'gid://shopify/ProductVariant/e2e-table-red', shopify_id: 'gid://shopify/ProductImage/e2e-t1',
    },
    expect.objectContaining({ position: 1, url: `${CDN}/table_blue.jpg?v=1&width=1600`, pathname: `catalog/shopify/${HANDLE}table/e2e-t2-table_blue.jpg`, variant: 'gid://shopify/ProductVariant/e2e-table-blue' }),
  ])
  expect((await photosOf(shelf.id)).map((p) => [p.url, p.variant, p.drawing])).toEqual([
    [`${CDN}/birch_1.png?v=1&width=1600`, 'gid://shopify/ProductVariant/e2e-shelf-birch', false],
    [`${CDN}/oak_1.png?v=1&width=1600`, 'gid://shopify/ProductVariant/e2e-shelf-oak', false],
    [`${CDN}/walnut_1.png?v=1&width=1600`, 'gid://shopify/ProductVariant/e2e-shelf-walnut', false],
    [`${CDN}/shelf_dimensions.png?v=1&width=1600`, null, true],
  ])
  expect(await counts()).toEqual({ collections: 1, products: 2, variants: 5, photos: 6 })

  // A real run, dry or applied, stops in the plan while the preview is here: nothing fetched, put or added
  for (const args of [[], ['--apply', '--host', label]]) {
    const real = await run(args)
    expect(real.code, real.out).toBe(1)
    expect(real.out.split('\n').slice(-2)).toEqual(['2 products were imported as links. Remove them first: see the undo in the products skill.', 'Nothing was written.'])
    expect(real.uploads).toEqual([])
  }
  expect(await counts()).toEqual({ collections: 1, products: 2, variants: 5, photos: 6 })
})
