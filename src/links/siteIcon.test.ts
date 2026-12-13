import { siteIconFor } from './siteIcon'

test("a site's icon address names its hostname only, never the path or the query", () => {
  expect(siteIconFor('https://drive.google.com/drive/u/0/folders/x?usp=sharing#top')).toBe('https://www.google.com/s2/favicons?domain=drive.google.com&sz=64')
})

test.each([
  // A hostname that carries query signs cannot add a parameter of its own: they are encoded
  ['https://x.com&sz=1/', 'x.com%26sz%3D1'],
  // An international name is asked for in its ASCII form
  ['https://bücher.example/shop', 'xn--bcher-kva.example'],
  ['http://[::1]:8080/a', '%5B%3A%3A1%5D'],
  // The sign-in and the port are left out
  ['http://someone:secret@example.com:8080/a', 'example.com'],
])('%s asks for the icon of %s', (address, domain) => {
  expect(siteIconFor(address)).toBe(`https://www.google.com/s2/favicons?domain=${domain}&sz=64`)
})

test.each(['', 'not an address', '/relative', 'example.com/no-scheme'])('%j does not parse as an address, so it has no icon', (address) => {
  expect(siteIconFor(address)).toBeNull()
})

test('an address with no hostname has no icon', () => {
  expect(siteIconFor('mailto:studio')).toBeNull()
})
