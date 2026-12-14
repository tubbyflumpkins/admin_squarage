import {
  HANDLE_MAX, MAX_OPTIONS, OPTION_TEXT_MAX, firstFreeHandle, foldCase, handleProblem, lineTitle, numberedHandle, optionChange, optionNamesProblem, priceLine, sameValues, slugOf,
  valuesProblem, variantTitle, weightText,
} from './rules'

test.each([
  ['The Short Corner', 'the-short-corner'],
  ['Mateo Posé', 'mateo-pose'],
  ['  ', ''],
  ['', ''],
  ['!!!', ''],
  ['  Chuck  ', 'chuck'],
  ['Shoe Rack -- 2 Tier', 'shoe-rack-2-tier'],
  ['Crème Brûlée & Co.', 'creme-brulee-co'],
  ['Æsir ß', 'aesir-ss'],
  ['ÉTÉ', 'ete'],
])('slugOf(%j) is %j', (title, slug) => {
  expect(slugOf(title)).toBe(slug)
})

test('slugOf keeps at most 200 characters and never ends on a hyphen', () => {
  const long = slugOf(`${'a'.repeat(199)} b`)
  expect(long).toBe('a'.repeat(199))
  expect(slugOf('word '.repeat(100)).length).toBeLessThanOrEqual(HANDLE_MAX)
  expect(slugOf('word '.repeat(100))).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
})

test('a slug always passes handleProblem, unless it is empty', () => {
  for (const title of ['The Short Corner', 'Mateo Posé', 'x'.repeat(500), 'a - b']) expect(handleProblem(slugOf(title))).toBeNull()
  expect(handleProblem(slugOf('!!!'))).not.toBeNull()
})

test.each(['the-chuck', 'a', 'shoe-rack-2', '9'])('handleProblem(%j) is null', (handle) => {
  expect(handleProblem(handle)).toBeNull()
})

test.each(['The-Chuck', '', 'the chuck', '-chuck', 'chuck-', 'the--chuck', 'mateo-posé', 'a/b', 'x'.repeat(201)])('handleProblem(%j) is a message', (handle) => {
  expect(handleProblem(handle)).toEqual(expect.any(String))
})

test('numberedHandle: the first is the handle itself, then -2, -3; a long one is cut to fit', () => {
  expect(numberedHandle('the-chuck', 1)).toBe('the-chuck')
  expect(numberedHandle('the-chuck', 2)).toBe('the-chuck-2')
  expect(numberedHandle('the-chuck', 13)).toBe('the-chuck-13')
  const long = numberedHandle('a'.repeat(200), 12)
  expect(long).toBe(`${'a'.repeat(197)}-12`)
  // cut on a hyphen, the hyphen goes too, so the result still passes
  const cut = numberedHandle(`${'a'.repeat(198)}-b`, 2)
  expect(cut.length).toBeLessThanOrEqual(HANDLE_MAX)
  expect(handleProblem(cut)).toBeNull()
})

test('firstFreeHandle: the base while it is free, else the first number not taken', () => {
  expect(firstFreeHandle('the-chuck', new Set())).toBe('the-chuck')
  expect(firstFreeHandle('the-chuck', new Set(['the-chuck']))).toBe('the-chuck-2')
  expect(firstFreeHandle('the-chuck', new Set(['the-chuck', 'the-chuck-2', 'the-chuck-4']))).toBe('the-chuck-3')
  expect(firstFreeHandle('the-chuck', new Set(['the-chuck-2']))).toBe('the-chuck')
})

test('lineTitle names an order line from its product and variant: the title, then the values; the bare title with none', () => {
  expect(lineTitle('The Chuck', ['Yellow'])).toBe('The Chuck, Yellow')
  expect(lineTitle('The Shoe Rack', ['Oak', 'Large'])).toBe('The Shoe Rack, Oak / Large')
  expect(lineTitle('The Holly', [])).toBe('The Holly')
})

test('variantTitle joins the values, Default for none', () => {
  expect(variantTitle([])).toBe('Default')
  expect(variantTitle(['Green'])).toBe('Green')
  expect(variantTitle(['Green', 'Large'])).toBe('Green / Large')
})

test('priceLine: one price, or the lowest to the highest', () => {
  expect(priceLine([45000])).toBe('$450')
  expect(priceLine([45000, 45000])).toBe('$450')
  expect(priceLine([55000, 35000, 45000])).toBe('$350 to $550')
  expect(priceLine([0])).toBe('$0')
  expect(priceLine([1999])).toBe('$19.99')
  expect(priceLine([])).toBe('')
})

test('MAX_OPTIONS is two', () => expect(MAX_OPTIONS).toBe(2))

test.each([
  [[], null],
  [['Color'], null],
  [['Color', 'Size'], null],
  [['Color', 'Size', 'Finish'], 'Two options at most.'],
  [['Color', '  '], 'Give each option a name.'],
  [[''], 'Give each option a name.'],
  [['Color', ' color '], 'Two options cannot share a name.'],
  [['x'.repeat(OPTION_TEXT_MAX + 1)], `Keep each name under ${OPTION_TEXT_MAX} characters.`],
] as [string[], string | null][])('optionNamesProblem(%j) is %j', (names, problem) => {
  expect(optionNamesProblem(names)).toBe(problem)
})

test.each([
  [[], [], null],
  [['Color'], ['Natural'], null],
  [['Color', 'Size'], ['Natural', 'Large'], null],
  [['Color'], [], 'Give it one value for each option.'],
  [['Color'], ['Natural', 'Large'], 'Give it one value for each option.'],
  [['Color', 'Size'], ['Natural', ' '], 'Give each option a value.'],
  [['Color'], ['x'.repeat(OPTION_TEXT_MAX + 1)], `Keep each value under ${OPTION_TEXT_MAX} characters.`],
] as [string[], string[], string | null][])('valuesProblem(%j, %j) is %j', (names, values, problem) => {
  expect(valuesProblem(names, values)).toBe(problem)
})

test('sameValues: the same values in the same places, trimmed and without case', () => {
  expect(sameValues([], [])).toBe(true)
  expect(sameValues(['Natural'], ['natural'])).toBe(true)
  expect(sameValues([' Natural\t', 'LARGE'], ['natural', 'Large '])).toBe(true)
  expect(sameValues(['Crème'], ['CRÈME'])).toBe(true)
  expect(sameValues(['Natural'], ['Natural', 'Large'])).toBe(false)
  expect(sameValues(['Natural', 'Large'], ['Large', 'Natural'])).toBe(false)
  expect(sameValues(['Natural'], ['Black'])).toBe(false)
  expect(sameValues(['Nat ural'], ['Natural'])).toBe(false)
})

test('foldCase lowers each letter on its own, as the database does: no final sigma, a dotted capital I is a plain i', () => {
  expect(foldCase('ΣΑΣ')).toBe('σασ')
  expect(foldCase('İ')).toBe('i')
  expect(foldCase('Été')).toBe('été')
})

test('weightText: 12 lb, or nothing', () => {
  expect(weightText(12)).toBe('12 lb')
  expect(weightText(0)).toBe('0 lb')
  expect(weightText(null)).toBe('')
})

describe('optionChange', () => {
  test('the same names, or the same count: renames, no value changes', () => {
    expect(optionChange(['Color'], ['Color'])).toEqual({ kind: 'rename' })
    expect(optionChange(['Color', 'Size'], ['Colour', 'Size'])).toEqual({ kind: 'rename' })
    expect(optionChange([], [])).toEqual({ kind: 'rename' })
  })
  test('one more: a name added at the end', () => {
    expect(optionChange([], ['Color'])).toEqual({ kind: 'add' })
    expect(optionChange(['Color'], ['Color', 'Size'])).toEqual({ kind: 'add' })
  })
  test('one fewer: the place whose name is gone, the others as they were', () => {
    expect(optionChange(['Color'], [])).toEqual({ kind: 'remove', at: 0 })
    expect(optionChange(['Color', 'Size'], ['Size'])).toEqual({ kind: 'remove', at: 0 })
    expect(optionChange(['Color', 'Size'], ['Color'])).toEqual({ kind: 'remove', at: 1 })
  })
  test('a stored name moved to another place is refused, whatever the count: values stay in their places', () => {
    const SWAP = { kind: 'refused', message: 'Options cannot swap places. Rename them one at a time.' }
    expect(optionChange(['Color', 'Size'], ['Size', 'Color'])).toEqual(SWAP)
    expect(optionChange(['Color', 'Size'], ['size', 'COLOR'])).toEqual(SWAP)
    expect(optionChange(['Color', 'Size'], ['Size', 'Finish'])).toEqual(SWAP)
    // added: not "rename Color to Size, add Color"
    expect(optionChange(['Color'], ['Size', 'Color'])).toEqual(SWAP)
    expect(optionChange(['Color'], ['Colour', 'color'])).toEqual(SWAP)
  })
  test('renamed in place to new words, or in case only, is a rename; a rename with an add keeps each place', () => {
    expect(optionChange(['Color', 'Size'], ['Finish', 'Width'])).toEqual({ kind: 'rename' })
    expect(optionChange(['color'], ['Color'])).toEqual({ kind: 'rename' })
    expect(optionChange(['Color', 'size'], ['Color', 'Size'])).toEqual({ kind: 'rename' })
    expect(optionChange(['Color'], ['Colour', 'Size'])).toEqual({ kind: 'add' })
  })
  test('removed: the place that went, the one left keeps its name and values (it moves up with them)', () => {
    expect(optionChange(['Color', 'Size'], ['Size'])).toEqual({ kind: 'remove', at: 0 })
    expect(optionChange(['Color', 'Size'], ['size'])).toEqual({ kind: 'refused', message: 'Remove an option on its own, then rename.' })
  })
  test('anything else is refused, with what to do instead', () => {
    expect(optionChange([], ['Color', 'Size'])).toEqual({ kind: 'refused', message: 'Add one option at a time.' })
    expect(optionChange(['Color', 'Size'], ['Colour'])).toEqual({ kind: 'refused', message: 'Remove an option on its own, then rename.' })
    expect(optionChange(['Color', 'Size'], [])).toEqual({ kind: 'refused', message: 'Remove one option at a time.' })
  })
})
