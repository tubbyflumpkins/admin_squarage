import { siteIconFor } from './siteIcon'

test("a site's icon address names its hostname only, never the path or the query", () => {
  expect(siteIconFor('https://drive.google.com/drive/u/0/folders/x?usp=sharing#top')).toBe('https://www.google.com/s2/favicons?domain=drive.google.com&sz=64')
})

test('the port and any sign-in in the address are left out too', () => {
  expect(siteIconFor('http://someone:secret@example.com:8080/a')).toBe('https://www.google.com/s2/favicons?domain=example.com&sz=64')
})

test.each(['', 'not an address', '/relative', 'example.com/no-scheme'])('%j does not parse as an address, so it has no icon', (address) => {
  expect(siteIconFor(address)).toBeNull()
})

test('an address with no hostname has no icon', () => {
  expect(siteIconFor('mailto:studio')).toBeNull()
})
