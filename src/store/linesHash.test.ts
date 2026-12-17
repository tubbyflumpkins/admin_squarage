// @vitest-environment node
import type { FrozenLine } from './freeze'
import { LINES_HASH_KEY, holdsLines, linesHash, linesHashOf } from './linesHash'

const line = (over: Partial<FrozenLine> = {}): FrozenLine => ({ variantId: 'variant-oak', productId: 'product-shelf', title: 'Shelf', variantTitle: 'Oak', collection: 'Tiled', quantity: 2, unitCents: 25_000, fromStock: false, imageSrc: 'https://photos.test/a.jpg', ...over })

test('64 hex characters, the same for the same lines, under the key lines_hash', () => {
  expect(LINES_HASH_KEY).toBe('lines_hash')
  expect(linesHash([line()])).toMatch(/^[0-9a-f]{64}$/)
  expect(linesHash([line()])).toBe(linesHash([line()]))
  expect(linesHash([])).toMatch(/^[0-9a-f]{64}$/)
})

test('two carts of one price differ: another finish, another thing of the same name, another split of the same money', () => {
  const base = linesHash([line()])
  // The same piece in another finish, at the same price
  expect(linesHash([line({ variantId: 'variant-walnut', variantTitle: 'Walnut' })])).not.toBe(base)
  // Another variant or product with the very same name and price
  expect(linesHash([line({ variantId: 'variant-other' })])).not.toBe(base)
  expect(linesHash([line({ productId: 'product-other' })])).not.toBe(base)
  // The same subtotal split another way
  expect(linesHash([line({ quantity: 1, unitCents: 50_000 })])).not.toBe(base)
  expect(linesHash([line({ quantity: 1 }), line({ quantity: 1 })])).not.toBe(base)
  expect(linesHash([line({ title: 'Bench' })])).not.toBe(base)
})

test('the order of the lines is part of it (the row keeps one order and Stripe is sent it)', () => {
  const [a, b] = [line(), line({ variantId: 'variant-stool', productId: 'product-stool', title: 'Stool', variantTitle: 'Default Title', quantity: 1, unitCents: 4_500 })]
  expect(linesHash([a, b])).not.toBe(linesHash([b, a]))
})

test('what Stripe is not sent is not in it: a photo, a collection, from stock, the office\'s own title', () => {
  const base = linesHash([line()])
  expect(linesHash([line({ imageSrc: null })])).toBe(base)
  expect(linesHash([line({ collection: 'Warped' })])).toBe(base)
  expect(linesHash([line({ fromStock: true })])).toBe(base)
  expect(linesHash([line({ officeTitle: 'Invented Customer wave shelf' })])).toBe(base)
  // The name is the one Stripe shows: 'Default Title' and no variant title are one name
  expect(linesHash([line({ variantTitle: 'Default Title' })])).toBe(linesHash([line({ variantTitle: '' })]))
})

test('a line with no catalog row behind it (a link\'s) hashes by its name, price and quantity', () => {
  const custom = line({ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', quantity: 1, unitCents: 120_000 })
  expect(linesHash([custom])).toBe(linesHash([{ ...custom }]))
  expect(linesHash([custom])).not.toBe(linesHash([{ ...custom, variantTitle: 'Console / Oak' }]))
})

test('reading it from a session\'s metadata: only a 64 hex string under the key; anything else is none', () => {
  const hash = linesHash([line()])
  expect(linesHashOf({ order_id: 'order-1', lines_hash: hash })).toBe(hash)
  for (const none of [null, undefined, 'text', 7, {}, { lines_hash: '' }, { lines_hash: 'abc' }, { lines_hash: hash.toUpperCase() }, { lines_hash: 5 }, { lines_hash: null }, { request_fingerprint: hash }]) {
    expect(linesHashOf(none), JSON.stringify(none)).toBeNull()
  }
})

test('a session with no hash cannot say which lines it holds: it is never a mismatch; one with a hash holds only those lines', () => {
  expect(holdsLines(null, [line()])).toBe(true)
  expect(holdsLines(linesHash([line()]), [line()])).toBe(true)
  expect(holdsLines(linesHash([line()]), [line({ variantId: 'variant-walnut', variantTitle: 'Walnut' })])).toBe(false)
})
