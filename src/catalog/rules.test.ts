import { HANDLE_MAX, firstFreeHandle, handleProblem, numberedHandle, priceLine, slugOf, variantTitle } from './rules'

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
