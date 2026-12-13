import { render, screen } from '@testing-library/react'
import MediaCard from './MediaCard'
import Pill from './Pill'

test('MediaCard is one link named by its title, its photo portrait on top and its meta line under the title', () => {
  const { container } = render(
    <MediaCard href="/products/p1" photo={{ src: '/images/kit/chair.svg', alt: 'The Mateo chair' }} title="Mateo chair" meta="$450 · 3 colours" pill={<Pill>Off the website</Pill>} />,
  )
  const links = screen.getAllByRole('link')
  expect(links).toHaveLength(1)
  const link = screen.getByRole('link', { name: 'Mateo chair' })
  expect(link).toHaveAttribute('href', '/products/p1')
  expect(link).toHaveAccessibleDescription('$450 · 3 colours')
  expect(screen.getByText('Off the website')).toBeInTheDocument()
  const img = container.querySelector('img')!
  expect(link).toContainElement(img)
  expect(img.parentElement!.className.split(/\s+/)).toContain('aspect-[4/5]')
  // the photo comes first, then the title
  expect(img.compareDocumentPosition(screen.getByText('Mateo chair')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('MediaCard with no photo shows the gray box and no meta line when there is none', () => {
  const { container } = render(<MediaCard href="/products/p2" photo={{ src: null, alt: 'The Holly table' }} title="Holly table" />)
  expect(container.querySelector('img')).toBeNull()
  const link = screen.getByRole('link', { name: 'Holly table' })
  expect(link).not.toHaveAttribute('aria-describedby')
})
