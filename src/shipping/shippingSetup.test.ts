import { boxInputOf, boxProblems, boxTextOf, boxesInWords, buyLabel, checkSetup, meaningLine, parcelLimitProblem, parseMeasure, parseSizeText, shippingStateOf, storedModeOf, suggestionFor, summaryOf, TOO_BIG, unsetNote, type BoxText, type SetupInput } from './shippingSetup'

const box = (lengthIn: number, widthIn: number, heightIn: number, weightLb: number) => ({ lengthIn, widthIn, heightIn, weightLb })
const parcel = (...boxes: ReturnType<typeof box>[]) => ({ kind: 'parcel' as const, boxes })
const text = (length: string, width: string, height: string, weight: string): BoxText => ({ length, width, height, weight })

describe('parcelLimitProblem', () => {
  test('a box exactly at each limit goes', () => {
    expect(parcelLimitProblem(box(108, 1, 1, 1))).toBeNull() // 108 + 2*2 = 112, longest at 108
    expect(parcelLimitProblem(box(1, 1, 1, 150))).toBeNull()
    // longest 60, other sides 22.5 + 22.5: 60 + 2*45 = 150 is under; 70 + 2*(12.5+12.5) = 120; 65 + 2*(25+25) = 165 exactly
    expect(parcelLimitProblem(box(65, 25, 25, 10))).toBeNull()
  })
  test('just over the longest side, the length plus girth, or the weight is refused, in the same words', () => {
    expect(parcelLimitProblem(box(108.1, 1, 1, 1))).toBe(TOO_BIG)
    expect(parcelLimitProblem(box(65.1, 25, 25, 10))).toBe(TOO_BIG)
    expect(parcelLimitProblem(box(65, 25, 25.1, 10))).toBe(TOO_BIG)
    expect(parcelLimitProblem(box(1, 1, 1, 150.1))).toBe(TOO_BIG)
  })
  test('the girth uses the two shorter sides whichever order the sides are typed in', () => {
    expect(parcelLimitProblem(box(25, 65, 25, 1))).toBeNull()
    expect(parcelLimitProblem(box(25, 25, 65.1, 1))).toBe(TOO_BIG)
    // the Tall Standard: 77 x 77 x 12 is under 108 on every side and still over 165 by girth
    expect(parcelLimitProblem(box(77, 77, 12, 60))).toBe(TOO_BIG)
  })
})

describe('boxProblems', () => {
  test('a blank or unreadable measure says which', () => {
    expect(boxProblems(boxInputOf(text('', '10', '10', '10')))).toEqual({ fields: { lengthIn: 'Enter the length.' } })
    expect(boxProblems(boxInputOf(text('12', '10', 'tall', '10')))).toEqual({ fields: { heightIn: 'Enter the height.' } })
  })
  test('a box past the carriers is one message on the box, not a bound on a side', () => {
    expect(boxProblems(boxInputOf(text('120', '10', '10', '10')))).toEqual({ fields: {}, box: TOO_BIG })
    expect(boxProblems(boxInputOf(text('10', '10', '10', '151')))).toEqual({ fields: {}, box: TOO_BIG })
  })
  test("the schema's bounds still speak: zero, and a second decimal place", () => {
    expect(boxProblems(boxInputOf(text('0', '10', '10', '10')))?.fields.lengthIn).toBe('Length must be above 0.')
    expect(boxProblems(boxInputOf(text('10', '10.25', '10', '10')))?.fields.widthIn).toBe('Width may have one decimal place.')
    expect(boxProblems(boxInputOf(text('10.5', '10', '10', '10')))).toBeNull()
  })
})

test('parseMeasure reads plain numbers only', () => {
  expect(parseMeasure(' 12.5 ')).toBe(12.5)
  expect(parseMeasure('12.')).toBe(12)
  expect(parseMeasure('.5')).toBe(0.5)
  for (const bad of ['', ' ', '12 in', '1e3', '-4', '1,5', 'abc', '1.2.3']) expect(parseMeasure(bad)).toBeNull()
})

describe('checkSetup', () => {
  const ok = (input: SetupInput) => {
    const result = checkSetup(input)
    if (!result.ok) throw new Error(JSON.stringify(result.fields))
    return result.plan
  }
  const group = (value: string | null, ...boxes: BoxText[]) => ({ value, boxes: boxes.map(boxInputOf) })

  test('one list for the whole product writes the product and no variant', () => {
    const plan = ok({ kind: 'parcel', differBy: null, groups: [group(null, text('20', '10', '8', '12.5'))] })
    expect(plan).toEqual({ product: parcel(box(20, 10, 8, 12.5)), differBy: null, groups: [] })
  })
  test('a list for each value writes each, and the product keeps the first as its own', () => {
    const plan = ok({ kind: 'parcel', differBy: 1, groups: [group('Small', text('20', '10', '8', '12')), group('Large', text('30', '10', '8', '20'), text('5', '5', '5', '2'))] })
    expect(plan.differBy).toBe(1)
    expect(plan.product).toEqual(parcel(box(20, 10, 8, 12)))
    expect(plan.groups.map((g) => g.value)).toEqual(['Small', 'Large'])
    expect(plan.groups[1].shipping).toEqual(parcel(box(30, 10, 8, 20), box(5, 5, 5, 2)))
  })
  test('freight is a price in cents, for the whole product', () => {
    expect(ok({ kind: 'freight', priceCents: 35000 })).toEqual({ product: { kind: 'freight', priceCents: 35000 }, differBy: null, groups: [] })
    expect(ok({ kind: 'freight', priceCents: 0 }).product).toEqual({ kind: 'freight', priceCents: 0 })
  })
  test('a bad freight price says why', () => {
    expect(checkSetup({ kind: 'freight', priceCents: null })).toEqual({ ok: false, fields: { priceCents: 'Enter the price.' } })
    expect(checkSetup({ kind: 'freight', priceCents: -1 })).toEqual({ ok: false, fields: { priceCents: 'The price cannot be below $0.' } })
    expect(checkSetup({ kind: 'freight', priceCents: 10_000_001 })).toEqual({ ok: false, fields: { priceCents: 'Keep the price to $100,000 or less.' } })
    expect(checkSetup({ kind: 'freight', priceCents: 10_000_000 }).ok).toBe(true)
  })
  test('a too-big box is refused where it is, a good one beside it is not marked', () => {
    const result = checkSetup({ kind: 'parcel', differBy: null, groups: [group(null, text('20', '10', '8', '12'), text('77', '77', '12', '60'))] })
    expect(result).toEqual({ ok: false, fields: { 'groups.0.boxes.1': TOO_BIG } })
  })
  test('the number of boxes: none, or more than ten', () => {
    expect(checkSetup({ kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [] }] })).toEqual({ ok: false, fields: { 'groups.0': 'Add at least one box.' } })
    const eleven = Array.from({ length: 11 }, () => text('1', '1', '1', '1'))
    expect(checkSetup({ kind: 'parcel', differBy: null, groups: [group(null, ...eleven)] })).toEqual({ ok: false, fields: { 'groups.0': 'At most 10 boxes.' } })
    expect(checkSetup({ kind: 'parcel', differBy: null, groups: [group(null, ...eleven.slice(0, 10))] }).ok).toBe(true)
  })
  test('the groups agree with how it differs: one unnamed list for the same boxes, a named list each otherwise', () => {
    const one = text('1', '1', '1', '1')
    expect(checkSetup({ kind: 'parcel', differBy: null, groups: [group('Small', one)] }).ok).toBe(false)
    expect(checkSetup({ kind: 'parcel', differBy: null, groups: [group(null, one), group(null, one)] }).ok).toBe(false)
    expect(checkSetup({ kind: 'parcel', differBy: 0, groups: [group(null, one)] }).ok).toBe(false)
    expect(checkSetup({ kind: 'parcel', differBy: 0, groups: [group('S', one), group('S', one)] }).ok).toBe(false)
    expect(checkSetup({ kind: 'parcel', differBy: 0, groups: [] }).ok).toBe(false)
  })
  test('a problem in the second group is marked in the second group', () => {
    const result = checkSetup({ kind: 'parcel', differBy: 0, groups: [group('S', text('1', '1', '1', '1')), group('L', text('', '1', '1', '1'))] })
    expect(result).toEqual({ ok: false, fields: { 'groups.1.boxes.0.lengthIn': 'Enter the length.' } })
  })
})

describe('parseSizeText', () => {
  test.each([
    ['28 x 18 x 29 inches', [28, 18, 29]],
    ['28 x 18 x 29 inches ', [28, 18, 29]],
    ['20 x 36 x 18 in', [20, 36, 18]],
    ['1 x 2 x 1 ft', [12, 24, 12]],
    ['2.5 x 1 x 1 feet', [30, 12, 12]],
    ['20 × 36 × 18 in.', [20, 36, 18]],
    ['20" x 36" x 18"', [20, 36, 18]],
    ['20 in x 36 in x 18 in', [20, 36, 18]],
  ])('%s is plain', (size, sides) => {
    expect(parseSizeText(size)).toEqual(sides)
  })
  test.each([
    ['no unit, so no guess', '45L x 24H x 10D'],
    ['plain numbers with no unit', '45 x 24 x 10'],
    ['several lines', '**SMALL: **\nLength: 42"   Height: 19"   Depth: 11"\n\n**MEDIUM:**\nLength: 42"   Height: 26"   Depth: 11"'],
    ['several sizes', '20 x 10 x 5 in\n30 x 10 x 5 in'],
    ['empty', ''],
    ['a sentence', 'Flip the piece to reverse side lengths.'],
    ['two sides', '20 x 36 in'],
    ['mixed units', '20 in x 3 ft x 18 in'],
    ['a zero side', '0 x 5 x 5 in'],
    ['a line break inside it', '20 x 36 x\n18 in'],
    ['a line break before the unit', '20 x 36 x 18\nin'],
    ['a long run of spaces', `20${' '.repeat(5000)}x 36 x 18 in`],
  ])('%s is not', (_what, size) => {
    expect(parseSizeText(size)).toBeNull()
  })
})

describe('suggestionFor', () => {
  const variants = (values: string[][], weights: (number | null)[]) => values.map((optionValues, i) => ({ optionValues, weightLb: weights[i] }))

  test('a plain size gets 2 in on each side, and the weight comes from the variants', () => {
    expect(suggestionFor({ sizeText: '28 x 18 x 29 inches ', optionNames: ['Color'], variants: variants([['A'], ['B']], [25, 25]) })).toEqual({
      differBy: null,
      groups: [{ value: null, box: text('30', '20', '31', '25') }],
    })
  })
  test('feet are changed to inches before the 2 in', () => {
    expect(suggestionFor({ sizeText: '1 x 2 x 1 ft', optionNames: [], variants: variants([[]], [50]) }).groups[0].box).toEqual(text('14', '26', '14', '50'))
  })
  test('a size that is not plain leaves the sides blank, and no weight leaves the weight blank', () => {
    expect(suggestionFor({ sizeText: '45L x 24H x 10D', optionNames: [], variants: variants([[]], [null]) }).groups[0].box).toEqual(text('', '', '', ''))
    expect(suggestionFor({ sizeText: '', optionNames: [], variants: variants([[]], [0]) }).groups[0].box).toEqual(text('', '', '', ''))
  })
  test('weights that differ and line up with one option open by that option, each value with its weight', () => {
    // The Shoe Rack: weights follow Size, not Color
    const all = variants(
      [['Birch', 'Small'], ['Birch', 'Medium'], ['Birch', 'Large'], ['Oak', 'Small'], ['Oak', 'Medium'], ['Oak', 'Large']],
      [25, 35, 45, 25, 35, 45],
    )
    const suggestion = suggestionFor({ sizeText: 'Length: 42"', optionNames: ['Color', 'Size'], variants: all })
    expect(suggestion.differBy).toBe(1)
    expect(suggestion.groups.map((g) => [g.value, g.box.weight])).toEqual([['Small', '25'], ['Medium', '35'], ['Large', '45']])
  })
  test('weights that line up with two options are not guessed: one box, no weight', () => {
    // Color and Size move together here, so either could be the one
    const all = variants([['Birch', 'Small'], ['Oak', 'Large']], [25, 45])
    expect(suggestionFor({ sizeText: '', optionNames: ['Color', 'Size'], variants: all })).toEqual({ differBy: null, groups: [{ value: null, box: text('', '', '', '') }] })
  })
  test('weights that line up with no option are not guessed either', () => {
    const all = variants([['A', 'S'], ['A', 'L'], ['B', 'S'], ['B', 'L']], [10, 20, 20, 10])
    expect(suggestionFor({ sizeText: '1 x 1 x 1 ft', optionNames: ['Color', 'Size'], variants: all })).toEqual({ differBy: null, groups: [{ value: null, box: text('14', '14', '14', '') }] })
  })
  test('with each value of one option in its own place, the sides are in every box', () => {
    const suggestion = suggestionFor({ sizeText: '10 x 10 x 10 in', optionNames: ['Size'], variants: variants([['S'], ['L']], [5, 9]) })
    expect(suggestion.groups).toEqual([{ value: 'S', box: text('12', '12', '12', '5') }, { value: 'L', box: text('12', '12', '12', '9') }])
  })
})

describe('storedModeOf', () => {
  const v = (id: string, optionValues: string[], shipping: unknown = null) => ({ id, optionValues, shipping })
  const small = parcel(box(10, 10, 10, 5))
  const large = parcel(box(20, 10, 10, 9))

  test('nothing stored is not set; a stored value that is not valid is not set', () => {
    expect(storedModeOf({ optionNames: ['Size'], shipping: null, variants: [v('1', ['S'])] })).toEqual({ mode: 'unset' })
    expect(storedModeOf({ optionNames: ['Size'], shipping: { kind: 'parcel', boxes: [] }, variants: [v('1', ['S'])] })).toEqual({ mode: 'unset' })
  })
  test('no override on any variant: the same boxes, or freight', () => {
    expect(storedModeOf({ optionNames: ['Size'], shipping: small, variants: [v('1', ['S']), v('2', ['L'])] })).toEqual({ mode: 'same', boxes: small.boxes })
    expect(storedModeOf({ optionNames: [], shipping: { kind: 'freight', priceCents: 500 }, variants: [v('1', [])] })).toEqual({ mode: 'freight', priceCents: 500 })
  })
  test('overrides that agree within each value of one option are by that option, in the variants order', () => {
    const product = {
      optionNames: ['Color', 'Size'],
      shipping: small,
      variants: [v('1', ['Birch', 'Small'], small), v('2', ['Birch', 'Large'], large), v('3', ['Oak', 'Small'], small), v('4', ['Oak', 'Large'], large)],
    }
    expect(storedModeOf(product)).toEqual({ mode: 'by', optionIndex: 1, groups: [{ value: 'Small', boxes: small.boxes }, { value: 'Large', boxes: large.boxes }] })
  })
  test('overrides that disagree within a value of every option are by hand, each variant told', () => {
    const product = {
      optionNames: ['Color', 'Size'],
      shipping: small,
      variants: [v('1', ['Birch', 'Small'], small), v('2', ['Birch', 'Large'], large), v('3', ['Oak', 'Small'], large), v('4', ['Oak', 'Large'], small)],
    }
    expect(storedModeOf(product)).toEqual({
      mode: 'hand',
      rows: [
        { id: '1', title: 'Birch / Small', summary: '1 box, 5 lb' },
        { id: '2', title: 'Birch / Large', summary: '1 box, 9 lb' },
        { id: '3', title: 'Oak / Small', summary: '1 box, 9 lb' },
        { id: '4', title: 'Oak / Large', summary: '1 box, 5 lb' },
      ],
    })
  })
  test('overrides on only some variants, an invalid one, a freight product with overrides, or overrides that agree under two options are by hand', () => {
    expect(storedModeOf({ optionNames: ['Size'], shipping: small, variants: [v('1', ['S'], small), v('2', ['L'])] }).mode).toBe('hand')
    expect(storedModeOf({ optionNames: ['Size'], shipping: small, variants: [v('1', ['S'], small), v('2', ['L'], { kind: 'parcel' })] }).mode).toBe('hand')
    expect(storedModeOf({ optionNames: ['Size'], shipping: { kind: 'freight', priceCents: 5 }, variants: [v('1', ['S'], small), v('2', ['L'], large)] }).mode).toBe('hand')
    expect(storedModeOf({ optionNames: ['Color', 'Size'], shipping: small, variants: [v('1', ['A', 'S'], small), v('2', ['B', 'L'], small)] }).mode).toBe('hand')
    expect(storedModeOf({ optionNames: [], shipping: null, variants: [v('1', [], small)] }).mode).toBe('hand')
  })
  test('one option whose overrides are all alike is by that option', () => {
    expect(storedModeOf({ optionNames: ['Size'], shipping: small, variants: [v('1', ['S'], small), v('2', ['L'], small)] }).mode).toBe('by')
  })
})

test('summaryOf says what a stored value is in a few words', () => {
  expect(summaryOf(null)).toBe("Uses the product's shipping")
  expect(summaryOf({ kind: 'freight', priceCents: 35000 })).toBe('Freight, $350')
  expect(summaryOf({ kind: 'freight', priceCents: 35050 })).toBe('Freight, $350.50')
  expect(summaryOf(parcel(box(1, 1, 1, 30), box(1, 1, 1, 40.5)))).toBe('2 boxes, 70.5 lb')
  expect(summaryOf({ kind: 'bogus' })).toBe('Not valid')
})

test('meaningLine says the count and the total weight, and leaves the weight out until every box has one', () => {
  expect(meaningLine([text('1', '1', '1', '30'), text('1', '1', '1', '40')])).toBe('Ships as 2 boxes, 70 lb in all. Each one a customer buys ships as these boxes.')
  expect(meaningLine([text('1', '1', '1', '35')])).toBe('Ships as 1 box, 35 lb. Each one a customer buys ships as this box.')
  expect(meaningLine([text('1', '1', '1', '30'), text('1', '1', '1', '')])).toBe('Ships as 2 boxes. Each one a customer buys ships as these boxes.')
})

describe('the list', () => {
  const small = parcel(box(10, 10, 10, 5))
  test('a product is not set when any variant resolves to nothing, or it has none', () => {
    expect(shippingStateOf(null, [null])).toBe('not_set')
    expect(shippingStateOf(small, [null, null])).toBe('parcel')
    expect(shippingStateOf(null, [small, null])).toBe('not_set')
    expect(shippingStateOf(small, [])).toBe('not_set')
    expect(shippingStateOf({ kind: 'parcel', boxes: [] }, [null])).toBe('not_set')
  })
  test('a variant override that is not valid is not set, never the product', () => {
    expect(shippingStateOf(small, [{ kind: 'parcel' }])).toBe('not_set')
  })
  test('freight, and a product that mixes by hand', () => {
    expect(shippingStateOf({ kind: 'freight', priceCents: 1 }, [null])).toBe('freight')
    expect(shippingStateOf(small, [null, { kind: 'freight', priceCents: 1 }])).toBe('mixed')
  })
  test('the count line counts only what is on the website and links to the first', () => {
    const products = [
      { id: 'a', onWebsite: false, state: 'not_set' as const },
      { id: 'b', onWebsite: true, state: 'not_set' as const },
      { id: 'c', onWebsite: true, state: 'parcel' as const },
      { id: 'd', onWebsite: true, state: 'not_set' as const },
      { id: 'e', onWebsite: true, state: 'not_set' as const },
    ]
    expect(unsetNote(products)).toEqual({ firstId: 'b', lead: '3 products on the website have no shipping set.', rest: "They can't be bought until they do." })
    expect(unsetNote(products.filter((p) => p.id !== 'd' && p.id !== 'e'))).toEqual({ firstId: 'b', lead: '1 product on the website has no shipping set.', rest: "It can't be bought until it does." })
    expect(unsetNote(products.filter((p) => p.id === 'a' || p.id === 'c'))).toBeNull()
  })
})

describe('boxesInWords: the boxes the products give, as the order page says them', () => {
  const box = { length: '40', width: '20', height: '8', weight: '35' }
  test('no box says nothing', () => {
    expect(boxesInWords([])).toEqual([])
  })
  test('one box is one line', () => {
    expect(boxesInWords([box])).toEqual(['1 box, 40 × 20 × 8 in, 35 lb, from the product'])
  })
  test('several alike are said once', () => {
    expect(boxesInWords([box, { ...box }, { ...box }])).toEqual(['3 boxes, each 40 × 20 × 8 in, 35 lb, from the product'])
  })
  test('several that differ are counted, then a line each', () => {
    expect(boxesInWords([box, { length: '12', width: '10', height: '6', weight: '4.5' }])).toEqual(['2 boxes, from the product', 'Box 1: 40 × 20 × 8 in, 35 lb', 'Box 2: 12 × 10 × 6 in, 4.5 lb'])
  })
  test('more than one line gave them: from the products', () => {
    expect(boxesInWords([box], 2)[0]).toBe('1 box, 40 × 20 × 8 in, 35 lb, from the products')
    expect(boxesInWords([box, box], 2)[0]).toBe('2 boxes, each 40 × 20 × 8 in, 35 lb, from the products')
  })
})

describe("a box's link", () => {
  const url = 'https://www.uline.com/Product/Detail/S-19096/Corrugated-Boxes-200-Test/48-x-12-x-6-Long-Corrugated-Boxes'
  const typed = { length: '48', width: '12', height: '6', weight: '30' }

  test('is read trimmed, and a blank one is no link at all', () => {
    expect(boxInputOf({ ...typed, buyUrl: ` ${url} ` })).toEqual({ lengthIn: 48, widthIn: 12, heightIn: 6, weightLb: 30, buyUrl: url })
    expect(boxInputOf({ ...typed, buyUrl: '  ' })).toEqual({ lengthIn: 48, widthIn: 12, heightIn: 6, weightLb: 30 })
  })

  test('comes back as typed text, and is left out when there is none', () => {
    const box = { lengthIn: 48, widthIn: 12, heightIn: 6, weightLb: 30 }
    expect(boxTextOf({ ...box, buyUrl: url })).toEqual({ ...typed, buyUrl: url })
    expect(boxTextOf(box)).toEqual(typed)
  })

  test('is saved with the box, and a bad one is marked by its own key', () => {
    const save = (buyUrl: string) => checkSetup({ kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [boxInputOf({ ...typed, buyUrl })] }] })
    expect(save(url)).toMatchObject({ ok: true, plan: { product: { boxes: [{ buyUrl: url }] } } })
    expect(save('uline.com/S-19096')).toEqual({ ok: false, fields: { 'groups.0.boxes.0.buyUrl': 'The link must start with https://.' } })
  })

  test('is named by its Uline number and the words of its address, or by its site', () => {
    expect(buyLabel(url)).toBe('Uline S-19096, 48 x 12 x 6 Long Corrugated Boxes')
    expect(buyLabel('https://www.uline.com/Product/Detail/S-19096')).toBe('Uline S-19096')
    expect(buyLabel('https://www.uline.com/BL_2104/Long-Boxes')).toBe('Uline')
    expect(buyLabel('https://www.example.com/box/12')).toBe('example.com')
    expect(buyLabel('javascript:alert(1)')).toBeNull()
  })
})
