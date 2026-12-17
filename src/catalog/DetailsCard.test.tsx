import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { saveProductDetails } from './actions'
import DetailsCard from './DetailsCard'

// The action is stood in: nothing leaves the page
vi.mock('./actions', () => ({ saveProductDetails: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const product = {
  id: 'p1', title: 'The Chuck', handle: 'the-chuck', collectionId: 'c1', collectionTitle: 'Tiled', description: 'A low table.', sizeText: '', productType: 'Table', tags: ['tile', 'table'], onWebsite: true,
}
const collections = [{ id: 'c1', title: 'Tiled', handle: 'tiled' }]
const card = (over: Partial<typeof product> = {}, page: 'table' | 'shelf' | 'chair' = 'table') => render(<DetailsCard product={{ ...product, ...over }} collections={collections} page={page} />)
/** The quiet line under a fact's value. */
const whereOf = (label: string) => {
  const value = screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement
  return value.textContent
}

test("every text the website shows is here, each with where it appears; the address links to the live page", () => {
  card()
  expect(screen.getByText('The text the website shows for this product, and where.')).toBeInTheDocument()
  expect(Array.from(document.querySelectorAll('dt')).map((term) => term.textContent)).toEqual(['Name', 'Description', 'Size', 'Type', 'Tags', 'Collection', 'Address on the website'])
  expect(whereOf('Name')).toBe("The ChuckThe page's title. Also on the Products page, in the cart and in search results.")
  expect(whereOf('Description')).toBe('A low table.Under the price. Also what search results say about the page.')
  expect(whereOf('Size')).toBe('NoneIn the Dimensions section. Left empty, the page says Custom sizing available.')
  expect(whereOf('Type')).toBe("TableNot shown. The search on the website's Products page reads it.")
  expect(whereOf('Tags')).toBe("tile, tableNot shown. The search on the website's Products page reads it.")
  expect(whereOf('Collection')).toMatch(/^TiledSets which collection page lists it and which kind of page draws it\./)
  const link = screen.getByRole('link', { name: '/products/the-chuck (opens in a new tab)' })
  expect(link).toHaveAttribute('href', 'https://www.squarage.com/products/the-chuck')
  expect(link).toHaveAttribute('target', '_blank')
  expect(screen.getByText(/^The website keeps the rest itself, the same for every Tiled piece:/)).toBeInTheDocument()
})

test('off the website the address is words, not a link', () => {
  card({ onWebsite: false })
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByText('/products/the-chuck')).toBeInTheDocument()
})

test("a chair: its page on the website is the one the three share, and the lines say what the website holds itself", () => {
  card({ handle: 'mateo-tabouret', title: 'Mateo Tabouret' }, 'chair')
  // the address shown is the one it opens: the chairs' shared page on this style, not a page of its own handle
  expect(screen.getByRole('link', { name: '/products/mateo-chair?style=tabouret (opens in a new tab)' })).toHaveAttribute('href', 'https://www.squarage.com/products/mateo-chair?style=tabouret')
  expect(whereOf('Name')).toBe("Mateo TabouretIn the cart and the bar that follows the page. The page's own title is Mateo Chair, which the website holds.")
  expect(screen.getByText(/^The website keeps the rest itself: the title Mateo Chair, the three style names, the nine colours/)).toBeInTheDocument()
})

test('Edit opens the same fields, each labelled with where it appears, and saves them as before', async () => {
  vi.mocked(saveProductDetails).mockResolvedValue({ ok: true, data: undefined })
  card({}, 'shelf')
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  const dialog = screen.getByRole('dialog', { name: 'Details' })
  for (const line of [
    "The page's title. Also on the Products page, in the cart and in search results.",
    'Under the price. Also what search results say about the page.',
    'In the Dimensions section. Left empty, the page says Custom sizing available.',
    '/products/the-chuck',
  ]) expect(within(dialog).getByText(line)).toBeInTheDocument()
  expect(within(dialog).getAllByText("Not shown. The search on the website's Products page reads it.")).toHaveLength(2)
  await userEvent.type(within(dialog).getByLabelText('Size'), '48 x 24 in')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveProductDetails).toHaveBeenCalledWith({ id: 'p1', title: 'The Chuck', handle: 'the-chuck', collectionId: 'c1', description: 'A low table.', sizeText: '48 x 24 in', productType: 'Table', tags: 'tile, table' })
})
