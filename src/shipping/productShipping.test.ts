import { MAX_BOXES, boxesFor, parseProductShipping, productShippingSchema, resolveShipping, shippedLines } from './productShipping'

const box = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const parcel = { kind: 'parcel', boxes: [box] }
const accepts = (value: unknown) => productShippingSchema.safeParse(value).success

describe('the schema', () => {
  test('a parcel product: 1 to 10 boxes', () => {
    expect(accepts(parcel)).toBe(true)
    expect(accepts({ kind: 'parcel', boxes: Array(MAX_BOXES).fill(box) })).toBe(true)
    expect(accepts({ kind: 'parcel', boxes: Array(MAX_BOXES + 1).fill(box) })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [] })).toBe(false)
    expect(accepts({ kind: 'parcel' })).toBe(false)
  })

  test('each side above 0 and at most 108 in', () => {
    for (const side of ['lengthIn', 'widthIn', 'heightIn']) {
      expect(accepts({ kind: 'parcel', boxes: [{ ...box, [side]: 108 }] })).toBe(true)
      expect(accepts({ kind: 'parcel', boxes: [{ ...box, [side]: 0.1 }] })).toBe(true)
      expect(accepts({ kind: 'parcel', boxes: [{ ...box, [side]: 108.1 }] })).toBe(false)
      expect(accepts({ kind: 'parcel', boxes: [{ ...box, [side]: 0 }] })).toBe(false)
      expect(accepts({ kind: 'parcel', boxes: [{ ...box, [side]: -1 }] })).toBe(false)
    }
  })

  test('weight above 0 and at most 150 lb', () => {
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: 150 }] })).toBe(true)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: 150.1 }] })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: 0 }] })).toBe(false)
  })

  test('one decimal place at most, and only numbers', () => {
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, lengthIn: 12.5, weightLb: 1.1 }] })).toBe(true)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, lengthIn: 12.25 }] })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: 3.05 }] })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: '35' }] })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: Number.NaN }] })).toBe(false)
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, weightLb: Infinity }] })).toBe(false)
  })

  test('unknown keys are refused', () => {
    expect(accepts({ kind: 'parcel', boxes: [{ ...box, extra: 1 }] })).toBe(false)
    expect(accepts({ ...parcel, extra: 1 })).toBe(false)
  })

  test('freight: whole cents from 0 to 10,000,000', () => {
    expect(accepts({ kind: 'freight', priceCents: 0 })).toBe(true)
    expect(accepts({ kind: 'freight', priceCents: 10_000_000 })).toBe(true)
    expect(accepts({ kind: 'freight', priceCents: 10_000_001 })).toBe(false)
    expect(accepts({ kind: 'freight', priceCents: -1 })).toBe(false)
    expect(accepts({ kind: 'freight', priceCents: 12.5 })).toBe(false)
    expect(accepts({ kind: 'freight', priceCents: '500' })).toBe(false)
    expect(accepts({ kind: 'freight' })).toBe(false)
    expect(accepts({ kind: 'pallet', priceCents: 5 })).toBe(false)
  })
})

describe('the resolver', () => {
  const freight = { kind: 'freight', priceCents: 50_000 }

  test("the variant's value over the product's", () => {
    expect(resolveShipping(freight, parcel)).toEqual(freight)
    expect(resolveShipping(parcel, freight)).toEqual(parcel)
  })

  test("the product's when the variant has none", () => {
    expect(resolveShipping(null, parcel)).toEqual(parcel)
    expect(resolveShipping(undefined, freight)).toEqual(freight)
  })

  test('not set when neither is, or the value is not valid', () => {
    expect(resolveShipping(null, null)).toBeNull()
    expect(resolveShipping(undefined, undefined)).toBeNull()
    expect(resolveShipping(null, { kind: 'parcel', boxes: [] })).toBeNull()
    // A variant's value that is set but broken is not the product's: it is not set
    expect(resolveShipping({ kind: 'parcel', boxes: [] }, parcel)).toBeNull()
    expect(parseProductShipping('parcel')).toBeNull()
  })

  test('lines are resolved against their own rows; a line with no ids is not set', () => {
    const rows = { variants: new Map<string, unknown>([['v2', freight]]), products: new Map<string, unknown>([['p1', parcel], ['p2', parcel]]) }
    expect(
      shippedLines(
        [
          { variantId: 'v1', productId: 'p1', quantity: 1 },
          { variantId: 'v2', productId: 'p2', quantity: 3 },
          { variantId: null, productId: null, quantity: 1 },
        ],
        rows,
      ),
    ).toEqual([
      { quantity: 1, shipping: parcel },
      { quantity: 3, shipping: freight },
      { quantity: 1, shipping: null },
    ])
  })

  test('n units are n times the boxes', () => {
    const two = { kind: 'parcel' as const, boxes: [box, { ...box, weightLb: 10 }] }
    expect(boxesFor(two, 3)).toHaveLength(6)
    expect(boxesFor(two, 1)).toEqual(two.boxes)
  })
})

describe('where a box is bought', () => {
  const box = { lengthIn: 48, widthIn: 12, heightIn: 6, weightLb: 30 }
  const parcel = (buyUrl: unknown) => ({ kind: 'parcel', boxes: [{ ...box, buyUrl }] })
  const url = 'https://www.uline.com/Product/Detail/S-19096'

  test('a box may hold the https page it is bought on, and needs none', () => {
    expect(parseProductShipping(parcel(url))).toEqual(parcel(url))
    expect(parseProductShipping({ kind: 'parcel', boxes: [box] })).toEqual({ kind: 'parcel', boxes: [box] })
  })

  test('an address a link may not open is refused', () => {
    for (const bad of ['', 'http://www.uline.com/', 'javascript:alert(1)', 'uline.com', `https://a.com/${'x'.repeat(500)}`, 7]) expect(parseProductShipping(parcel(bad))).toBeNull()
  })

  test('the boxes a carrier is asked about never carry it', () => {
    expect(boxesFor({ kind: 'parcel', boxes: [{ ...box, buyUrl: url }] }, 2)).toEqual([box, box])
  })
})
