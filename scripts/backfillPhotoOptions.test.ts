import { planBackfill, productionCheck, summaryLines, type BackfillRows } from './backfillPhotoOptions'

const rows: BackfillRows = {
  products: [
    { id: 'p1', handle: 'rack', optionNames: ['Color', 'Size'] },
    { id: 'p2', handle: 'plain', optionNames: [] },
  ],
  variants: [
    { id: 'v1', productId: 'p1', optionValues: ['Birch', 'Small'], position: 0 },
    { id: 'v2', productId: 'p1', optionValues: ['Oak', 'Small'], position: 1 },
    { id: 'v3', productId: 'p2', optionValues: [], position: 0 },
  ],
  photos: [
    { id: 'a', productId: 'p1', pathname: 'x/1-rack_birchsmall.png', isDimensions: false, variantId: 'v1', optionValues: [] },
    { id: 'b', productId: 'p1', pathname: 'x/2-rack1.png', isDimensions: false, variantId: null, optionValues: [] },
    { id: 'c', productId: 'p1', pathname: 'x/3-dimensions.png', isDimensions: true, variantId: null, optionValues: [] },
    { id: 'd', productId: 'p1', pathname: 'x/4-whatever.png', isDimensions: false, variantId: null, optionValues: ['Oak', 'Small'] },
    { id: 'e', productId: 'p2', pathname: 'x/5-photo.jpg', isDimensions: false, variantId: 'v3', optionValues: [] },
  ],
}

test('each photo gets the values it shows; a photo that matches nothing gets none and is not written', () => {
  const plan = planBackfill(rows)
  expect(plan.updates).toEqual([{ id: 'a', optionValues: ['Birch', 'Small'] }])
})

test('a photo that already holds values is left alone and counted as kept', () => {
  const rack = planBackfill(rows).products[0]
  expect(rack).toMatchObject({ handle: 'rack', photos: 4, withValues: 2, kept: 1 })
})

test('the values with no photo are listed by option name', () => {
  expect(planBackfill(rows).products[0].withoutPhoto).toEqual([])
  const without = planBackfill({ ...rows, photos: rows.photos.filter((p) => p.id !== 'd') }).products[0]
  expect(without.withoutPhoto).toEqual(['Color: Oak'])
})

test('running again on its own result writes nothing', () => {
  const first = planBackfill(rows)
  const filled = { ...rows, photos: rows.photos.map((p) => ({ ...p, optionValues: first.updates.find((u) => u.id === p.id)?.optionValues ?? p.optionValues })) }
  expect(planBackfill(filled).updates).toEqual([])
})

test('the summary names handles and counts only', () => {
  const lines = summaryLines(planBackfill(rows))
  expect(lines[0]).toBe('rack: 2 of 4 photos show option values (1 already held values, left as they are)')
  expect(lines.at(-1)).toBe('1 photos to fill, of 5 photos in 2 products')
})

test('--production refuses a connection read from .env.local, and a run on the environment without it is cautioned', () => {
  expect(() => productionCheck(['--production'], '.env.local')).toThrow(/came from \.env\.local/)
  expect(productionCheck(['--production'], 'environment')).toBeNull()
  expect(productionCheck([], '.env.local')).toBeNull()
  expect(productionCheck(['--apply'], 'environment')).toMatch(/add --production/)
})
