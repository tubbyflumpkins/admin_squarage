import { initialDraft, listsOf, pickDifferBy, suggestionFilled, toSetupInput, withList, type CardProduct } from './shippingDraft'
import { BLANK_BOX } from './shippingSetup'

const box = (lengthIn: number, widthIn: number, heightIn: number, weightLb: number) => ({ lengthIn, widthIn, heightIn, weightLb })
const parcel = (...boxes: ReturnType<typeof box>[]) => ({ kind: 'parcel' as const, boxes })
const v = (id: string, optionValues: string[], shipping: unknown = null, weightLb: number | null = 10) => ({ id, optionValues, shipping, weightLb })
const rack = (variants: ReturnType<typeof v>[], over: Partial<CardProduct> = {}): CardProduct => ({ optionNames: ['Color', 'Size'], shipping: null, sizeText: '', variants, ...over })
const text = (length: string, width: string, height: string, weight: string) => ({ length, width, height, weight })

const two = [v('1', ['Birch', 'Small']), v('2', ['Birch', 'Large']), v('3', ['Oak', 'Small']), v('4', ['Oak', 'Large'])]

test('a product never set opens with nothing chosen and the suggestion ready', () => {
  const draft = initialDraft(rack(two, { sizeText: '10 x 10 x 10 in' }))!
  expect(draft.kind).toBeNull()
  expect(draft.suggested).toBe(true)
  expect(draft.differBy).toBeNull()
  expect(listsOf(draft)).toEqual([{ value: null, boxes: [text('12', '12', '12', '10')] }])
  expect(suggestionFilled(draft)).toBe(true)
})

test('a suggestion with weights that follow one option is ready by that option', () => {
  const weighted = [v('1', ['Birch', 'Small'], null, 25), v('2', ['Birch', 'Large'], null, 45), v('3', ['Oak', 'Small'], null, 25), v('4', ['Oak', 'Large'], null, 45)]
  const draft = initialDraft(rack(weighted))!
  expect(draft.differBy).toBe(1)
  expect(listsOf(draft).map((group) => [group.value, group.boxes[0].weight])).toEqual([['Small', '25'], ['Large', '45']])
  expect(draft.same[0].weight).toBe('25')
})

test('nothing in the suggestion is not marked as one', () => {
  const draft = initialDraft(rack([v('1', ['A', 'B'], null, null)]))!
  expect(suggestionFilled(draft)).toBe(false)
})

test('stored boxes open as boxes, not as a suggestion; freight opens as freight; by hand opens as nothing to edit', () => {
  const same = initialDraft(rack(two, { shipping: parcel(box(20, 10, 8.5, 12)) }))!
  expect(same).toMatchObject({ kind: 'parcel', differBy: null, suggested: false, same: [text('20', '10', '8.5', '12')] })
  expect(initialDraft(rack(two, { shipping: { kind: 'freight', priceCents: 35000 } }))).toMatchObject({ kind: 'freight', freightCents: 35000, suggested: false })
  const by = initialDraft(
    rack([v('1', ['Birch', 'Small'], parcel(box(1, 1, 1, 1))), v('2', ['Birch', 'Large'], parcel(box(2, 2, 2, 2))), v('3', ['Oak', 'Small'], parcel(box(1, 1, 1, 1))), v('4', ['Oak', 'Large'], parcel(box(2, 2, 2, 2)))], { shipping: parcel(box(1, 1, 1, 1)) }),
  )!
  expect(by.differBy).toBe(1)
  expect(listsOf(by).map((group) => group.value)).toEqual(['Small', 'Large'])
  expect(initialDraft(rack([v('1', ['Birch', 'Small'], parcel(box(1, 1, 1, 1))), v('2', ['Birch', 'Large'])]))).toBeNull()
})

describe('picking what the boxes differ by', () => {
  const same = initialDraft(rack(two, { shipping: parcel(box(20, 10, 8, 12)) }))!

  test('the first time, each value starts from the boxes showing; going back keeps the first value', () => {
    const by = pickDifferBy(same, 1, two)
    expect(listsOf(by).map((group) => group.value)).toEqual(['Small', 'Large'])
    expect(listsOf(by)[1].boxes).toEqual([text('20', '10', '8', '12')])
    const edited = withList(by, 1, [text('30', '10', '8', '20'), text('1', '1', '1', '1')])
    const back = pickDifferBy(edited, null, two)
    expect(back.differBy).toBeNull()
    expect(back.same).toEqual([text('20', '10', '8', '12')])
    // picked again, what was typed there is back
    expect(listsOf(pickDifferBy(back, 1, two))[1].boxes).toHaveLength(2)
  })
  test('another option has its own lists', () => {
    const color = pickDifferBy(pickDifferBy(same, 1, two), 0, two)
    expect(listsOf(color).map((group) => group.value)).toEqual(['Birch', 'Oak'])
  })
  test('the same pick changes nothing', () => {
    expect(pickDifferBy(same, null, two)).toBe(same)
  })
  test('the lists are copies: typing in one value leaves the others', () => {
    const by = pickDifferBy(same, 1, two)
    const edited = withList(by, 0, [text('99', '9', '9', '9')])
    expect(listsOf(edited)[1].boxes).toEqual([text('20', '10', '8', '12')])
    expect(same.same).toEqual([text('20', '10', '8', '12')])
  })
})

test('what a save sends is the lists as numbers, a blank measure as null, or the freight price', () => {
  const draft = { ...initialDraft(rack(two, { shipping: parcel(box(20, 10, 8, 12)) }))!, same: [text('20', '10', '', '12')] }
  expect(toSetupInput(draft)).toEqual({ kind: 'parcel', differBy: null, groups: [{ value: null, boxes: [{ lengthIn: 20, widthIn: 10, heightIn: null, weightLb: 12 }] }] })
  expect(toSetupInput({ ...draft, kind: 'freight', freightCents: 500 })).toEqual({ kind: 'freight', priceCents: 500 })
  expect(BLANK_BOX).toEqual(text('', '', '', ''))
})
