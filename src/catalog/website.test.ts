import { HELD_BY_WEBSITE, WHERE_SHOWN, slideshowPerColour, websiteAddress, websitePage, websitePath } from './website'

test('websitePage: the three chairs by their handles, a shelf by the warped collection, every other product the page the tiled pieces get', () => {
  expect(websitePage({ handle: 'mateo-pose', collectionHandle: 'pose' })).toBe('chair')
  expect(websitePage({ handle: 'mateo-tabouret', collectionHandle: null })).toBe('chair')
  expect(websitePage({ handle: 'mateo-diner', collectionHandle: 'warped' })).toBe('chair')
  expect(websitePage({ handle: 'shoe-rack', collectionHandle: 'warped' })).toBe('shelf')
  expect(websitePage({ handle: 'the-chuck', collectionHandle: 'tiled' })).toBe('table')
  expect(websitePage({ handle: 'a-new-lamp', collectionHandle: null })).toBe('table')
  // a handle that is a property of every object is no chair
  expect(websitePage({ handle: 'constructor', collectionHandle: null })).toBe('table')
})

test("websiteAddress: the live site's page for the handle; the chairs share one page, opened on the style", () => {
  expect(websiteAddress('the-chuck')).toBe('https://www.squarage.com/products/the-chuck')
  expect(websiteAddress('mateo-pose')).toBe('https://www.squarage.com/products/mateo-chair?style=pose')
  expect(websiteAddress('mateo-tabouret')).toBe('https://www.squarage.com/products/mateo-chair?style=tabouret')
  // what the Details card shows: the same address without the site
  expect(websitePath('the-chuck')).toBe('/products/the-chuck')
  expect(websitePath('mateo-tabouret')).toBe('/products/mateo-chair?style=tabouret')
  expect(websiteAddress('mateo-diner')).toBe('https://www.squarage.com/products/mateo-chair?style=dine')
  expect(websiteAddress('toString')).toBe('https://www.squarage.com/products/toString')
})

test('only the Warped page shows a slideshow for each colour', () => {
  expect(slideshowPerColour('shelf')).toBe(true)
  expect(slideshowPerColour('table')).toBe(false)
  expect(slideshowPerColour('chair')).toBe(false)
})

test('every page says where each field shows and what the website keeps, in short lines with no em dash', () => {
  for (const page of ['table', 'shelf', 'chair'] as const) {
    const lines = [...Object.values(WHERE_SHOWN[page]), HELD_BY_WEBSITE[page]]
    expect(Object.keys(WHERE_SHOWN[page]).sort()).toEqual(['alt', 'collection', 'description', 'optionValues', 'productType', 'sizeText', 'tags', 'title'])
    for (const line of lines) {
      expect(line).not.toMatch(/[—–]/)
      expect(line.trim().endsWith('.')).toBe(true)
    }
  }
})
