import type { ProductPhoto } from './catalog'
import { EVERY_BOX, leftAsMoved, photoBoxes, placePhotoIn, shownApart, slideshowPhoto, staysPut, stepBefore, undoOf, variantPhoto } from './photoOrder'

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
    // every option holds places 2, 3, 4 and 6; the photo at 5 is another box's and stays
    expect(ids(inEvery)).toEqual(['tied', 'untiedSame', 'untiedNone', 'tiedNoValues', 'unknownValues', 'tiedOtherValues', 'untiedFinish'])
    expect(inEvery.find((p) => p.id === 'untiedFinish')).toMatchObject({ variantId: null, optionValues: ['Walnut'] })
    const tiedInEvery = placePhotoIn(rows, 'tiedNoValues', { before: 'untiedFinish', box: { variantId: null } }, sized)!
    expect(tiedInEvery.find((p) => p.id === 'tiedNoValues')).toMatchObject({ variantId: 'os', optionValues: [] })
    // inside a variant's box: an untied one that shows its values stays untied
    const inBox = placePhotoIn(rows, 'untiedSame', { before: 'tied', box: { variantId: 'ws' } }, sized)!
    expect(ids(inBox)!.slice(0, 2)).toEqual(['untiedSame', 'tied'])
    expect(inBox.find((p) => p.id === 'untiedSame')).toMatchObject({ variantId: null, optionValues: [' walnut ', 'SMALL'] })
  })

  test("placePhotoIn: into another box it takes that box's variant and values, where it is; a place there is among the photos that show that box's values", () => {
    const next = placePhotoIn(rows, 'untiedFinish', { box: { variantId: 'ws' } }, sized)!
    expect(ids(next)).toEqual(ids(rows))
    expect(next.find((p) => p.id === 'untiedFinish')).toMatchObject({ variantId: 'ws', optionValues: ['Walnut', 'Small'] })
    // first of that slideshow: before the tied one, among places 0, 1 and 2 (the untied one that shows the same is of the box)
    expect(ids(placePhotoIn(rows, 'untiedFinish', { before: 'tied', box: { variantId: 'ws' } }, sized))).toEqual(['untiedFinish', 'tied', 'untiedSame', 'untiedNone', 'tiedNoValues', 'tiedOtherValues', 'unknownValues'])
    // out to every option: none of either
    const out = placePhotoIn(rows, 'tied', { box: { variantId: null } }, sized)!
    expect(ids(out)).toEqual(ids(rows))
    expect(out.find((p) => p.id === 'tied')).toMatchObject({ variantId: null, optionValues: [] })
    // one tied to another variant than the box it shows: moved to the box of its tie, it takes that box's values
    const fixed = placePhotoIn(rows, 'tiedOtherValues', { box: { variantId: 'os' } }, sized)!
    expect(fixed.find((p) => p.id === 'tiedOtherValues')).toMatchObject({ variantId: 'os', optionValues: ['Oak', 'Small'] })
  })

  test('a photo in a shape the page cannot make (untied, showing a finish alone) is made regular by a move to another box: moved back it shows nothing', () => {
    const there = placePhotoIn(rows, 'untiedFinish', { box: { variantId: 'ws' } }, sized)!
    const back = placePhotoIn(there, 'untiedFinish', { box: { variantId: null } }, sized)!
    expect(back.find((p) => p.id === 'untiedFinish')).toMatchObject({ variantId: null, optionValues: [], position: 2 })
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

test("placePhotoIn: to another box it keeps its place in the product's order: only what it belongs to and shows changes; moved back, every row is as it was", () => {
  const next = placePhotoIn(photos, 'g1', { box: { variantId: 'oak' } }, variants)!
  expect(ids(next)).toEqual(ids(photos))
  expect(next[0]).toMatchObject({ id: 'g1', position: 0, variantId: 'oak', optionValues: ['OAK'] })
  // nothing else is touched: every other photo is the very same object
  expect(next.slice(1).every((p, at) => p === photos[at + 1])).toBe(true)
  expect(placePhotoIn(next, 'g1', { box: { variantId: null } }, variants)).toEqual(photos)
  // into every option: none of either, where it is
  const toEvery = placePhotoIn(photos, 'b1', { box: { variantId: null } }, variants)!
  expect(ids(toEvery)).toEqual(ids(photos))
  expect(toEvery[1]).toMatchObject({ id: 'b1', variantId: null, optionValues: [] })
  expect(placePhotoIn(toEvery, 'b1', { box: { variantId: 'birch' } }, variants)).toEqual(photos)
  // already in that box: nothing changes at all
  expect(placePhotoIn(photos, 'b1', { box: { variantId: 'birch' } }, variants)).toEqual(photos)
})

test("placePhotoIn: a place among its box's photos rearranges that box's photos among the places they hold; no other photo moves; the reverse puts every row back", () => {
  // birch holds places 1, 2 and 6: b3 to the front of them
  const next = placePhotoIn(photos, 'b3', { before: 'b1', box: { variantId: 'birch' } }, variants)!
  expect(ids(next)).toEqual(['g1', 'b3', 'b1', 'o1', 'g2', 'dim', 'b2'])
  expect(next.map((p) => p.position)).toEqual([0, 1, 2, 3, 4, 5, 6])
  for (const still of ['g1', 'o1', 'g2', 'dim']) expect(next.find((p) => p.id === still)).toBe(photos.find((p) => p.id === still))
  expect(placePhotoIn(next, 'b3', { before: null, box: { variantId: 'birch' } }, variants)).toEqual(photos)
  // every option's photos are apart (places 0 and 4), with other boxes' between: still only they move
  const swapped = placePhotoIn(photos, 'g2', { before: 'g1', box: { variantId: null } }, variants)!
  expect(ids(swapped)).toEqual(['g2', 'b1', 'b2', 'o1', 'g1', 'dim', 'b3'])
  expect(placePhotoIn(swapped, 'g2', { before: null, box: { variantId: null } }, variants)).toEqual(photos)
  // last when it is last, and before the one already after it: nothing changes
  expect(placePhotoIn(photos, 'b3', { before: null, box: { variantId: 'birch' } }, variants)).toEqual(photos)
  expect(placePhotoIn(photos, 'b1', { before: 'b2', box: { variantId: 'birch' } }, variants)).toEqual(photos)
})

test("placePhotoIn: to another box AND a place in it (Choose photo: first of that slideshow): it joins the box, then the box's photos with it share the places they hold", () => {
  // b1 (place 1) to oak, last: oak then holds places 1 and 3, o1 first
  const last = placePhotoIn(photos, 'b1', { before: null, box: { variantId: 'oak' } }, variants)!
  expect(ids(last)).toEqual(['g1', 'o1', 'b2', 'b1', 'g2', 'dim', 'b3'])
  expect(last[3]).toMatchObject({ id: 'b1', variantId: 'oak', optionValues: ['OAK'] })
  // undone from the page in two moves: back to the place it held (before o1), then back to its box
  const back = placePhotoIn(last, 'b1', { before: 'o1', box: { variantId: 'oak' } }, variants)!
  expect(placePhotoIn(back, 'b1', { box: { variantId: 'birch' } }, variants)).toEqual(photos)
  // g2 (place 4) made the first of birch's: birch holds 1, 2, 4, 6
  const first = placePhotoIn(photos, 'g2', { before: 'b1', box: { variantId: 'birch' } }, variants)!
  expect(ids(first)).toEqual(['g1', 'g2', 'b1', 'o1', 'b2', 'dim', 'b3'])
  // into an empty box with a place: there is nothing to go among, so it stays where it is
  const lone = placePhotoIn([photo('b1', 0, 'birch'), photo('dim', 1, null, { isDimensions: true })], 'b1', { before: null, box: { variantId: 'oak' } }, variants)!
  expect(ids(lone)).toEqual(['b1', 'dim'])
  expect(lone[0]).toMatchObject({ variantId: 'oak', optionValues: ['OAK'] })
})

test('placePhotoIn: with a box, null for the drawing (it is in no box), for a photo to go before that is not in that box, and for one grid with no place', () => {
  expect(placePhotoIn(photos, 'dim', { box: { variantId: null } }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'dim', { before: 'g1', box: { variantId: null } }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', { before: 'o1', box: { variantId: 'birch' } }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', { before: 'dim', box: { variantId: 'birch' } }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', { before: 'b1', box: { variantId: 'birch' } }, variants)).toBeNull()
  expect(placePhotoIn(photos, 'b1', {}, variants)).toBeNull()
})

// Every move the page can make has a reverse the page can make, and after it every row is as it was. The rows
// here are as the app keeps them: tied to the variant whose values they show, or tied to none and showing none
test('every move is undone exactly by its reverse: three hundred seeded moves on boxed photos and on one grid', () => {
  const shelf = [
    { id: 'bs', optionValues: ['Birch', 'Small'] },
    { id: 'bl', optionValues: ['Birch', 'Large'] },
    { id: 'os', optionValues: ['Oak', 'Small'] },
    { id: 'empty', optionValues: ['Oak', 'Large'] },
  ]
  const of = (variantId: string | null) => (variantId === null ? [] : [...shelf.find((v) => v.id === variantId)!.optionValues])
  const row = (id: string, position: number, variantId: string | null, isDimensions = false) => photo(id, position, variantId, { optionValues: of(variantId), isDimensions })
  // boxes apart and mixed, a box of one, a box of none, the drawing in the middle
  const start = [row('e1', 0, null), row('bs1', 1, 'bs'), row('e2', 2, null), row('bl1', 3, 'bl'), row('bs2', 4, 'bs'), row('dim', 5, null, true), row('os1', 6, 'os'), row('bs3', 7, 'bs'), row('e3', 8, null)]
  let seed = 4242
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return list[seed % list.length]
  }
  const boxOf = (state: readonly ProductPhoto[], id: string) => state.find((p) => p.id === id)!.variantId
  const inBox = (state: readonly ProductPhoto[], variantId: string | null) => state.filter((p) => !p.isDimensions && p.variantId === variantId)
  const after = <T extends { id: string }>(list: readonly T[], id: string) => list[list.findIndex((p) => p.id === id) + 1]?.id ?? null
  let state: ProductPhoto[] = start
  let moved = 0
  for (let n = 0; n < 300; n++) {
    const me = pick(state.filter((p) => !p.isDimensions))
    const kind = pick(['box', 'box', 'place', 'place', 'both', 'grid'] as const)
    const said = `move ${n} (${kind}) of ${me.id}`
    if (kind === 'grid') {
      // one grid: before any other photo, or last; undone by putting it before the photo that followed it
      const next = placePhotoIn(state, me.id, { before: pick([null, ...state.filter((p) => p.id !== me.id).map((p) => p.id)]) }, shelf)!
      expect(placePhotoIn(next, me.id, { before: after(state, me.id) }, shelf), said).toEqual(state)
      state = next
    } else if (kind === 'box') {
      // to another box (the menu's Move to, a drag into a box): undone by moving it back
      const target = pick([null, ...shelf.map((v) => v.id)].filter((v) => v !== me.variantId))
      const next = placePhotoIn(state, me.id, { box: { variantId: target } }, shelf)!
      expect(next.filter((p, at) => p !== state[at]).map((p) => p.id), said).toEqual([me.id])
      expect(placePhotoIn(next, me.id, { box: { variantId: boxOf(state, me.id) } }, shelf), said).toEqual(state)
      state = next
    } else if (kind === 'place') {
      // within its box (a drag, Move earlier, Move later, Move to the front): undone by putting it before the box photo that followed it
      const mine = inBox(state, me.variantId)
      const next = placePhotoIn(state, me.id, { before: pick([null, ...mine.filter((p) => p.id !== me.id).map((p) => p.id)]), box: { variantId: me.variantId } }, shelf)!
      // no photo of another box moved
      expect(next.filter((p, at) => p.id !== state[at].id).every((p) => p.variantId === me.variantId), said).toBe(true)
      expect(placePhotoIn(next, me.id, { before: after(mine, me.id), box: { variantId: me.variantId } }, shelf), said).toEqual(state)
      state = next
    } else {
      // Choose photo on a shelf: into another box, first. Undone in two: back to the place it held among that box's photos, then back to its box
      const target = pick([null, ...shelf.map((v) => v.id)].filter((v) => v !== me.variantId))
      const theirs = inBox(state, target)
      const next = placePhotoIn(state, me.id, { before: theirs[0]?.id ?? null, box: { variantId: target } }, shelf)!
      const held = state.findIndex((p) => p.id === me.id)
      const rank = theirs.filter((p) => state.indexOf(p) < held).length
      const there = placePhotoIn(next, me.id, { before: theirs[rank]?.id ?? null, box: { variantId: target } }, shelf)!
      expect(placePhotoIn(there, me.id, { box: { variantId: boxOf(state, me.id) } }, shelf), said).toEqual(state)
      state = next
    }
    if (state.some((p, at) => p.id !== start[at].id)) moved++
    expect(state.map((p) => p.position), said).toEqual(start.map((_, at) => at))
  }
  // the moves went somewhere: this is not three hundred of nothing
  expect(moved).toBeGreaterThan(200)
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

describe('undoOf: a move said so it can be put back exactly', () => {
  // stored positions with gaps, as old rows have them: g1 b1 b2 o1
  const stored = [photo('g1', 0), photo('b1', 4, 'birch'), photo('b2', 5, 'birch'), photo('o1', 9, 'oak')]

  test('a place in a box: every photo with the position the move left and the one it had, gaps and all; the tie is the same on both sides', () => {
    const after = placePhotoIn(stored, 'b2', { before: 'b1', box: { variantId: 'birch' } }, variants)!
    expect(undoOf(stored, after, 'b2')).toEqual({
      id: 'b2',
      rows: [{ id: 'g1', left: 0, was: 0 }, { id: 'b2', left: 1, was: 5 }, { id: 'b1', left: 2, was: 4 }, { id: 'o1', left: 3, was: 9 }],
      left: { variantId: 'birch', optionValues: ['BIRCH'] },
      was: { variantId: 'birch', optionValues: ['BIRCH'] },
    })
  })

  test('to another box: what it was tied to and showed, in its own spelling, even values the page cannot make (a finish alone)', () => {
    const racks = [{ id: 'bs', optionValues: ['Birch', 'Small'] }, { id: 'bl', optionValues: ['Birch', 'Large'] }]
    const alone = [photo('a', 0, null, { optionValues: ['birch'] }), photo('b', 1, 'bs', { optionValues: ['Birch', 'Small'] })]
    const after = placePhotoIn(alone, 'a', { box: { variantId: 'bl' } }, racks)!
    const undo = undoOf(alone, after, 'a')!
    expect(undo.left).toEqual({ variantId: 'bl', optionValues: ['Birch', 'Large'] })
    expect(undo.was).toEqual({ variantId: null, optionValues: ['birch'] })
    expect(undo.rows).toEqual([{ id: 'a', left: 0, was: 0 }, { id: 'b', left: 1, was: 1 }])
  })

  test('null when the move changed nothing, or the two are not the same photos', () => {
    const dense = [photo('g1', 0), photo('b1', 1, 'birch')]
    expect(undoOf(dense, placePhotoIn(dense, 'b1', { before: null, box: { variantId: 'birch' } }, variants)!, 'b1')).toBeNull()
    expect(undoOf(dense, dense, 'nope')).toBeNull()
    expect(undoOf(dense, [dense[0]], 'g1')).toBeNull()
    expect(undoOf(dense, [dense[0], photo('new', 1)], 'g1')).toBeNull()
  })

  test('null when two photos shared a stored position before: the database puts back only positions that are all different, and after this move they are', () => {
    const tied = [photo('g1', 0), photo('b1', 3, 'birch'), photo('b2', 3, 'birch'), photo('o1', 9, 'oak')]
    const after = placePhotoIn(tied, 'o1', { before: 'g1' }, variants)!
    expect(undoOf(tied, after, 'o1')).toBeNull()
    // numbered apart by the move: the next one can be undone
    expect(undoOf(after, placePhotoIn(after, 'g1', { before: null }, variants)!, 'g1')).not.toBeNull()
  })

  test('leftAsMoved: only while every photo is where the move left it and the moved one is tied to and shows what the move gave it', () => {
    const after = placePhotoIn(stored, 'o1', { before: 'b1', box: { variantId: 'birch' } }, variants)!
    const undo = undoOf(stored, after, 'o1')!
    expect(leftAsMoved(after, undo)).toBe(true)
    expect(leftAsMoved(stored, undo)).toBe(false)
    // another photo moved since
    expect(leftAsMoved(placePhotoIn(after, 'g1', { before: null }, variants)!, undo)).toBe(false)
    // one added, one removed
    expect(leftAsMoved([...after, photo('new', 4)], undo)).toBe(false)
    expect(leftAsMoved(after.slice(1), undo)).toBe(false)
    // the moved one was given something else since
    expect(leftAsMoved(after.map((p) => (p.id === 'o1' ? { ...p, variantId: null, optionValues: [] } : p)), undo)).toBe(false)
    // another photo's tie is not the move's business
    expect(leftAsMoved(after.map((p) => (p.id === 'g1' ? { ...p, alt: 'new words' } : p)), undo)).toBe(true)
  })
})
