import { buildFeed, photoAddress, type FeedRows, type FeedSettings } from './feed'

const manifest = {
  'catalog/shopify/a/1-one.png': { path: '/photo-backup/catalog/shopify/a/1-one.png.jpg', width: 800, height: 1000, bytes: 10 },
  'catalog/shopify/a/2-dim.png': { path: '/photo-backup/catalog/shopify/a/2-dim.png.png', width: 600, height: 500, bytes: 10 },
}
const settings: FeedSettings = { origin: 'https://admin.test', backup: true, manifest, now: new Date('2026-12-16T10:00:00Z') }

const T = new Date('2026-11-01T00:00:00Z')
const rows: FeedRows = {
  collections: [
    { id: 'c1', handle: 'warped', title: 'Warped' },
    { id: 'c2', handle: 'empty', title: 'Empty' },
  ],
  products: [
    { id: 'p1', handle: 'shelf', title: 'Shelf', description: 'd', productType: 'Shelf', tags: ['a'], sizeText: 'S', optionNames: ['Color', 'Size'], collectionId: 'c1', createdAt: T, updatedAt: T },
    { id: 'p2', handle: 'plain', title: 'Plain', description: '', productType: '', tags: [], sizeText: '', optionNames: [], collectionId: null, createdAt: T, updatedAt: T },
    { id: 'p3', handle: 'novariant', title: 'No variant', description: '', productType: '', tags: [], sizeText: '', optionNames: [], collectionId: 'c1', createdAt: T, updatedAt: T },
  ],
  variants: [
    { id: 'v1', productId: 'p1', optionValues: ['Birch', 'Small'], priceCents: 100, forSale: true },
    { id: 'v2', productId: 'p1', optionValues: ['Birch', 'Large'], priceCents: 200, forSale: false },
    { id: 'v3', productId: 'p1', optionValues: ['Oak', 'Small'], priceCents: 300, forSale: false },
    { id: 'v4', productId: 'p2', optionValues: [], priceCents: 500, forSale: false },
  ],
  photos: [
    { id: 'f1', productId: 'p1', url: 'https://store.test/x/1-one.png', pathname: 'catalog/shopify/a/1-one.png', alt: '', width: 1080, height: 1350, isDimensions: false, variantId: 'v1', optionValues: ['Birch', 'Small'] },
    { id: 'f2', productId: 'p1', url: 'https://store.test/x/2-dim.png', pathname: 'catalog/shopify/a/2-dim.png', alt: 'Sizes', width: 1200, height: 1000, isDimensions: true, variantId: 'v1', optionValues: [] },
    { id: 'f3', productId: 'p1', url: 'https://store.test/x/uploaded.jpg', pathname: 'catalog/uploaded.jpg', alt: '', width: 700, height: 700, isDimensions: false, variantId: null, optionValues: [] },
  ],
}

test('a photo is admin\'s own copy, built from its id, with the copy\'s size, while the backup is on', () => {
  expect(photoAddress(rows.photos[0], settings)).toEqual({ src: 'https://admin.test/api/store/photo/f1', width: 800, height: 1000 })
})

test('a photo the manifest lacks, or any photo with the backup off, is the stored address and the row\'s size', () => {
  expect(photoAddress(rows.photos[2], settings)).toEqual({ src: 'https://store.test/x/uploaded.jpg', width: 700, height: 700 })
  expect(photoAddress(rows.photos[0], { ...settings, backup: false })).toEqual({ src: 'https://store.test/x/1-one.png', width: 1080, height: 1350 })
})

test('a manifest entry that is not a backup path is ignored', () => {
  const bad = { 'p': { path: '/elsewhere/x.jpg', width: 1, height: 1, bytes: 1 } }
  expect(photoAddress({ id: 'z', url: 'https://s.test/z', pathname: 'p', width: 5, height: 6 }, { ...settings, manifest: bad }).src).toBe('https://s.test/z')
})

test('the feed has the design\'s shape: products in order, options from the variants, variants with their first photo', () => {
  const feed = buildFeed(rows, settings)
  expect(feed.version).toBe(1)
  expect(feed.generatedAt).toBe('2026-12-16T10:00:00.000Z')
  expect(feed.products.map((p) => p.handle)).toEqual(['shelf', 'plain'])
  const shelf = feed.products[0]
  expect(shelf.options).toEqual([
    { id: 'p1:option:0', name: 'Color', values: ['Birch', 'Oak'] },
    { id: 'p1:option:1', name: 'Size', values: ['Small', 'Large'] },
  ])
  expect(shelf.variants[0]).toEqual({
    id: 'v1', title: 'Birch / Small', availableForSale: true, priceCents: 100,
    selectedOptions: [{ name: 'Color', value: 'Birch' }, { name: 'Size', value: 'Small' }], imageId: 'f1',
  })
  expect(shelf.variants[1].imageId).toBeNull()
  expect(shelf.images.map((i) => [i.id, i.role, i.optionValues])).toEqual([['f1', 'photo', ['Birch', 'Small']], ['f2', 'dimensions', []], ['f3', 'photo', []]])
  expect(shelf.images[1]).toMatchObject({ src: 'https://admin.test/api/store/photo/f2', width: 600, height: 500, alt: 'Sizes', variantId: 'v1' })
  expect(shelf.collections).toEqual([{ handle: 'warped', title: 'Warped' }])
  expect(shelf.createdAt).toBe('2026-11-01T00:00:00.000Z')
})

test('availableForSale is true when any variant is; a variant not for sale stays', () => {
  const feed = buildFeed(rows, settings)
  expect(feed.products[0].availableForSale).toBe(true)
  expect(feed.products[0].variants.map((v) => v.availableForSale)).toEqual([true, false, false])
  expect(feed.products[1].availableForSale).toBe(false)
  expect(feed.products[1].variants).toHaveLength(1)
})

test('a product with no options has options [] and one Default Title variant with no selected options (rule 1)', () => {
  const plain = buildFeed(rows, settings).products[1]
  expect(plain.options).toEqual([])
  expect(plain.variants[0]).toMatchObject({ title: 'Default Title', selectedOptions: [] })
  expect(plain.collections).toEqual([])
})

test('a product with no variant is left out, and so is a collection with no product', () => {
  const feed = buildFeed(rows, settings)
  expect(feed.products.some((p) => p.handle === 'novariant')).toBe(false)
  expect(feed.collections).toEqual([{ handle: 'warped', title: 'Warped', productHandles: ['shelf'] }])
})

test('nothing in the feed carries a file name in a photo address built by admin', () => {
  const json = JSON.stringify(buildFeed(rows, settings).products[0].images.slice(0, 2))
  expect(json).not.toContain('1-one')
  expect(json).not.toContain('2-dim')
})

test('building twice from the same rows gives the same feed, and the rows are not changed', () => {
  const copy = JSON.stringify(rows)
  expect(buildFeed(rows, settings)).toEqual(buildFeed(rows, settings))
  expect(JSON.stringify(rows)).toBe(copy)
})

test('a photo tied to a variant of another product is tied to none', () => {
  const stray = { ...rows, photos: [{ ...rows.photos[0], variantId: 'v4' }] }
  expect(buildFeed(stray, settings).products[0].images[0].variantId).toBeNull()
})
