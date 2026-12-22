import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import MediaCard from './MediaCard'
import Pill from './Pill'
import ListDemo from './demos/ListDemo'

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

test('MediaCard with onSelect instead of href is one button, named and described the same, that hands on a press', async () => {
  const onSelect = vi.fn()
  const { container } = render(<MediaCard onSelect={onSelect} photo={{ src: '/images/kit/chair.svg', alt: '' }} title="Every option" meta="The chair from the side" pill={<Pill>Dimensions</Pill>} />)
  expect(screen.queryByRole('link')).toBeNull()
  const button = screen.getByRole('button', { name: 'Every option' })
  expect(button).toHaveAttribute('type', 'button')
  expect(button).toHaveAccessibleDescription('The chair from the side')
  expect(button).toContainElement(container.querySelector('img'))
  expect(screen.getByText('Dimensions')).toBeInTheDocument()
  await userEvent.click(button)
  button.focus()
  await userEvent.keyboard('{Enter}')
  expect(onSelect).toHaveBeenCalledTimes(2)
})

test('ListDemo shows media cards that open', async () => {
  render(<ListDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Media cards that open' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Green' }))
  expect(screen.getByText('Opened: The stool in green')).toBeInTheDocument()
})

test('MediaCard with a note shows it under the meta and describes the card with both', () => {
  render(<MediaCard href="/products/p3" photo={{ src: null, alt: '' }} title="Chuck" meta="$450" note="Boxes" />)
  const link = screen.getByRole('link', { name: 'Chuck' })
  expect(link).toHaveAccessibleDescription('$450 Boxes')
  expect(screen.getByText('Boxes')).toBeInTheDocument()
})
test('MediaCard with a note and no meta is described by the note alone', () => {
  render(<MediaCard href="/products/p4" photo={{ src: null, alt: '' }} title="Chuck" note={<Pill tone="orange">Shipping not set</Pill>} />)
  expect(screen.getByRole('link', { name: 'Chuck' })).toHaveAccessibleDescription('Shipping not set')
})
