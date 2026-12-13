import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LinkIcon from './LinkIcon'
import LinkTiles, { type LinkTile } from './LinkTiles'
import ListDemo from './demos/ListDemo'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

const tiles: LinkTile[] = [
  { key: 'a', name: 'Shopify', href: 'https://shopify.com/admin', icon: 'https://www.google.com/s2/favicons?domain=shopify.com&sz=64' },
  { key: 'b', name: 'Drive', href: 'drive.google.com/x', icon: null },
]

test('each tile is a link in a new tab, named by its name alone, its icon decorative, in the order given', () => {
  render(<LinkTiles tiles={tiles} empty={{ title: 'No links yet.' }} />)
  const links = screen.getAllByRole('link')
  expect(links.map((link) => link.getAttribute('aria-label'))).toEqual(['Shopify', 'Drive'])
  const shopify = screen.getByRole('link', { name: 'Shopify' })
  expect(shopify).toHaveAttribute('href', 'https://shopify.com/admin')
  expect(shopify).toHaveAttribute('target', '_blank')
  expect(shopify).toHaveAttribute('rel', 'noopener noreferrer')
  expect(shopify).toHaveAccessibleDescription('Opens in a new tab.')
  expect(shopify.querySelector('img')).toHaveAttribute('alt', '')
  // A typed address without a scheme is made safe, as TextLink does
  expect(screen.getByRole('link', { name: 'Drive' })).toHaveAttribute('href', 'https://drive.google.com/x')
})

test('a tile shows no visible words: its name is a tooltip hidden from a screen reader', () => {
  render(<LinkTiles tiles={tiles} empty={{ title: 'No links yet.' }} />)
  const tooltip = screen.getByText('Shopify')
  expect(tooltip).toHaveAttribute('aria-hidden', 'true')
  expect(tooltip.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'pointer-events-none', 'peer-hover/tile:block', 'peer-focus-visible/tile:block', 'right-0', 'max-w-48', 'truncate']))
})

test('the icon is 24px; with none, the first letter at the same size', () => {
  render(<LinkTiles tiles={tiles} empty={{ title: 'No links yet.' }} />)
  const img = screen.getByRole('link', { name: 'Shopify' }).querySelector('img')!
  expect(img).toHaveAttribute('width', '24')
  const letter = within(screen.getByRole('link', { name: 'Drive' })).getByText('D')
  expect(letter.className.split(/\s+/)).toEqual(expect.arrayContaining(['h-6', 'w-6']))
})

test.each(['javascript:alert(1)', 'data:text/html,x', '/relative'])('a tile whose address is %j is no link, but keeps its name and its menu', (href) => {
  render(<LinkTiles tiles={[{ key: 'x', name: 'Odd', href, icon: null, menu: { label: 'Link actions: Odd', items: [{ label: 'Edit', onSelect: () => {} }] } }]} empty={{ title: 'No links yet.' }} />)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('img', { name: 'Odd' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Link actions: Odd' })).toBeInTheDocument()
})

test("a tile's menu is a button named by its label, reachable by Tab after the tile, and runs its items", async () => {
  const onSelect = vi.fn()
  render(
    <LinkTiles
      tiles={[{ ...tiles[0], menu: { label: 'Link actions: Shopify', items: [{ label: 'Edit', onSelect }] } }, tiles[1]]}
      empty={{ title: 'No links yet.' }}
    />,
  )
  await userEvent.tab()
  expect(screen.getByRole('link', { name: 'Shopify' })).toHaveFocus()
  await userEvent.tab()
  const trigger = screen.getByRole('button', { name: 'Link actions: Shopify' })
  expect(trigger).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
  expect(onSelect).toHaveBeenCalledOnce()
  // A tile with no menu has no button
  expect(screen.getAllByRole('button')).toHaveLength(1)
})

test('with no tiles it shows the empty state', () => {
  render(<LinkTiles tiles={[]} empty={{ title: 'No links yet.' }} />)
  expect(screen.getByText('No links yet.')).toBeInTheDocument()
  expect(screen.queryByRole('list')).toBeNull()
})

test('LinkIcon md is 24px, sm stays 16px', () => {
  const { container, rerender } = render(<LinkIcon src="https://example.com/a.png" name="Amex" size="md" />)
  expect(container.querySelector('img')).toHaveAttribute('width', '24')
  rerender(<LinkIcon src="https://example.com/a.png" name="Amex" />)
  expect(container.querySelector('img')).toHaveAttribute('width', '16')
})

test('ListDemo shows the link tiles', () => {
  render(<ListDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Link tiles' })).toBeInTheDocument()
})
