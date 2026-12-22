import { freezeCart, frozenLineCents, frozenLineName, withinOrderLimit, type CartRows, type PhotoSettings } from './freeze'

const manifest = { 'catalog/a/1.png': { path: '/photo-backup/catalog/a/1.png.jpg', width: 800, height: 1000, bytes: 10 } }
const photos: PhotoSettings = { origin: 'https://admin.test', backup: true, manifest }

// Only products On the website are ever handed in: `p-off`'s variant is asked for below and is not among these
const rows: CartRows = {
  collections: [{ id: 'c1', title: 'Warped' }],
  products: [
    { id: 'p1', title: 'Shelf', optionNames: ['Color', 'Size'], collectionId: 'c1' },
    { id: 'p2', title: 'Plain', optionNames: [], collectionId: null },
  ],
  variants: [
    { id: 'v1', productId: 'p1', optionValues: ['Birch', 'Small'], priceCents: 12_000, forSale: true },
    { id: 'v2', productId: 'p1', optionValues: ['Oak', 'Small'], priceCents: 15_000, forSale: false },
    { id: 'v3', productId: 'p1', optionValues: ['Oak', 'Large'], priceCents: 20_000, forSale: true },
    { id: 'v4', productId: 'p2', optionValues: [], priceCents: 4_500, forSale: true },
    // a variant whose product is not among the rows (off the website): the reader would not hand it in, and if it did it is gone
    { id: 'v-orphan', productId: 'p-off', optionValues: [], priceCents: 100, forSale: true },
  ],
  photos: [
    { id: 'f0', productId: 'p1', url: 'https://store.test/dim.png', pathname: 'catalog/a/dim.png', width: 10, height: 10, isDimensions: true, variantId: 'v1' },
    { id: 'f1', productId: 'p1', url: 'https://store.test/1.png', pathname: 'catalog/a/1.png', width: 10, height: 10, isDimensions: false, variantId: null },
    { id: 'f2', productId: 'p1', url: 'https://store.test/2.png', pathname: 'catalog/a/2.png', width: 10, height: 10, isDimensions: false, variantId: 'v3' },
  ],
}

test('a line is frozen from the catalog: ids, titles, the collection, the catalog price, made to order, the photo', () => {
  const frozen = freezeCart([{ variantId: 'v3', quantity: 2 }, { variantId: 'v4', quantity: 1 }], rows, photos)
  expect(frozen).toEqual({
    lines: [
      // its own photo (f2, not in the backup: the stored address)
      { variantId: 'v3', productId: 'p1', title: 'Shelf', variantTitle: 'Oak / Large', collection: 'Warped', quantity: 2, unitCents: 20_000, fromStock: false, imageSrc: 'https://store.test/2.png' },
      // no options, no collection, no photo
      { variantId: 'v4', productId: 'p2', title: 'Plain', variantTitle: 'Default Title', collection: '', quantity: 1, unitCents: 4_500, fromStock: false, imageSrc: null },
    ],
    subtotalCents: 44_500,
    changes: [],
  })
  expect(frozen.lines.map(frozenLineName)).toEqual(['Shelf, Oak / Large', 'Plain'])
  expect(frozen.lines.map(frozenLineCents)).toEqual([40_000, 4_500])
})

test('a variant with no photo of its own gets the product\'s first that is not the drawing, at the address the feed gives', () => {
  const [line] = freezeCart([{ variantId: 'v1', quantity: 1 }], rows, photos).lines
  // v1's only tied photo is the dimensions drawing (f0): never a line's picture
  expect(line.imageSrc).toBe('https://admin.test/api/store/photo/f1')
  // the backup off: the stored address
  expect(freezeCart([{ variantId: 'v1', quantity: 1 }], rows, { ...photos, backup: false }).lines[0].imageSrc).toBe('https://store.test/1.png')
  // the backup on with no origin to build on: no address is guessed
  expect(freezeCart([{ variantId: 'v1', quantity: 1 }], rows, { ...photos, origin: null }).lines[0].imageSrc).toBeNull()
})

test('gone: a variant that is missing, one whose product is off the website, and one not for sale are dropped and named', () => {
  const frozen = freezeCart(
    [{ variantId: 'nope', quantity: 1 }, { variantId: 'v-orphan', quantity: 1 }, { variantId: 'v2', quantity: 3 }, { variantId: 'v1', quantity: 1 }],
    rows,
    photos,
  )
  expect(frozen.lines.map((line) => line.variantId)).toEqual(['v1'])
  expect(frozen.subtotalCents).toBe(12_000)
  expect(frozen.changes).toEqual([
    { variantId: 'nope', reason: 'gone' },
    { variantId: 'v-orphan', reason: 'gone' },
    { variantId: 'v2', reason: 'gone' },
  ])
})

test('the price hint is never the price: a differing one is named, the catalog price is frozen; an equal one or none says nothing', () => {
  const frozen = freezeCart(
    [{ variantId: 'v1', quantity: 1, unitCents: 1 }, { variantId: 'v3', quantity: 1, unitCents: 20_000 }, { variantId: 'v4', quantity: 1 }],
    rows,
    photos,
  )
  expect(frozen.lines.map((line) => line.unitCents)).toEqual([12_000, 20_000, 4_500])
  expect(frozen.subtotalCents).toBe(36_500)
  expect(frozen.changes).toEqual([{ variantId: 'v1', reason: 'price' }])
  // a hint on a variant that is gone is only `gone`
  expect(freezeCart([{ variantId: 'v2', quantity: 1, unitCents: 1 }], rows, photos).changes).toEqual([{ variantId: 'v2', reason: 'gone' }])
})

test('a quantity outside 1 to 99 is clamped and named; one inside is kept and not named', () => {
  const frozen = freezeCart(
    [{ variantId: 'v1', quantity: 0 }, { variantId: 'v3', quantity: 250 }, { variantId: 'v4', quantity: 99 }],
    rows,
    photos,
  )
  expect(frozen.lines.map((line) => line.quantity)).toEqual([1, 99, 99])
  expect(frozen.changes).toEqual([{ variantId: 'v1', reason: 'quantity' }, { variantId: 'v3', reason: 'quantity' }])
  expect(freezeCart([{ variantId: 'v1', quantity: -4 }], rows, photos).lines[0].quantity).toBe(1)
})

test('the same variant twice is one line, in the place of the first, its quantities added (then clamped), each reason once', () => {
  const frozen = freezeCart(
    [{ variantId: 'v1', quantity: 2, unitCents: 12_000 }, { variantId: 'v4', quantity: 1 }, { variantId: 'v1', quantity: 3, unitCents: 9 }, { variantId: 'v1', quantity: 1, unitCents: 8 }],
    rows,
    photos,
  )
  expect(frozen.lines.map((line) => [line.variantId, line.quantity])).toEqual([['v1', 6], ['v4', 1]])
  expect(frozen.changes).toEqual([{ variantId: 'v1', reason: 'price' }])
  const many = freezeCart([{ variantId: 'v1', quantity: 60 }, { variantId: 'v1', quantity: 60 }], rows, photos)
  expect(many.lines[0].quantity).toBe(99)
  expect(many.changes).toEqual([{ variantId: 'v1', reason: 'quantity' }])
})

test('nothing left to buy: no lines and a subtotal of nothing, with every line named', () => {
  expect(freezeCart([], rows, photos)).toEqual({ lines: [], subtotalCents: 0, changes: [] })
  expect(freezeCart([{ variantId: 'v2', quantity: 1 }, { variantId: 'x', quantity: 1 }], rows, photos)).toEqual({
    lines: [],
    subtotalCents: 0,
    changes: [{ variantId: 'v2', reason: 'gone' }, { variantId: 'x', reason: 'gone' }],
  })
})

test('a subtotal past what an order can hold is not within the limit', () => {
  expect(withinOrderLimit({ subtotalCents: 999_999_999 })).toBe(true)
  expect(withinOrderLimit({ subtotalCents: 1_000_000_000 })).toBe(false)
  // a unit amount past Stripe's own most is not one that can be charged, though the order could hold it
  expect(withinOrderLimit({ subtotalCents: 100_000_000, lines: [{ unitCents: 100_000_000 }] })).toBe(false)
  expect(withinOrderLimit({ subtotalCents: 99_999_999, lines: [{ unitCents: 99_999_999 }] })).toBe(true)
})
