import {
  centsOf,
  fileNameOf,
  importPath,
  isDimensionsName,
  mapShopifyCollection,
  mapShopifyProduct,
  photoAddress,
  linkAddress,
  photoFormat,
  poundsOf,
  variantOfPhoto,
  ImportProblem,
  type ShopifyImage,
  type ShopifyProduct,
  type ShopifyVariant,
} from './shopifyImport'

// Invented Storefront answers, shaped like the studio's catalog (facts B1.3 to B1.9). Never a real id or address.
const HOST = 'cdn.example.com'
const CDN = `https://${HOST}/s/files/1/2/3/4/files`
let next = 1000
function image(file: string, over: Partial<ShopifyImage> = {}): ShopifyImage {
  const id = `gid://shopify/ProductImage/${next++}`
  const url = `${CDN}/${file}?v=17`
  return { id, url, pngUrl: url, jpgUrl: url, altText: null, width: 1080, height: 1360, ...over }
}
function variant(values: [string, string][], over: Partial<ShopifyVariant> = {}): ShopifyVariant {
  return {
    id: `gid://shopify/ProductVariant/${next++}`,
    selectedOptions: values.map(([name, value]) => ({ name, value })),
    price: { amount: '450.0' },
    availableForSale: true,
    weight: 40,
    weightUnit: 'POUNDS',
    image: null,
    ...over,
  }
}
function product(over: Partial<ShopifyProduct> & Pick<ShopifyProduct, 'options' | 'variants' | 'images'>): ShopifyProduct {
  return {
    id: `gid://shopify/Product/${next++}`,
    handle: 'invented',
    title: 'Invented',
    description: '',
    productType: 'Furniture',
    tags: [],
    size: null,
    multisize: null,
    ...over,
  }
}

/** The mapping with this file's photo host, the one every invented image is on. */
const map = (p: ShopifyProduct, c: Parameters<typeof mapShopifyProduct>[1]) => mapShopifyProduct(p, c, HOST)

const COLOURS = ['Black', 'Blue', 'Green', 'Orange', 'Red', 'White', 'Yellow']
const WOODS = ['Birch', 'Oak', 'Walnut']
const TILED = { handle: 'tiled', title: 'Tiled' }
const WARPED = { handle: 'warped', title: 'Warped' }

test('centsOf: exact cents from the decimal string, never through a float', () => {
  expect(centsOf('450.0')).toBe(45000)
  expect(centsOf('1850.0')).toBe(185000)
  expect(centsOf('0.5')).toBe(50)
  expect(centsOf('19.99')).toBe(1999)
  expect(centsOf('0.07')).toBe(7)
  expect(centsOf('1100')).toBe(110000)
  // 0.1 + 0.2 style trouble cannot happen: 1234567.89 in floats times 100 is 123456788.99999999
  expect(centsOf('1234567.89')).toBe(123456789)
})

test.each(['', '450.', '.5', '450.001', '-1.00', '1e3', ' 450.0', '450.0 ', '4,500.00', 'NaN', '10000000.00'])('centsOf refuses %j', (amount) => {
  expect(() => centsOf(amount)).toThrow(ImportProblem)
})

test('photoFormat: PNG for .png, JPG for .jpg and .jpeg, in any case; anything else is refused', () => {
  expect(photoFormat('Birch_2.png')).toBe('PNG')
  expect(photoFormat('harper_red.JPG')).toBe('JPG')
  expect(photoFormat('a.jpeg')).toBe('JPG')
  expect(() => photoFormat('a.webp')).toThrow(ImportProblem)
  expect(() => photoFormat('noextension')).toThrow(ImportProblem)
})

test('isDimensionsName: the word dimensions anywhere, without case', () => {
  expect(isDimensionsName('corner_shelf_dimensions.png')).toBe(true)
  expect(isDimensionsName('Corner_Shelf_DIMENSIONS_2.png')).toBe(true)
  expect(isDimensionsName('corner_full_walnut03.png')).toBe(false)
})

test('fileNameOf: the last part of the address, without the query, decoded', () => {
  expect(fileNameOf(`${CDN}/Birch_2.png?v=1752547875`)).toBe('Birch_2.png')
  expect(fileNameOf(`${CDN}/with%20space.jpg`)).toBe('with space.jpg')
})

test('importPath: catalog/shopify/<handle>/<the numeric id>-<file name made safe>', () => {
  expect(importPath('warped-corner-shelf', 'gid://shopify/ProductImage/37024579059849', 'Birch_2.png')).toBe('catalog/shopify/warped-corner-shelf/37024579059849-birch_2.png')
  expect(importPath('the-holly', 'gid://shopify/ProductImage/5', 'a.jpg?v=3')).toBe('catalog/shopify/the-holly/5-a.jpg')
  // a decoded %2F or a space never adds a segment or trips the store's echo of the pathname
  expect(importPath('h', 'gid://shopify/ProductImage/5', 'a/b c#Ü.PNG')).toBe('catalog/shopify/h/5-a-b-c--.png')
  expect(importPath('h', 'gid://shopify/ProductImage/5', '..hidden.png')).toBe('catalog/shopify/h/5-hidden.png')
})

test('photoAddress: the address the API gave for the format, with the CDN told that format', () => {
  expect(photoAddress(`${CDN}/a.png?v=17`, 'PNG', HOST)).toBe(`${CDN}/a.png?v=17&format=png`)
  expect(photoAddress(`${CDN}/a.jpg?v=17&format=webp`, 'JPG', HOST)).toBe(`${CDN}/a.jpg?v=17&format=jpg`)
})

test.each([
  ['an http address', `http://${HOST}/a.png`],
  ['another host', 'https://elsewhere.example.com/a.png'],
  ['a host that only ends like it', `https://evil${HOST}/a.png`],
  ['a host with a port', `https://${HOST}:8443/a.png`],
  ['an address with a user', `https://user@${HOST}/a.png`],
  ['not an address', 'not a url'],
])('photoAddress refuses %s', (_, url) => {
  expect(() => photoAddress(url, 'PNG', HOST)).toThrow(ImportProblem)
})

test("linkAddress: the image's own address, a light width asked for, any format dropped, its version kept", () => {
  expect(linkAddress(`${CDN}/a.png?v=17`, HOST)).toBe(`${CDN}/a.png?v=17&width=1600`)
  expect(linkAddress(`${CDN}/a.png?v=17&format=png&width=200`, HOST)).toBe(`${CDN}/a.png?v=17&width=1600`)
  expect(linkAddress(`${CDN}/a.jpg`, HOST)).toBe(`${CDN}/a.jpg?width=1600`)
})

test.each([
  ['an http address', `http://${HOST}/a.png`],
  ['another host', 'https://elsewhere.example.com/a.png'],
  ['a host with a port', `https://${HOST}:8443/a.png`],
  ['not an address', 'not a url'],
])('linkAddress refuses %s', (_, url) => {
  expect(() => linkAddress(url, HOST)).toThrow(ImportProblem)
})

test("a mapped photo carries its link: the listed address's light form, on the photo host", () => {
  const photo = image('linked.png')
  const shopify = product({ handle: 'linked', options: [{ name: 'Title', values: ['Default Title'] }], variants: [variant([['Title', 'Default Title']])], images: [photo] })
  expect(map(shopify, null).photos[0].link).toBe(`${photo.url}&width=1600`)
})

test('poundsOf: whole pounds, rounded to nearest; says when it was not already whole', () => {
  expect(poundsOf(60, 'POUNDS')).toEqual({ lb: 60, rounded: false })
  expect(poundsOf(22.5, 'POUNDS')).toEqual({ lb: 23, rounded: true })
  expect(poundsOf(10, 'KILOGRAMS')).toEqual({ lb: 22, rounded: true })
  expect(poundsOf(907.18474, 'GRAMS')).toEqual({ lb: 2, rounded: false })
  expect(poundsOf(32, 'OUNCES')).toEqual({ lb: 2, rounded: false })
  expect(poundsOf(null, 'POUNDS')).toEqual({ lb: null, rounded: false })
})

describe('variantOfPhoto', () => {
  test("Shopify's own tie when exactly one variant points at the photo", () => {
    const photo = image('Product_1_white_blackgrout.png')
    const variants = COLOURS.map((c) => variant([['Color', c]], c === 'White' ? { image: { id: photo.id } } : {}))
    // the name says white and black; Shopify's tie wins
    expect(variantOfPhoto(photo, variants)).toBe(variants[COLOURS.indexOf('White')].id)
  })

  test('three variants all pointing at photo 0: the file name decides, its wood in any case', () => {
    const photos = ['Birch_2.png', 'oak_1.png', 'corner_full_walnut03.png', 'birch1_floating.png', 'Walnut4.png'].map((f) => image(f))
    const variants = WOODS.map((w) => variant([['Color', w]], { image: { id: photos[0].id } }))
    expect(photos.map((p) => variantOfPhoto(p, variants))).toEqual([variants[0].id, variants[1].id, variants[2].id, variants[0].id, variants[2].id])
  })

  test('two options: the one variant whose values all appear, the separators folded away', () => {
    const variants = WOODS.flatMap((w) => ['Small', 'Medium', 'Large'].map((s) => variant([['Color', w], ['Size', s]])))
    expect(variantOfPhoto(image('shoerack_oakmedium.png'), variants)).toBe(variants[4].id)
    expect(variantOfPhoto(image('shoe-rack Walnut-Large.jpg'), variants)).toBe(variants[8].id)
    // only the wood: three match, so none
    expect(variantOfPhoto(image('shoerack_oak.png'), variants)).toBeNull()
    // neither: none
    expect(variantOfPhoto(image('shoerack1.png'), variants)).toBeNull()
  })

  test('a name with two colours and no tie of its own is tied to none', () => {
    const variants = COLOURS.map((c) => variant([['Color', c]]))
    expect(variantOfPhoto(image('Product_1_white_blackgrout.png'), variants)).toBeNull()
    expect(variantOfPhoto(image('Chuck_Blue.png'), variants)).toBe(variants[1].id)
  })

  test('only the file name counts, not its folder or query', () => {
    const variants = WOODS.map((w) => variant([['Color', w]]))
    expect(variantOfPhoto(image('bookcase1.png', { url: 'https://cdn.example.com/oak/bookcase1.png?v=oak' }), variants)).toBeNull()
  })

  test('a variant with no option values matches no name', () => {
    expect(variantOfPhoto(image('Squarage3575.jpg'), [variant([])])).toBeNull()
  })
})

test('a table with seven colours, one photo each, tied through the variants; tags, size, plain description, weights', () => {
  const photos = COLOURS.map((c) => image(`harper_${c.toLowerCase()}.png`, { altText: c === 'Red' ? 'The Harper - Red' : null }))
  const shopify = product({
    handle: 'the-harper',
    title: 'The Harper',
    description: 'A table.\nTwo lines, no markup.',
    productType: 'End Table',
    tags: ['furniture', 'handcrafted', 'made-to-order', 'tiled'],
    size: '1 x 2 x 1 ft',
    options: [{ name: 'Color', values: COLOURS }],
    variants: COLOURS.map((c, i) => variant([['Color', c]], { price: { amount: '500.0' }, weight: 50, image: { id: photos[i].id } })),
    images: photos,
  })
  const mapped = map(shopify, TILED)
  expect(mapped.collection).toEqual(TILED)
  expect(mapped.product).toEqual({
    shopifyId: shopify.id,
    handle: 'the-harper',
    title: 'The Harper',
    description: 'A table.\nTwo lines, no markup.',
    sizeText: '1 x 2 x 1 ft',
    productType: 'End Table',
    tags: ['furniture', 'handcrafted', 'made-to-order', 'tiled'],
    optionNames: ['Color'],
    onWebsite: true,
    designId: null,
  })
  expect(mapped.variants.map((v) => [v.position, v.optionValues, v.priceCents, v.weightLb, v.forSale])).toEqual(COLOURS.map((c, i) => [i, [c], 50000, 50, true]))
  expect(mapped.photos.map((p) => [p.position, p.fileName, p.format, p.variantShopifyId, p.isDimensions])).toEqual(
    COLOURS.map((c, i) => [i, `harper_${c.toLowerCase()}.png`, 'PNG', shopify.variants[i].id, false]),
  )
  expect(mapped.photos[4]).toMatchObject({
    shopifyId: photos[4].id,
    alt: 'The Harper - Red',
    width: 1080,
    height: 1360,
    pathname: `catalog/shopify/the-harper/${photos[4].id.split('/').pop()}-harper_red.png`,
    source: `${photos[4].pngUrl}&format=png`,
  })
  expect(mapped.photos[0].alt).toBe('')
  expect(mapped.notes).toEqual([])
})

test('no options (Title: Default Title): no option names, one variant with no values, its photos tied to none', () => {
  const photos = [image('SPRINKLE-SIDE-TABLE2.jpg'), image('Squarage3575.jpg')]
  const shopify = product({
    handle: 'the-holly',
    options: [{ name: 'Title', values: ['Default Title'] }],
    variants: [variant([['Title', 'Default Title']], { price: { amount: '500.0' }, weight: 50, image: { id: photos[0].id } })],
    images: photos,
  })
  const mapped = map(shopify, TILED)
  expect(mapped.product.optionNames).toEqual([])
  expect(mapped.variants).toEqual([{ shopifyId: shopify.variants[0].id, position: 0, optionValues: [], priceCents: 50000, weightLb: 50, forSale: true }])
  expect(mapped.photos.map((p) => [p.format, p.variantShopifyId])).toEqual([['JPG', null], ['JPG', null]])
  expect(mapped.photos[0].source).toBe(`${photos[0].jpgUrl}&format=jpg`)
})

test('two options with the price and weight by size; the multi-line size text', () => {
  const sizes: [string, string, number][] = [['Small', '350.0', 25], ['Medium', '450.0', 35], ['Large', '550.0', 45]]
  const shopify = product({
    handle: 'shoe-rack',
    multisize: '**Small**\nLength: 42"\n**Large**\nLength: 42"',
    options: [{ name: 'Color', values: WOODS }, { name: 'Size', values: sizes.map(([s]) => s) }],
    // Shopify may list the selected options in any order: the values follow the option names
    variants: WOODS.flatMap((w) => sizes.map(([s, amount, weight]) => variant([['Size', s], ['Color', w]], { price: { amount }, weight }))),
    images: [image('shoerack1.png'), image('shoerack_birchsmall.png'), image('shoerack_walnutlarge.png')],
  })
  const mapped = map(shopify, WARPED)
  expect(mapped.product.optionNames).toEqual(['Color', 'Size'])
  expect(mapped.product.sizeText).toBe('**Small**\nLength: 42"\n**Large**\nLength: 42"')
  expect(mapped.variants.map((v) => [v.optionValues.join(' / '), v.priceCents, v.weightLb])).toEqual([
    ['Birch / Small', 35000, 25], ['Birch / Medium', 45000, 35], ['Birch / Large', 55000, 45],
    ['Oak / Small', 35000, 25], ['Oak / Medium', 45000, 35], ['Oak / Large', 55000, 45],
    ['Walnut / Small', 35000, 25], ['Walnut / Medium', 45000, 35], ['Walnut / Large', 55000, 45],
  ])
  expect(mapped.photos.map((p) => p.variantShopifyId)).toEqual([null, shopify.variants[0].id, shopify.variants[8].id])
})

test('three variants pointing at photo 0, names that say the wood, and a dimensions drawing tied to none', () => {
  const photos = [image('Birch_2.png'), image('oak_1.png'), image('walnut_5.png'), image('corner_shelf_dimensions.png', { width: 643, height: 357 })]
  const shopify = product({
    handle: 'warped-corner-shelf',
    description: 'Wall mounted or free standing',
    options: [{ name: 'Color', values: WOODS }],
    variants: WOODS.map((w) => variant([['Color', w]], { image: { id: photos[0].id } })),
    images: photos,
  })
  const mapped = map(shopify, WARPED)
  const ids = shopify.variants.map((v) => v.id)
  expect(mapped.photos.map((p) => [p.variantShopifyId, p.isDimensions])).toEqual([[ids[0], false], [ids[1], false], [ids[2], false], [null, true]])
  expect(mapped.product.description).toBe('Wall mounted or free standing')
})

test('two dimensions drawings: the last is the drawing, the other goes by the usual rules, and the plan says so', () => {
  const photos = [image('birch_dimensions_old.png'), image('Birch_2.png'), image('dimensions.png')]
  const shopify = product({ handle: 'two-drawings', options: [{ name: 'Color', values: WOODS }], variants: WOODS.map((w) => variant([['Color', w]])), images: photos })
  const mapped = map(shopify, null)
  expect(mapped.photos.map((p) => p.isDimensions)).toEqual([false, false, true])
  expect(mapped.photos[0].variantShopifyId).toBe(shopify.variants[0].id)
  expect(mapped.notes).toEqual(['two or more dimensions drawings: dimensions.png is the drawing, birch_dimensions_old.png is not'])
  expect(mapped.collection).toBeNull()
})

test('size text: custom.size, else custom.multisize, else nothing; both is the one then the other on a new line', () => {
  const base = { options: [{ name: 'Title', values: ['Default Title'] }], variants: [variant([['Title', 'Default Title']])], images: [] }
  expect(map(product({ ...base, size: '1 x 2 x 1 ft' }), null).product.sizeText).toBe('1 x 2 x 1 ft')
  expect(map(product({ ...base, multisize: 'A\nB' }), null).product.sizeText).toBe('A\nB')
  expect(map(product({ ...base }), null).product.sizeText).toBe('')
  expect(map(product({ ...base, size: 'S', multisize: 'M' }), null).product.sizeText).toBe('S\nM')
})

test('a weight that was not whole pounds is rounded and noted; one in kilograms converted', () => {
  const shopify = product({
    handle: 'weights',
    options: [{ name: 'Color', values: ['A', 'B', 'C'] }],
    variants: [variant([['Color', 'A']], { weight: 40 }), variant([['Color', 'B']], { weight: 22.4 }), variant([['Color', 'C']], { weight: 10, weightUnit: 'KILOGRAMS' })],
    images: [],
  })
  const mapped = map(shopify, null)
  expect(mapped.variants.map((v) => v.weightLb)).toEqual([40, 22, 22])
  expect(mapped.notes).toEqual(['weight of B rounded to 22 lb (22.4 POUNDS)', 'weight of C rounded to 22 lb (10 KILOGRAMS)'])
})

test('values written exactly as Shopify has them, accents and all; not for sale kept', () => {
  const shopify = product({
    handle: 'mateo-pose',
    title: 'Mateo Posé',
    productType: 'chairs',
    options: [{ name: 'Color', values: ['Squarage', 'Rose'] }],
    variants: [variant([['Color', 'Squarage']]), variant([['Color', 'Rose']], { availableForSale: false })],
    images: [],
  })
  const mapped = map(shopify, { handle: 'pose', title: 'Posé' })
  expect(mapped.product.title).toBe('Mateo Posé')
  expect(mapped.variants.map((v) => [v.optionValues, v.forSale])).toEqual([[['Squarage'], true], [['Rose'], false]])
})

test("refused before anything is written: a photo not on the run's one https host, or with an address that cannot be read, named by its file", () => {
  const one = { options: [{ name: 'Color', values: ['A'] }], variants: [variant([['Color', 'A']])] }
  expect(() => map(product({ ...one, handle: 'plain-http', images: [image('a.png', { url: `http://${HOST}/files/a.png?v=1` })] }), null)).toThrow(
    'plain-http: the photo a.png is not at an https address on the photos\' host',
  )
  expect(() => map(product({ ...one, handle: 'moved', images: [image('b.png', { pngUrl: 'https://elsewhere.example.com/b.png' })] }), null)).toThrow(
    'moved: the photo b.png is not at an https address on the photos\' host',
  )
  expect(() => map(product({ ...one, handle: 'broken', images: [image('c.jpg', { jpgUrl: '::not a url' })] }), null)).toThrow(
    'broken: the photo c.jpg is not at an https address on the photos\' host',
  )
})

test('refused before anything is written: a price that is not a plain amount, a variant missing a value, three options', () => {
  const one = { options: [{ name: 'Color', values: ['A'] }], images: [] }
  expect(() => map(product({ ...one, handle: 'bad-price', variants: [variant([['Color', 'A']], { price: { amount: '4.5e2' } })] }), null)).toThrow(
    /bad-price: the price "4.5e2" is not a plain amount/,
  )
  expect(() => map(product({ ...one, handle: 'no-value', variants: [variant([])] }), null)).toThrow(/no-value: a variant has no value for Color/)
  const three = [{ name: 'A', values: ['1'] }, { name: 'B', values: ['1'] }, { name: 'C', values: ['1'] }]
  expect(() => map(product({ handle: 'three', options: three, variants: [variant([['A', '1'], ['B', '1'], ['C', '1']])], images: [] }), null)).toThrow(
    /three: 3 options, the catalog holds at most 2/,
  )
  expect(() => map(product({ handle: 'no-variant', options: [], variants: [], images: [] }), null)).toThrow(/no-variant: no variant/)
})

describe("refused before anything is fetched: what the catalog's own actions would refuse, named by product and field", () => {
  const one = { options: [{ name: 'Color', values: ['A'] }], variants: [variant([['Color', 'A']])], images: [] }
  const refused = (over: Partial<ShopifyProduct>, collection: Parameters<typeof mapShopifyProduct>[1] = null) => () => map(product({ ...one, ...over }), collection)

  test("a handle the Details dialog would not take: handleProblem's words", () => {
    expect(refused({ handle: 'Has Spaces' })).toThrow('Has Spaces: the handle is refused: Use lower-case letters and numbers, with single hyphens between words')
    expect(refused({ handle: '' })).toThrow(': the handle is refused: Give it an address')
    expect(refused({ handle: 'a'.repeat(201) })).toThrow(/: the handle is refused: Keep the address under 200 characters$/)
    expect(map(product({ ...one, handle: 'a'.repeat(200) }), null).product.handle).toHaveLength(200)
  })

  test('a title blank or over 200 characters', () => {
    expect(refused({ handle: 'blank', title: '  ' })).toThrow('blank: the title is blank')
    expect(refused({ handle: 'long', title: 'x'.repeat(201) })).toThrow('long: the title is over 200 characters')
    expect(map(product({ ...one, title: 'x'.repeat(200) }), null).product.title).toHaveLength(200)
  })

  test("a collection's handle or title the Collections dialog would not take", () => {
    expect(refused({ handle: 'in-bad' }, { handle: 'Bad Handle', title: 'Bad' })).toThrow("in-bad: the collection's handle is refused: Use lower-case letters")
    expect(refused({ handle: 'in-long' }, { handle: 'a'.repeat(101), title: 'Long' })).toThrow("in-long: the collection's handle is refused: Keep the address under 100 characters")
    expect(refused({ handle: 'in-blank' }, { handle: 'blank', title: ' ' })).toThrow("in-blank: the collection's title is blank")
    expect(refused({ handle: 'in-wordy' }, { handle: 'wordy', title: 'x'.repeat(101) })).toThrow("in-wordy: the collection's title is over 100 characters")
    expect(map(product(one), { handle: 'a'.repeat(100), title: 'x'.repeat(100) }).collection?.title).toHaveLength(100)
  })

  test("option names and values by optionNamesProblem and valuesProblem: blank, over 100, two names alike", () => {
    const named = (names: string[], values: string[]) =>
      refused({ handle: 'opts', options: names.map((name, at) => ({ name, values: [values[at]] })), variants: [variant(names.map((name, at) => [name, values[at]]))] })
    expect(named([' '], ['A'])).toThrow('opts: the option names are refused: Give each option a name')
    expect(named(['x'.repeat(101)], ['A'])).toThrow('opts: the option names are refused: Keep each name under 100 characters')
    expect(named(['Color', 'COLOR '], ['A', 'B'])).toThrow('opts: the option names are refused: Two options cannot share a name')
    expect(named(['Color'], [' '])).toThrow("opts: a variant's values are refused: Give each option a value")
    expect(named(['Color'], ['x'.repeat(101)])).toThrow("opts: a variant's values are refused: Keep each value under 100 characters")
  })

  test('two variants alike by sameValues (trimmed, without case), and two with no options', () => {
    const alike = { handle: 'alike', options: [{ name: 'Color', values: ['Oak', ' OAK'] }], variants: [variant([['Color', 'Oak']]), variant([['Color', ' OAK']])] }
    expect(refused(alike)).toThrow('alike: two variants have the same values (Oak)')
    const twoDefaults = { handle: 'two-defaults', options: [{ name: 'Title', values: ['Default Title'] }], variants: [variant([['Title', 'Default Title']]), variant([['Title', 'Default Title']])] }
    expect(refused(twoDefaults)).toThrow('two-defaults: two variants have the same values (Default)')
  })

  test('more tags than the Details dialog takes, or one too long', () => {
    expect(refused({ handle: 'tagged', tags: Array.from({ length: 51 }, (_, i) => `t${i}`) })).toThrow('tagged: 51 tags, the catalog holds at most 50')
    expect(refused({ handle: 'tagged', tags: ['x'.repeat(101)] })).toThrow('tagged: a tag is over 100 characters')
    expect(map(product({ ...one, tags: Array.from({ length: 50 }, (_, i) => `t${i}`) }), null).product.tags).toHaveLength(50)
  })

  test("a photo's width or height not a whole positive number (the API's are nullable), named by its file", () => {
    for (const side of [{ width: null }, { height: null }, { width: 0 }, { height: -3 }, { width: 10.5 }]) {
      expect(refused({ handle: 'sides', images: [image('side.png', side)] })).toThrow('sides: the photo side.png has no whole, positive width and height')
    }
  })
})

test('every string Shopify gives is taken in NFC, before any rule or tie: decomposed accents come in composed, ties and pathnames alike', () => {
  const nfd = (text: string) => text.normalize('NFD')
  const rose = variant([[nfd('Coloré'), nfd('Rosé')]])
  const photo = image(encodeURIComponent(nfd('chair_rosé.png')), { altText: nfd('The chair, rosé') })
  const mapped = map(
    product({ handle: 'mateo-pose', title: nfd('Mateo Posé'), tags: [nfd('posé')], options: [{ name: nfd('Coloré'), values: [nfd('Rosé')] }], variants: [rose], images: [photo] }),
    { handle: 'pose', title: nfd('Posé') },
  )
  expect(mapped.product.optionNames).toEqual(['Color\u00e9'])
  expect(mapped.collection?.title).toBe('Posé')
  expect(mapped.collection?.title).toBe('Posé')
  expect(mapped.product.title).toBe('Mateo Posé')
  expect(mapped.product.tags).toEqual(['posé'])
  expect(mapped.variants[0].optionValues).toEqual(['Rosé'])
  expect(mapped.photos[0].fileName).toBe('chair_rosé.png')
  expect(mapped.photos[0].alt).toBe('The chair, rosé')
  // The pathname from the composed name: one character, one hyphen
  expect(mapped.photos[0].pathname).toMatch(/-chair_ros-\.png$/)
  // Tied by name (the variant does not point at it): the composed name holds the composed value
  expect(mapped.photos[0].variantShopifyId).toBe(rose.id)
})

test("a collection the import adds is taken in NFC and by the Collections dialog's rules, named by its handle", () => {
  expect(mapShopifyCollection({ handle: 'pose', title: 'Pose\u0301' })).toEqual({ handle: 'pose', title: 'Pos\u00e9' })
  expect(() => mapShopifyCollection({ handle: 'Bad Handle', title: 'Bad' })).toThrow("Bad Handle: the collection's handle is refused: Use lower-case letters")
  expect(() => mapShopifyCollection({ handle: 'blank', title: ' ' })).toThrow("blank: the collection's title is blank")
  expect(() => mapShopifyCollection({ handle: 'wordy', title: 'x'.repeat(101) })).toThrow("wordy: the collection's title is over 100 characters")
})
