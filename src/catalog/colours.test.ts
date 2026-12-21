import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { colourKey, colourOf, everyLabel, isColourOption, swatchOf } from './colours'

test('colourKey: without accents, case or space at either end, as the website compares names', () => {
  expect(colourKey(' Rosé ')).toBe('rose')
  expect(colourKey('Dark Blue')).toBe('dark blue')
})

test('isColourOption: Color, Colour and Finish, without case; Size is not', () => {
  expect(['Color', 'colour', ' FINISH '].map(isColourOption)).toEqual([true, true, true])
  expect(['Size', 'Colors', ''].map(isColourOption)).toEqual([false, false, false])
})

test("colourOf: the website's own value for the page that draws the product; Yellow and Orange differ between a chair and a tiled piece", () => {
  expect(colourOf('chair', 'Rose')).toEqual({ colour: '#E0908A' })
  expect(colourOf('chair', 'Rosé')).toEqual({ colour: '#E0908A' })
  expect(colourOf('chair', 'Yellow')).toEqual({ colour: '#F0DC73' })
  expect(colourOf('table', 'Yellow')).toEqual({ colour: '#F5B74C' })
  expect(colourOf('chair', 'Orange')).toEqual({ colour: '#E2692E' })
  expect(colourOf('table', 'Orange')).toEqual({ colour: '#F7901E' })
  expect(colourOf('table', 'white')).toEqual({ colour: '#FFFFFF' })
})

test('a name with no colour on file is null, and so is a name every object has', () => {
  expect(colourOf('table', 'Teal')).toBeNull()
  expect(colourOf('chair', 'Blue')).toBeNull()
  expect(colourOf('table', 'constructor')).toBeNull()
  expect(colourOf('shelf', 'toString')).toBeNull()
})

test('a wood finish has no flat colour: the picture the Warped page shows, a file in this repo', () => {
  for (const name of ['Birch', 'Oak', 'Walnut']) {
    const look = colourOf('shelf', name)
    expect(look).toEqual({ image: `/swatches/${name.toLowerCase()}.webp` })
    expect(existsSync(join(process.cwd(), 'public', (look as { image: string }).image))).toBe(true)
  }
  expect(colourOf('shelf', 'Black')).toBeNull()
})

test("swatchOf: the value under the product's colour option; nothing to draw with no such option, the pale ring (null) for a name not on file", () => {
  expect(swatchOf('shelf', ['Color', 'Size'], ['Oak', 'Large'])).toEqual({ image: '/swatches/oak.webp' })
  expect(swatchOf('table', ['Size', 'Finish'], ['Large', 'Red'])).toEqual({ colour: '#F04E23' })
  expect(swatchOf('table', ['Color'], ['Teal'])).toBeNull()
  expect(swatchOf('table', ['Size'], ['Large'])).toBeUndefined()
  expect(swatchOf('table', [], [])).toBeUndefined()
  expect(swatchOf('table', ['Color'], [])).toBeUndefined()
})

test('everyLabel: Every colour when the one option is a colour, else Every option', () => {
  expect(everyLabel(['Color'])).toBe('Every colour')
  expect(everyLabel(['Finish'])).toBe('Every colour')
  expect(everyLabel(['Color', 'Size'])).toBe('Every option')
  expect(everyLabel(['Size'])).toBe('Every option')
})
