import { render } from '@testing-library/react'
import Swatch from './Swatch'

const drawn = (container: HTMLElement) => container.querySelector('[data-swatch]') as HTMLElement

test('a hex colour is a round splotch of that colour, ringed by a thin line, hidden from a screen reader', () => {
  const s = drawn(render(<Swatch colour="#01BAD5" />).container)
  expect(s.dataset.swatch).toBe('colour')
  expect(s.style.backgroundColor).toBe('rgb(1, 186, 213)')
  expect(s.className).toContain('rounded-full')
  expect(s.className).toContain('border-squarage-black/15')
  expect(s).toHaveAttribute('aria-hidden', 'true')
})

test('a picture on this site fills the splotch, for a wood with no flat colour', () => {
  const s = drawn(render(<Swatch image="/swatches/oak.webp" />).container)
  expect(s.dataset.swatch).toBe('image')
  expect(s.style.backgroundImage).toBe('url("/swatches/oak.webp")')
})

test('with neither it is a pale empty ring', () => {
  const s = drawn(render(<Swatch />).container)
  expect(s.dataset.swatch).toBe('none')
  expect(s.className).toContain('border-gray-200')
  expect(s.getAttribute('style')).toBeNull()
})

test.each(['red', 'url(https://x.test/a.png)', '#12', '#1234567', 'rgb(0,0,0)', '#fff; background: url(x)'])('a colour that is not a hex value (%j) is the pale ring, never a style', (colour) => {
  const s = drawn(render(<Swatch colour={colour} />).container)
  expect(s.dataset.swatch).toBe('none')
  expect(s.getAttribute('style')).toBeNull()
})

test.each(['https://x.test/a.png', '//x.test/a.png', '/a") , url("https://x.test', '/a b.png', 'swatches/oak.webp', "/a'.png"])('a picture that is not a plain path on this site (%j) is the pale ring', (image) => {
  const s = drawn(render(<Swatch image={image} />).container)
  expect(s.dataset.swatch).toBe('none')
  expect(s.getAttribute('style')).toBeNull()
})

test('sm is the smaller one', () => {
  expect(drawn(render(<Swatch colour="#000" size="sm" />).container).className).toContain('size-3.5')
  expect(drawn(render(<Swatch colour="#000" />).container).className).toContain('size-[18px]')
})
