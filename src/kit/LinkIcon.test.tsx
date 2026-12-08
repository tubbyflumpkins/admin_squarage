import { fireEvent, render, screen } from '@testing-library/react'
import LinkIcon from './LinkIcon'
import DisplayDemo from './demos/DisplayDemo'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('LinkIcon draws a stored http or https icon: decorative, 16px, rounded, sending no referrer', () => {
  const { container } = render(<LinkIcon src="https://www.google.com/s2/favicons?domain=shopify.com&sz=64" name="Shopify" />)
  const img = container.querySelector('img')!
  expect(img).toHaveAttribute('src', 'https://www.google.com/s2/favicons?domain=shopify.com&sz=64')
  expect(img).toHaveAttribute('alt', '')
  expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(img.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-4', 'w-4']))
  expect(screen.queryByRole('img')).toBeNull()
})

test('LinkIcon with no icon shows the first letter in a quiet circle, hidden from a screen reader', () => {
  const { container } = render(<LinkIcon src={null} name=" drive" />)
  expect(container.querySelector('img')).toBeNull()
  const letter = screen.getByText('D')
  expect(letter).toHaveAttribute('aria-hidden', 'true')
  expect(letter.className).toContain('rounded-full')
})

test.each(['javascript:alert(1)', 'data:image/png;base64,AAAA', '/favicon.ico', ''])('LinkIcon never loads %j: the letter instead', (src) => {
  const { container } = render(<LinkIcon src={src} name="Zoho" />)
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByText('Z')).toBeInTheDocument()
})

test('LinkIcon falls back to the letter when the image fails to load', () => {
  const { container } = render(<LinkIcon src="https://example.com/icon.png" name="Amex" />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByText('A')).toBeInTheDocument()
})

test('LinkIcon tries a new address after an old one failed', () => {
  const { container, rerender } = render(<LinkIcon src="https://example.com/a.png" name="Amex" />)
  fireEvent.error(container.querySelector('img')!)
  rerender(<LinkIcon src="https://example.com/b.png" name="Amex" />)
  expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.com/b.png')
})

test('DisplayDemo shows LinkIcon, with an icon and with a letter', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Link icon' })).toBeInTheDocument()
})
