import type { ProductPhoto } from './catalog'
import { EVERY_BOX, photoBoxes, placePhotoIn, shownApart, slideshowPhoto, staysPut, stepBefore, variantPhoto } from './photoOrder'

const photo = (id: string, position: number, variantId: string | null = null, over: Partial<ProductPhoto> = {}): ProductPhoto => ({
  id, url: `/images/kit/${id}.svg`, alt: '', position, isDimensions: false, variantId, optionValues: variantId === null ? [] : [variantId.toUpperCase()], ...over,
})
const variants = [{ id: 'birch', optionValues: ['BIRCH'] }, { id: 'oak', optionValues: ['OAK'] }]
const ids = (photos: readonly ProductPhoto[] | null) => photos?.map((p) => p.id)

// g1 b1 b2 o1 g2 dim b3
const photos: ProductPhoto[] = [
  photo('g1', 0), photo('b1', 1, 'birch'), photo('b2', 2, 'birch'), photo('o1', 3, 'oak'), photo('g2', 4),
  photo('dim', 5, null, { isDimensions: true }), photo('b3', 6, 'birch'),
]

test("photoBoxes: one box a variant in the variants' order, then every option; each in the product's order; the drawing apart", () => {
  const { boxes, drawing } = photoBoxes(photos, variants)
  expect(boxes.map((box) => [box.key, box.variantId, ids(box.photos)])).toEqual([
    ['birch', 'birch', ['b1', 'b2', 'b3']],
    ['oak', 'oak', ['o1']],
    [EVERY_BOX, null, ['g1', 'g2']],
  ])
  expect(drawing?.id).toBe('dim')
})

test('photoBoxes: a photo tied to a variant the product no longer has is with every option; no drawing is null', () => {
  const { boxes, drawing } = photoBoxes([photo('x', 0, 'gone'), photo('y', 1, 'oak')], variants)
  expect(boxes.map((box) => ids(box.photos))).toEqual([[], ['y'], ['x']])
  expect(drawing).toBeNull()
})

// The website's page with a slideshow for each reads what a photo shows (its option values), never its variant
describe('a box is by what the photo shows, tied or not', () => {
  const sized = [{ id: 'ws', optionValues: ['Walnut', 'Small'] }, { id: 'wl', optionValues: ['Walnut', 'Large'] }, { id: 'os', optionValues: ['Oak', 'Small'] }]
  const rows: ProductPhoto[] = [
    photo('tied', 0, 'ws', { optionValues: ['Walnut', 'Small'] }),
    photo('untiedSame', 1, null, { optionValues: [' walnut ', 'SMALL'] }),
    photo('untiedFinish', 2, null, { optionValues: ['Walnut'] }),
    photo('untiedNone', 3, null),
    photo('tiedNoValues', 4, 'os', { optionValues: [] }),
    photo('tiedOtherValues', 5, 'os', { optionValues: ['Walnut', 'Large'] }),
    photo('unknownValues', 6, null, { optionValues: ['Cherry', 'Small'] }),
  ]

  test('photoBoxes: each shape of row', () => {
    const { boxes } = photoBoxes(rows, sized)
    expect(boxes.map((box) => [box.key, ids(box.photos)])).toEqual([
      ['ws', ['tied', 'untiedSame']],
      ['wl', ['tiedOtherValues']],
      ['os', []],
      [EVERY_BOX, ['untiedFinish', 'untiedNone', 'tiedNoValues', 'unknownValues']],
    ])
  })

  test('shownApart: what a photo with every option still shows on the website, or null', () => {
    expect(rows.map((row) => shownApart(row, sized))).toEqual([null, null, ['Walnut'], null, null, null, ['Cherry', 'Small']])
  })

  test("slideshowPhoto: the first of a variant's box, tied or not, never the drawing", () => {
    expect(slideshowPhoto([photo('d', 0, 'ws', { isDimensions: true, optionValues: ['Walnut', 'Small'] }), ...rows], sized, 'ws')?.id).toBe('tied')
    expect(slideshowPhoto(rows.slice(1), sized, 'ws')?.id).toBe('untiedSame')
    expect(slideshowPhoto(rows, sized, 'os')).toBeNull()
  })

  test('placePhotoIn: a move inside its own box changes its place and nothing else: the tie and the values are kept', () => {
    // inside every option: the finish it shows stays (the website files it by that)
    const inEvery = placePhotoIn(rows, 'untiedFinish', { before: null, box: { variantId: null } }, sized)!
    expect(ids(inEvery)).toEqual(['tied', 'untiedSame', 'untiedNone', 'tiedNoValues', 'tiedOtherValues', 'unknownValues', 'untiedFinish'])
    expect(inEvery.find((p) => p.id === 'untiedFinish')).toMatchObject({ variantId: null, optionValues: ['Walnut'] })
    const tiedInEvery = placePhotoIn(rows, 'tiedNoValues', { before: 'untiedFinish', box: { variantId: null } }, sized)!
    expect(tiedInEvery.find((p) => p.id === 'tiedNoValues')).toMatchObject({ variantId: 'os', optionValues: [] })
    // inside a variant's box: an untied one that shows its values stays untied
    const inBox = placePhotoIn(rows, 'untiedSame', { before: 'tied', box: { variantId: 'ws' } }, sized)!
    expect(ids(inBox)!.slice(0, 2)).toEqual(['untiedSame', 'tied'])
    expect(inBox.find((p) => p.id === 'untiedSame')).toMatchObject({ variantId: null, optionValues: [' walnut ', 'SMALL'] })
  })

  test("placePhotoIn: into another box it takes that box's variant and values; last is after that box's last photo by what they show", () => {
    const next = placePhotoIn(rows, 'untiedFinish', { before: null, box: { variantId: 'ws' } }, sized)!
    expect(ids(next)).toEqual(['tied', 'untiedSame', 'untiedFinish', 'untiedNone', 'tiedNoValues', 'tiedOtherValues', 'unknownValues'])
    expect(next.find((p) => p.id === 'untiedFinish')).toMatchObject({ variantId: 'ws', optionValues: ['Walnut', 'Small'] })
    // out to every option: none of either, after the last photo that is with every option
    const out = placePhotoIn(rows, 'tied', { before: null, box: { variantId: null } }, sized)!
    expect(ids(out)).toEqual(['untiedSame', 'untiedFinish', 'untiedNone', 'tiedNoValues', 'tiedOtherValues', 'unknownValues', 'tied'])
    expect(out.find((p) => p.id === 'tied')).toMatchObject({ variantId: null, optionValues: [] })
    // one tied to another variant than the box it shows: moved to the box of its tie, it takes that box's values
    const fixed = placePhotoIn(rows, 'tiedOtherValues', { before: null, box: { variantId: 'os' } }, sized)!
    expect(fixed.find((p) => p.id === 'tiedOtherValues')).toMatchObject({ variantId: 'os', optionValues: ['Oak', 'Small'] })
  })
})

test("variantPhoto: the first tied to the variant in the product's order, never the drawing; null with none", () => {
  expect(variantPhoto(photos, 'birch')?.id).toBe('b1')
  expect(variantPhoto([photo('d', 0, 'oak', { isDimensions: true }), photo('o', 1, 'oak')], 'oak')?.id).toBe('o')
  expect(variantPhoto(photos, 'walnut')).toBeNull()
})

test('placePhotoIn: put just before another, the positions numbered again, nothing else about it changed', () => {
  const next = placePhotoIn(photos, 'b3', { before: 'b1' }, variants)
  expect(ids(next)).toEqual(['g1', 'b3', 'b1', 'b2', 'o1', 'g2', 'dim'])
  expect(next!.map((p) => p.position)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(next![1]).toMatchObject({ variantId: 'birch', optionValues: ['BIRCH'] })
  // one that did not move is the very same object
  expect(next![0]).toBe(photos[0])
})

test('placePhotoIn: last with no box is last of all', () => {
  expect(ids(placePhotoIn(photos, 'g1', { before: null }, variants))).toEqual(['b1', 'b2', 'o1', 'g2', 'dim', 'b3', 'g1'])
  expect(ids(placePhotoIn(photos, 'b3', { before: null }, variants))).toEqual(ids(photos))
})

test("placePhotoIn: into another box, last: after that box's last photo, belonging to it and showing its values", () => {
  const next = placePhotoIn(photos, 'g1', { before: null, box: { variantId: 'oak' } }, variants)
  expect(ids(next)).toEqual(['b1', 'b2', 'o1', 'g1', 'g2', 'dim', 'b3'])
  expect(next!.find((p) => p.id === 'g1')).toMatchObject({ variantId: 'oak', optionValues: ['OAK'] })
})

test('placePhotoIn: into every option it belongs to none and shows none; into an empty box it goes last of all; the drawing never counts as a box photo', () => {
  const toEvery = placePhotoIn(photos, 'b1', { before: null, box: { variantId: null } }, variants)
  expect(ids(toEvery)).toEqual(['g1', 'b2', 'o1', 'g2', 'b1', 'dim', 'b3'])
  expect(toEvery!.find((p) => p.id === 'b1')).toMatchObject({ variantId: null, optionValues: [] })
  const few = [photo('b1', 0, 'birch'), photo('dim', 1, null, { isDimensions: true })]
  expect(ids(placePhotoIn(few, 'b1', { before: null, box: { variantId: 'oak' } }, variants))).toEqual(['dim', 'b1'])
  expect(ids(placePhotoIn(few, 'b1', { before: null, box: { variantId: null } }, variants))).toEqual(['dim', 'b1'])
})

test('placePhotoIn: before a photo in another box takes that box and that place', () => {
  const next = placePhotoIn(photos, 'b2', { before: 'o1', box: { variantId: 'oak' } }, variants)
  expect(ids(next)).toEqual(['g1', 'b1', 'b2', 'o1', 'g2', 'dim', 'b3'])
  expect(next!.find((p) => p.id === 'b2')).toMatchObject({ variantId: 'oak', optionValues: ['OAK'] })
})

test('placePhotoIn: null when the photo, or the one to go before, is not there', () => {
  expect(placePhotoIn(photos, 'nope', { before: null }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', { before: 'nope' }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', { before: 'b1' }, variants)).toBeNull()
})

test('stepBefore: one place earlier or later within a list; null at either end', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  expect(stepBefore(list, 'a', 'earlier')).toBeNull()
  expect(stepBefore(list, 'b', 'earlier')).toEqual({ before: 'a' })
  expect(stepBefore(list, 'a', 'later')).toEqual({ before: 'c' })
  expect(stepBefore(list, 'b', 'later')).toEqual({ before: null })
  expect(stepBefore(list, 'c', 'later')).toBeNull()
  expect(stepBefore(list, 'x', 'later')).toBeNull()
})

test('staysPut: dropped on itself, or just before the photo already after it, or last when it is last', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  expect(staysPut(list, 'a', 'a')).toBe(true)
  expect(staysPut(list, 'a', 'b')).toBe(true)
  expect(staysPut(list, 'c', null)).toBe(true)
  expect(staysPut(list, 'a', 'c')).toBe(false)
  expect(staysPut(list, 'a', null)).toBe(false)
  // from another box it always moves
  expect(staysPut(list, 'x', null)).toBe(false)
})
