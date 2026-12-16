import { photoOptionValues, readableFileName, squash } from './photoOptionValues'

const finishes = ['Birch', 'Oak', 'Walnut']
const sizes = ['Small', 'Medium', 'Large']
const colours = ['Blue', 'Green', 'Yellow', 'Orange', 'Red', 'Black', 'White']

test('squash keeps letters and digits only, lower case', () => {
  expect(squash('Dark Oak')).toBe('darkoak')
  expect(squash('walnut_1')).toBe('walnut1')
})

test('the readable file name drops the image number, a generated id and the extension', () => {
  expect(readableFileName('catalog/shopify/h/37145269993609-birch1_floating.png')).toBe('birch1_floating')
  expect(readableFileName('catalog/shopify/the-chuck/40-chuck_black_63e2768a-4f5a-4648-b953-6ba9e0c0aaaa.png')).toBe('chuck_black')
  expect(readableFileName('a/b/plain.jpg')).toBe('plain')
})

test('a Warped photo with no variant is read from its file name, finish and size', () => {
  expect(photoOptionValues({ pathname: 'x/1-shoerack_walnutsmall.png', isDimensions: false, variantValues: null, options: [finishes, sizes] })).toEqual(['Walnut', 'Small'])
  expect(photoOptionValues({ pathname: 'x/1-oak_3.png', isDimensions: false, variantValues: null, options: [finishes] })).toEqual(['Oak'])
})

test('a photo tied to a variant shows that variant\'s values, whatever its file name says', () => {
  expect(photoOptionValues({ pathname: 'x/1-product_1_white_blackgrout.png', isDimensions: false, variantValues: ['White'], options: [colours] })).toEqual(['White'])
  expect(photoOptionValues({ pathname: 'x/1-untitled_view_34.jpg', isDimensions: false, variantValues: ['Rose'], options: [['Squarage', 'Rose']] })).toEqual(['Rose'])
})

test('a name that holds two values of one option says neither', () => {
  expect(photoOptionValues({ pathname: 'x/1-white_blackgrout.png', isDimensions: false, variantValues: null, options: [colours] })).toEqual([])
})

test('a general photo, and one that matches nothing, shows no values', () => {
  expect(photoOptionValues({ pathname: 'x/1-shoerack1.png', isDimensions: false, variantValues: null, options: [finishes, sizes] })).toEqual([])
  expect(photoOptionValues({ pathname: 'x/1-bookcase1.png', isDimensions: false, variantValues: null, options: [finishes] })).toEqual([])
})

test('the dimensions drawing shows none, even with a variant or a finish in its name', () => {
  expect(photoOptionValues({ pathname: 'x/1-corner_oak_dimensions.png', isDimensions: true, variantValues: ['Oak'], options: [finishes] })).toEqual([])
})

test('only the product\'s own values are ever returned', () => {
  expect(photoOptionValues({ pathname: 'x/1-red.png', isDimensions: false, variantValues: null, options: [['Blue', 'Green']] })).toEqual([])
  expect(photoOptionValues({ pathname: 'x/1-red.png', isDimensions: false, variantValues: ['Red'], options: [['Blue', 'Green']] })).toEqual([])
})

test('a product with no options has none to show', () => {
  expect(photoOptionValues({ pathname: 'x/1-squarage3575.jpg', isDimensions: false, variantValues: [], options: [] })).toEqual([])
})
