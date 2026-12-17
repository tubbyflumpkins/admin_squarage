import { render, screen } from '@testing-library/react'
import LinkCard from './LinkCard'
import ListDemo from './demos/ListDemo'

test('LinkCard is one link named by its title, an h3, stretched over the card, with its content under it', () => {
  const { container } = render(
    <LinkCard href="/projects/p1" title="Holiday pop-up">
      <p>Dec 20 · Load-in</p>
    </LinkCard>,
  )
  expect(screen.getAllByRole('link')).toHaveLength(1)
  const link = screen.getByRole('link', { name: 'Holiday pop-up' })
  expect(link).toHaveAttribute('href', '/projects/p1')
  expect(link.closest('h3')).not.toBeNull()
  expect(link.className).toContain('after:inset-0')
  expect(container.firstElementChild!.className).toContain('relative')
  expect(screen.getByText('Dec 20 · Load-in')).toBeInTheDocument()
})

test('LinkCard with no content draws the title alone', () => {
  const { container } = render(<LinkCard href="/projects/p2" title="Shelves" />)
  expect(container.firstElementChild!.children).toHaveLength(1)
})

test('ListDemo shows link cards', () => {
  render(<ListDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Link cards' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Spring launch' })).toBeInTheDocument()
})
