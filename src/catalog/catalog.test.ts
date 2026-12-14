import { leadPhotoOf, pickCollection, productPath, productsHref, productsMatching, tagsOf, tagsText } from './catalog'

test('tagsOf: one comma-separated line, trimmed, without blanks or repeats, in the order typed', () => {
  expect(tagsOf('')).toEqual([])
  expect(tagsOf(' , ,')).toEqual([])
  expect(tagsOf('walnut, shelf ,  walnut,, Oak ,shelf')).toEqual(['walnut', 'shelf', 'Oak'])
  expect(tagsOf('one')).toEqual(['one'])
})

test('tagsText writes them back as the dialog shows them', () => {
  expect(tagsText([])).toBe('')
  expect(tagsText(['walnut', 'shelf'])).toBe('walnut, shelf')
  expect(tagsOf(tagsText(['a', 'b c']))).toEqual(['a', 'b c'])
})

test('productPath is the address on the website', () => {
  expect(productPath('the-chuck')).toBe('/products/the-chuck')
})

const photo = (position: number, isDimensions: boolean, url = `https://x.test/${position}.jpg`) => ({ url, alt: `p${position}`, position, isDimensions })

test('leadPhotoOf: the first by position that is not the dimensions drawing; null with none', () => {
  expect(leadPhotoOf([])).toBeNull()
  expect(leadPhotoOf([photo(0, true)])).toBeNull()
  expect(leadPhotoOf([photo(2, false), photo(0, true), photo(1, false)])).toEqual({ url: 'https://x.test/1.jpg', alt: 'p1' })
})

const collections = [
  { id: 'c1', handle: 'tiled', title: 'Tiled' },
  { id: 'c2', handle: 'warped', title: 'Warped' },
]

test('pickCollection: the collection the address names, or null (All) for none or an unknown one', () => {
  expect(pickCollection('warped', collections)?.id).toBe('c2')
  expect(pickCollection(undefined, collections)).toBeNull()
  expect(pickCollection('nope', collections)).toBeNull()
  expect(pickCollection(['tiled', 'warped'], collections)).toBeNull()
  expect(pickCollection('', collections)).toBeNull()
})

test('productsHref: the tab addresses', () => {
  expect(productsHref(null)).toBe('/products')
  expect(productsHref('tiled')).toBe('/products?collection=tiled')
})

test("productsMatching: the products whose title or collection holds the words, without case, in their order; blank is all", () => {
  const products = [
    { title: 'The Chuck', collectionTitle: 'Tiled' },
    { title: 'Mateo Posé', collectionTitle: 'Mateo' },
    { title: 'The Holly', collectionTitle: null },
  ]
  expect(productsMatching(products, '  ')).toEqual(products)
  expect(productsMatching(products, 'the')).toEqual([products[0], products[2]])
  expect(productsMatching(products, ' MATEO ')).toEqual([products[1]])
  expect(productsMatching(products, 'tiled')).toEqual([products[0]])
  expect(productsMatching(products, 'lamp')).toEqual([])
})
