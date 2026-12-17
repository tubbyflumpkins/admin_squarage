import { pricesBy, priceShape } from './pricing'

const v = (id: string, optionValues: string[], priceCents: number) => ({ id, optionValues, priceCents })

test('every variant at one price is one price for the product; so is a product with one variant, or none', () => {
  expect(priceShape(['Color'], [v('a', ['Red'], 45000), v('b', ['Blue'], 45000)])).toEqual({ kind: 'one', priceCents: 45000 })
  expect(priceShape([], [v('a', [], 50000)])).toEqual({ kind: 'one', priceCents: 50000 })
  expect(priceShape([], [])).toEqual({ kind: 'one', priceCents: 0 })
})

test('a shelf whose sizes differ: a price for each value of the option that sets it, in the order first seen, whatever the colour', () => {
  const variants = [
    v('1', ['Birch', 'Small'], 35000), v('2', ['Birch', 'Medium'], 45000), v('3', ['Birch', 'Large'], 55000),
    v('4', ['Oak', 'Small'], 35000), v('5', ['Oak', 'Medium'], 45000), v('6', ['Oak', ' large '], 55000),
  ]
  expect(priceShape(['Color', 'Size'], variants)).toEqual({
    kind: 'by',
    name: 'Size',
    rows: [
      { key: 'option:1:small', label: 'Small', priceCents: 35000, scope: { kind: 'option', at: 1, value: 'Small' } },
      { key: 'option:1:medium', label: 'Medium', priceCents: 45000, scope: { kind: 'option', at: 1, value: 'Medium' } },
      { key: 'option:1:large', label: 'Large', priceCents: 55000, scope: { kind: 'option', at: 1, value: 'Large' } },
    ],
  })
})

test('one option whose values differ in price is by that option', () => {
  const shape = priceShape(['Size'], [v('a', ['Small'], 100), v('b', ['Large'], 200)])
  expect(shape.kind).toBe('by')
  expect(shape.kind === 'by' && shape.rows.map((row) => [row.label, row.priceCents])).toEqual([['Small', 100], ['Large', 200]])
})

test('no single option sets the price: each variant its own, named by its values', () => {
  const variants = [v('1', ['Birch', 'Small'], 100), v('2', ['Birch', 'Large'], 200), v('3', ['Oak', 'Small'], 300), v('4', ['Oak', 'Large'], 200)]
  expect(priceShape(['Color', 'Size'], variants)).toEqual({
    kind: 'each',
    rows: [
      { key: 'variant:1', label: 'Birch / Small', priceCents: 100, scope: { kind: 'variant', variantId: '1' } },
      { key: 'variant:2', label: 'Birch / Large', priceCents: 200, scope: { kind: 'variant', variantId: '2' } },
      { key: 'variant:3', label: 'Oak / Small', priceCents: 300, scope: { kind: 'variant', variantId: '3' } },
      { key: 'variant:4', label: 'Oak / Large', priceCents: 200, scope: { kind: 'variant', variantId: '4' } },
    ],
  })
})

test('prices that differ on a product with no options (two Defaults cannot be, but rows could say so) are each their own', () => {
  expect(priceShape([], [v('a', [], 1), v('b', [], 2)]).kind).toBe('each')
})

test('pricesBy: the rows for one option whatever the shape, so a product at one price can be split by it; null when that option does not set the price', () => {
  const same = [v('a', ['Birch', 'Small'], 100), v('b', ['Birch', 'Large'], 100), v('c', ['Oak', 'small '], 100)]
  expect(pricesBy(same, 1)).toEqual([
    { key: 'option:1:small', label: 'Small', priceCents: 100, scope: { kind: 'option', at: 1, value: 'Small' } },
    { key: 'option:1:large', label: 'Large', priceCents: 100, scope: { kind: 'option', at: 1, value: 'Large' } },
  ])
  expect(pricesBy([v('a', ['Birch', 'Small'], 100), v('b', ['Birch', 'Large'], 200)], 0)).toBeNull()
  expect(pricesBy(same, 2)).toBeNull()
})
