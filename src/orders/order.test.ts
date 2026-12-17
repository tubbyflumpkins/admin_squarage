import { collectionChoices, itemLabel, itemsLine, orderDigits, orderLabel, orderNumber } from './order'

test('an order is labelled by its number, at least four digits, and its customer', () => {
  expect(orderLabel(23, 'Sarah K.')).toBe('Order #0023 · Sarah K.')
  expect(orderLabel(12345, 'Sarah K.')).toBe('Order #12345 · Sarah K.')
})

test('the number as it is written everywhere: at least four digits, a longer one whole', () => {
  expect([1, 12, 102, 1042, 12345].map(orderDigits)).toEqual(['0001', '0012', '0102', '1042', '12345'])
  expect([1, 12, 102, 1042, 12345].map(orderNumber)).toEqual(['#0001', '#0012', '#0102', '#1042', '#12345'])
})

test('the lines in a few words: two named, then how many more', () => {
  expect(itemsLine([])).toBe('')
  expect(itemsLine(['Chuck'])).toBe('Chuck')
  expect(itemsLine(['Chuck', 'Green'])).toBe('Chuck, Green')
  expect(itemsLine(['Chuck', 'Green', 'Tall', 'Bench'])).toBe('Chuck, Green and 2 more')
  expect(itemsLine(['Chuck', 'Green', 'Tall'])).toBe('Chuck, Green and 1 more')
})

test('one line in a few words says how many when there is more than one', () => {
  expect(itemLabel({ title: 'Chuck, Green', quantity: 1 })).toBe('Chuck, Green')
  expect(itemLabel({ title: 'Mateo chair', quantity: 4 })).toBe('4 × Mateo chair')
})

test('the states, deliveries, ways paid and sources mirror the schema', async () => {
  const schema = await import('@/db/schema')
  const order = await import('./order')
  expect([...order.ITEM_STATES]).toEqual([...schema.ITEM_STATES])
  expect([...order.DELIVERIES]).toEqual([...schema.DELIVERIES])
  expect([...order.PAID_VIAS]).toEqual([...schema.PAID_VIAS])
  expect([...order.ORDER_SOURCES]).toEqual([...schema.ORDER_SOURCES])
})

test("a line's collection is picked from the catalog's titles, then the studio's names the catalog lacks, then the stored one", () => {
  expect(collectionChoices([], '')).toEqual(['Tiled', 'Warped', 'Posé', 'Blob', 'Lighting', 'Custom'])
  expect(collectionChoices(['Warped', 'Mateo', 'Tiled'], '')).toEqual(['Warped', 'Mateo', 'Tiled', 'Posé', 'Blob', 'Lighting', 'Custom'])
  expect(collectionChoices(['Warped'], 'Old shelves')).toEqual(['Warped', 'Tiled', 'Posé', 'Blob', 'Lighting', 'Custom', 'Old shelves'])
  expect(collectionChoices(['Mateo'], 'Mateo')).toEqual(['Mateo', 'Tiled', 'Warped', 'Posé', 'Blob', 'Lighting', 'Custom'])
})
