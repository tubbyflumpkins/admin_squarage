import {
  altNamesOtherValues,
  containedValuesProblem,
  HANDLE_MAX, MAX_OPTIONS, MAX_PHOTO_BYTES, PHOTO_SIDE_MAX, PHOTO_TYPES, uploadPath, OPTION_TEXT_MAX, firstFreeHandle, foldCase, handleProblem, lineTitle, numberedHandle, optionChange, optionNamesProblem, priceLine, sameValues, slugOf,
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

describe('uploadPath', () => {
  const P = '0b6c1a8e-1111-4222-8333-944455556666'

  test.each([
    ['IMG_2041.JPG', 'img_2041.jpg'],
    ['Walnut desk, front.jpeg', 'walnut-desk--front.jpeg'],
    ['Mateo Posé.png', 'mateo-pos-.png'],
    ['../../etc/passwd', '-..-etc-passwd'],
    ['.hidden.webp', 'hidden.webp'],
    ['...', 'photo'],
    ['', 'photo'],
    ['a/b\\c.png', 'a-b-c.png'],
  ])('%j is kept under the product as %j', (name, safe) => {
    expect(uploadPath(P, name)).toBe(`catalog/${P}/${safe}`)
  })

  test('a long name is cut to 100 characters, keeping its extension', () => {
    const name = uploadPath(P, `${'x'.repeat(300)}.jpeg`).split('/').at(-1)!
    expect(name).toHaveLength(100)
    expect(name.endsWith('xxx.jpeg')).toBe(true)
    expect(uploadPath(P, 'y'.repeat(300)).split('/').at(-1)).toBe('y'.repeat(100))
  })

  test('a name already made safe is made the same again: the route recomputes it to compare', () => {
    for (const name of ['IMG_2041.JPG', 'Walnut desk, front.jpeg', '.hidden.webp', '', `${'x'.repeat(300)}.jpeg`, 'a/b.png']) {
      const once = uploadPath(P, name).split('/').at(-1)!
      expect(uploadPath(P, once)).toBe(uploadPath(P, name))
    }
  })
})

test('the photo store takes JPEG, PNG and WebP, at most 25 MB, sides 1 to 20,000', () => {
  expect(PHOTO_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp'])
  expect(MAX_PHOTO_BYTES).toBe(25 * 1024 * 1024)
  expect(PHOTO_SIDE_MAX).toBe(20_000)
})

describe('containedValuesProblem', () => {
  test('a value inside another, as text and without case, is a clash; the shorter is named first', () => {
    expect(containedValuesProblem(['Oak'], ['Dark Oak'])).toBe('"Oak" is part of "Dark Oak". Use names that are not part of each other.')
    expect(containedValuesProblem(['LARGE'], ['extra large'])).toBe('"LARGE" is part of "extra large". Use names that are not part of each other.')
    expect(containedValuesProblem([], ['Small', 'Smaller'])).toContain('"Small" is part of "Smaller"')
  })
  test('the same value again is not a clash, nor are unrelated values', () => {
    expect(containedValuesProblem(['Oak', 'Large'], ['oak ', 'Large'])).toBeNull()
    expect(containedValuesProblem(['Birch', 'Oak', 'Walnut'], ['Small', 'Medium', 'Large'])).toBeNull()
  })
  test('a value the saved variant already held is not new', () => {
    expect(containedValuesProblem(['Dark Oak'], ['Oak'], ['Oak'])).toBeNull()
    expect(containedValuesProblem(['Dark Oak'], ['Oak'])).not.toBeNull()
  })
  test('a clash already among the existing values is not reported unless a new value is in it', () => {
    expect(containedValuesProblem(['Oak', 'Dark Oak'], ['Birch'])).toBeNull()
    expect(containedValuesProblem(['Oak', 'Dark Oak'], ['Oak'])).toBeNull()
    expect(containedValuesProblem(['Oak', 'Dark Oak'], ['Walnut Oak'])).not.toBeNull()
  })
})

describe('altNamesOtherValues', () => {
  const all = ['Birch', 'Oak', 'Walnut', 'Small', 'Large']
  test('values the alt names that the photo does not show, as text and without case', () => {
    expect(altNamesOtherValues('Oak shelf, large', ['Birch', 'Large'], all)).toEqual(['Oak'])
    expect(altNamesOtherValues('The WALNUT one', [], all)).toEqual(['Walnut'])
  })
  test('what the photo shows is never named, and an alt with no value names nothing', () => {
    expect(altNamesOtherValues('Birch, small', ['Birch', 'Small'], all)).toEqual([])
    expect(altNamesOtherValues('Main view', ['Birch'], all)).toEqual([])
    expect(altNamesOtherValues('', [], all)).toEqual([])
  })
  test('a value is named once', () => {
    expect(altNamesOtherValues('Oak and oak again', [], ['Oak', 'oak '])).toEqual(['Oak'])
  })
})
