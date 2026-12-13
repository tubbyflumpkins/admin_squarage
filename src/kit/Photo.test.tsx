import { fireEvent, render, screen } from '@testing-library/react'
import Photo from './Photo'
import DisplayDemo from './demos/DisplayDemo'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('Photo draws an http, https or site-relative address as a lazy image named by its alt, sending no referrer', () => {
  const { container, rerender } = render(<Photo src="https://store.example/p/a.jpg" alt="The Warped shelf in walnut" />)
  const img = screen.getByRole('img', { name: 'The Warped shelf in walnut' })
  expect(img.tagName).toBe('IMG')
  expect(img).toHaveAttribute('src', 'https://store.example/p/a.jpg')
  expect(img).toHaveAttribute('loading', 'lazy')
  expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  rerender(<Photo src="/images/kit/stool.svg" alt="A stool" />)
  expect(container.querySelector('img')).toHaveAttribute('src', '/images/kit/stool.svg')
})

test.each([null, '', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/x.png', '/\\evil.example', 'ftp://example.com/a.png', 'images/a.png'])(
  'Photo never loads %j: a quiet gray box with no icon, still named by its alt',
  (src) => {
    const { container } = render(<Photo src={src} alt="The Holly table" />)
    expect(container.querySelector('img')).toBeNull()
    const box = screen.getByRole('img', { name: 'The Holly table' })
    expect(box.tagName).toBe('SPAN')
    expect(box).toBeEmptyDOMElement()
  },
)

test('Photo with an empty alt is decorative, its fallback hidden from a screen reader', () => {
  const { container } = render(<Photo src={null} alt="" />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
})

test('Photo falls back to the gray box when the image fails to load, and tries a new address after', () => {
  const { container, rerender } = render(<Photo src="https://store.example/a.jpg" alt="A" />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByRole('img', { name: 'A' })).toBeEmptyDOMElement()
  rerender(<Photo src="https://store.example/b.jpg" alt="A" />)
  expect(container.querySelector('img')).toHaveAttribute('src', 'https://store.example/b.jpg')
})

test('Photo sets its shape by ratio, its fit, and rounds its corners unless told not to', () => {
  const classes = (el: Element | null) => (el as HTMLElement).className.split(/\s+/)
  const { container, rerender } = render(<Photo src="/a.png" alt="" />)
  expect(classes(container.firstElementChild)).toEqual(expect.arrayContaining(['aspect-square', 'rounded-xl']))
  expect(classes(container.querySelector('img'))).toContain('object-cover')
  rerender(<Photo src="/a.png" alt="" ratio="portrait" fit="contain" rounded={false} />)
  expect(classes(container.firstElementChild)).toContain('aspect-[4/5]')
  expect(classes(container.firstElementChild)).not.toContain('rounded-xl')
  expect(classes(container.querySelector('img'))).toContain('object-contain')
  rerender(<Photo src="/a.png" alt="" ratio="wide" />)
  expect(classes(container.firstElementChild)).toContain('aspect-[3/2]')
})

test('DisplayDemo shows Photo and MediaCard', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Photo' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2, name: 'Media card' })).toBeInTheDocument()
})
