import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addVariant, placePhoto, savePrices, saveVariant, setVariantPhoto, undoPhotoMove } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { placePhotoIn } from './photoOrder'
import VariantsCard from './VariantsCard'

// The actions are stood in: nothing leaves the page
vi.mock('./actions', () => ({
  addVariant: vi.fn(), saveVariant: vi.fn(), removeVariant: vi.fn(), moveVariant: vi.fn(), saveOptionNames: vi.fn(), savePrices: vi.fn(), setVariantPhoto: vi.fn(), placePhoto: vi.fn(), undoPhotoMove: vi.fn(),
}))

const v = (id: string, optionValues: string[], priceCents = 45000, more: Partial<Variant> = {}): Variant => ({ id, optionValues, priceCents, weightLb: 30, forSale: true, ...more })
const photo = (id: string, alt: string, position: number, variantId: string | null, isDimensions = false): ProductPhoto => ({ id, url: `/images/kit/${id}.svg`, alt, position, isDimensions, variantId, optionValues: [] })

const table = { optionNames: ['Color'], variants: [v('black', ['Black']), v('teal', ['Teal'], 45000, { forSale: false }), v('blue', ['Blue'])] }
const tablePhotos = [photo('p1', 'Main view', 0, null), photo('p2', 'In black', 1, 'black'), photo('p3', 'In blue', 2, 'blue'), photo('p4', 'Its sizes', 3, null, true)]

function cardOf(over: Partial<Parameters<typeof VariantsCard>[0]> = {}) {
  const props = { productId: 'p1', ...table, photos: tablePhotos, page: 'table' as const, ...over }
  return (
    <ToastProvider>
      <VariantsCard {...props} />
    </ToastProvider>
  )
}
const card = (over: Partial<Parameters<typeof VariantsCard>[0]> = {}) => render(cardOf(over))
const ok = { ok: true as const, data: undefined }
beforeEach(() => {
  for (const action of [addVariant, saveVariant, savePrices, setVariantPhoto, placePhoto, undoPhotoMove]) vi.mocked(action).mockReset()
})
const options = () => screen.getByRole('group', { name: 'Options list' })
const rowOf = (name: string) => within(options()).getByRole('button', { name }).closest('[role="row"]') as HTMLElement

describe('one price', () => {
  test('every option at one price: ONE price field, and the list shows names and swatches only, no price and no weight', () => {
    card()
    expect(screen.getAllByLabelText('Price')).toHaveLength(1)
    expect(screen.getByLabelText('Price')).toHaveValue('$450')
    expect(screen.getByText('One price for every option.')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Prices' })).toBeNull()
    expect(options().textContent).not.toMatch(/\$|lb/)
    expect(within(options()).getAllByRole('row').map((row) => within(row).getAllByRole('button')[0].textContent)).toEqual(['Black', 'Teal', 'Blue'])
  })

  test('saving the one price sets it on every variant in one call; Save waits until the price differs', async () => {
    vi.mocked(savePrices).mockResolvedValue(ok)
    card()
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    const field = screen.getByLabelText('Price')
    await userEvent.clear(field)
    await userEvent.type(field, '475')
    await userEvent.tab()
    await userEvent.click(save)
    expect(savePrices).toHaveBeenCalledWith({ productId: 'p1', scope: { kind: 'all' }, priceCents: 47500 })
  })

  test('a refusal shows under the field', async () => {
    vi.mocked(savePrices).mockResolvedValue({ ok: false, message: 'That product is gone.' })
    card()
    const field = screen.getByLabelText('Price')
    await userEvent.clear(field)
    await userEvent.type(field, '1')
    await userEvent.tab()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('That product is gone.')).toBeInTheDocument()
  })

  test('a product with no options: the one price, one row, and nothing about photos or other prices', () => {
    card({ optionNames: [], variants: [v('only', [])], photos: [photo('p1', 'Main view', 0, null)] })
    expect(screen.getByLabelText('Price')).toHaveValue('$450')
    expect(screen.queryByText('One price for every option.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Price choices' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Choose photo/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
  })

  test('the menu beside the price splits it by an option: a price for each value, still all the same until one is saved', async () => {
    vi.mocked(savePrices).mockResolvedValue(ok)
    card()
    await userEvent.click(screen.getByRole('button', { name: 'Price choices' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Different prices by Color' }))
    const prices = screen.getByRole('group', { name: 'Prices' })
    expect(within(prices).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Black$450', 'Teal$450', 'Blue$450'])
    await userEvent.click(within(prices).getByRole('button', { name: 'Teal' }))
    const dialog = screen.getByRole('dialog', { name: 'Price: Teal' })
    await userEvent.clear(within(dialog).getByLabelText('Price'))
    await userEvent.type(within(dialog).getByLabelText('Price'), '500')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(savePrices).toHaveBeenCalledWith({ productId: 'p1', scope: { kind: 'option', at: 0, value: 'Teal' }, priceCents: 50000 })
  })
})

describe('prices that differ', () => {
  const rack = {
    optionNames: ['Color', 'Size'],
    variants: [v('bs', ['Birch', 'Small'], 35000), v('bl', ['Birch', 'Large'], 55000), v('os', ['Oak', 'Small'], 35000), v('ol', ['Oak', 'Large'], 55000)],
  }

  test('grouped by the option that sets the price: a price for each size, not one a variant, and a quiet Use one price for all', async () => {
    vi.mocked(savePrices).mockResolvedValue(ok)
    card({ ...rack, page: 'shelf', photos: [] })
    expect(screen.queryByLabelText('Price')).toBeNull()
    const prices = screen.getByRole('group', { name: 'Prices' })
    expect(within(prices).getByRole('columnheader', { name: 'Price by Size' })).toBeInTheDocument()
    expect(within(prices).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Small$350', 'Large$550'])
    // the options list still shows no price
    expect(options().textContent).not.toMatch(/\$/)
    await userEvent.click(within(prices).getByRole('button', { name: 'Large' }))
    const dialog = screen.getByRole('dialog', { name: 'Price: Large' })
    expect(within(dialog).getByLabelText('Price')).toHaveValue('$550')
    await userEvent.clear(within(dialog).getByLabelText('Price'))
    await userEvent.type(within(dialog).getByLabelText('Price'), '600')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(savePrices).toHaveBeenLastCalledWith({ productId: 'p1', scope: { kind: 'option', at: 1, value: 'Large' }, priceCents: 60000 })

    await userEvent.click(screen.getByRole('button', { name: 'Use one price for all' }))
    const one = screen.getByRole('dialog', { name: 'One price for all' })
    expect(within(one).getByText('Every option will cost this.')).toBeInTheDocument()
    await userEvent.clear(within(one).getByLabelText('Price'))
    await userEvent.type(within(one).getByLabelText('Price'), '400')
    await userEvent.click(within(one).getByRole('button', { name: 'Save' }))
    expect(savePrices).toHaveBeenLastCalledWith({ productId: 'p1', scope: { kind: 'all' }, priceCents: 40000 })
  })

  test('no single option sets the price: a price for each variant', async () => {
    card({ ...rack, variants: [v('bs', ['Birch', 'Small'], 100), v('bl', ['Birch', 'Large'], 200), v('os', ['Oak', 'Small'], 300), v('ol', ['Oak', 'Large'], 200)], page: 'shelf', photos: [] })
    const prices = screen.getByRole('group', { name: 'Prices' })
    expect(within(prices).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Birch / Small$1', 'Birch / Large$2', 'Oak / Small$3', 'Oak / Large$2'])
    await userEvent.click(within(prices).getByRole('button', { name: 'Oak / Small' }))
    expect(screen.getByRole('dialog', { name: 'Price: Oak / Small' })).toBeInTheDocument()
  })
})

describe('the variant dialog', () => {
  test('no price and no weight in it; saving sends neither, so a stored price or weight is never put back', async () => {
    vi.mocked(saveVariant).mockResolvedValue(ok)
    card()
    await userEvent.click(within(options()).getByRole('button', { name: 'Teal' }))
    const dialog = screen.getByRole('dialog', { name: 'Teal' })
    expect(within(dialog).queryByLabelText('Price')).toBeNull()
    expect(within(dialog).queryByLabelText('Weight')).toBeNull()
    await userEvent.clear(within(dialog).getByLabelText('Color'))
    await userEvent.type(within(dialog).getByLabelText('Color'), 'Green')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'For sale' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(saveVariant).toHaveBeenCalledWith({ id: 'teal', values: ['Green'], forSale: true })
  })

  test("a new one on a product with one price sends no price and no weight: the database gives it the last variant's", async () => {
    vi.mocked(addVariant).mockResolvedValue({ ok: true, data: { id: 'new' } })
    card()
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = screen.getByRole('dialog', { name: 'New variant' })
    expect(within(dialog).queryByLabelText('Price')).toBeNull()
    await userEvent.type(within(dialog).getByLabelText('Color'), 'Pink')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(addVariant).toHaveBeenCalledWith({ productId: 'p1', values: ['Pink'], forSale: true })
  })

  test('a new one on a product whose prices differ asks its price', async () => {
    vi.mocked(addVariant).mockResolvedValue({ ok: true, data: { id: 'new' } })
    card({ variants: [v('black', ['Black'], 100), v('blue', ['Blue'], 200, { weightLb: null })] })
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = screen.getByRole('dialog', { name: 'New variant' })
    expect(within(dialog).getByLabelText('Price')).toHaveValue('$2')
    await userEvent.type(within(dialog).getByLabelText('Color'), 'Pink')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(addVariant).toHaveBeenCalledWith({ productId: 'p1', values: ['Pink'], priceCents: 200, forSale: true })
  })

  test("a new one on a product priced by size takes the price of the size typed, not the last variant's; a size no variant has says the price was copied; a price typed stays", async () => {
    vi.mocked(addVariant).mockResolvedValue({ ok: true, data: { id: 'new' } })
    card({ optionNames: ['Color', 'Size'], variants: [v('bs', ['Birch', 'Small'], 35000), v('bl', ['Birch', 'Large'], 55000), v('os', ['Oak', 'Small'], 35000), v('ol', ['Oak', 'Large'], 55000)], page: 'shelf', photos: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = screen.getByRole('dialog', { name: 'New variant' })
    const price = () => within(dialog).getByLabelText('Price', { exact: true })
    // nothing typed yet: the last variant's, and the field says so
    expect(price()).toHaveValue('$550')
    expect(within(dialog).getByText('Copied from Large. Check it.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Color'), 'Maple')
    expect(price()).toHaveValue('$550')
    await userEvent.type(within(dialog).getByLabelText('Size'), 'small')
    expect(price()).toHaveValue('$350')
    expect(within(dialog).getByText('The price for Small.')).toBeInTheDocument()
    expect(within(dialog).queryByText(/Copied from/)).toBeNull()
    // a size the product does not have yet
    await userEvent.type(within(dialog).getByLabelText('Size'), 'ish')
    expect(price()).toHaveValue('$550')
    expect(within(dialog).getByText('Copied from Large. Check it.')).toBeInTheDocument()
    // a price typed is the person's own: no line, and it no longer follows the size
    await userEvent.clear(price())
    await userEvent.type(price(), '400')
    expect(within(dialog).queryByText(/Copied from|The price for/)).toBeNull()
    await userEvent.clear(within(dialog).getByLabelText('Size'))
    await userEvent.type(within(dialog).getByLabelText('Size'), 'Small')
    expect(price()).toHaveValue('$400')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(addVariant).toHaveBeenCalledWith({ productId: 'p1', values: ['Maple', 'Small'], priceCents: 40000, forSale: true })
  })

  test('accepted as it stands, the price of the size typed is what is sent', async () => {
    vi.mocked(addVariant).mockResolvedValue({ ok: true, data: { id: 'new' } })
    card({ optionNames: ['Color', 'Size'], variants: [v('bs', ['Birch', 'Small'], 35000), v('bl', ['Birch', 'Large'], 55000)], page: 'shelf', photos: [] })
    await userEvent.click(screen.getByRole('button', { name: 'Add' }))
    const dialog = screen.getByRole('dialog', { name: 'New variant' })
    await userEvent.type(within(dialog).getByLabelText('Color'), 'Maple')
    await userEvent.type(within(dialog).getByLabelText('Size'), 'Small')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(addVariant).toHaveBeenCalledWith({ productId: 'p1', values: ['Maple', 'Small'], priceCents: 35000, forSale: true })
  })
})

describe('swatches', () => {
  test('a splotch of the real colour beside each name; a name with no colour on file has the pale ring and says so; Not for sale stays', () => {
    card()
    expect(rowOf('Black').querySelector('[data-swatch="colour"]')).toHaveStyle({ backgroundColor: 'rgb(0, 0, 0)' })
    expect(rowOf('Blue').querySelector('[data-swatch="colour"]')).toHaveStyle({ backgroundColor: 'rgb(1, 186, 213)' })
    expect(rowOf('Teal').querySelector('[data-swatch="none"]')).not.toBeNull()
    expect(within(rowOf('Teal')).getByText('No colour on file')).toBeInTheDocument()
    expect(within(rowOf('Teal')).getByText('Not for sale')).toBeInTheDocument()
    expect(within(rowOf('Black')).queryByText('No colour on file')).toBeNull()
  })

  test("the colours are the website's for the page that draws the product: a chair's Orange is not a table's, and a wood is its picture", () => {
    const { unmount } = card({ variants: [v('o', ['Orange'])], photos: [] })
    expect(rowOf('Orange').querySelector('[data-swatch]')).toHaveStyle({ backgroundColor: 'rgb(247, 144, 30)' })
    unmount()
    const chair = card({ variants: [v('o', ['Orange']), v('r', ['Rose'])], photos: [], page: 'chair' })
    expect(rowOf('Orange').querySelector('[data-swatch]')).toHaveStyle({ backgroundColor: 'rgb(226, 105, 46)' })
    // the website spells it Rosé: the name is matched without the accent
    expect(rowOf('Rose').querySelector('[data-swatch="colour"]')).not.toBeNull()
    chair.unmount()
    card({ variants: [v('w', ['Walnut'])], photos: [], page: 'shelf' })
    expect((rowOf('Walnut').querySelector('[data-swatch="image"]') as HTMLElement).style.backgroundImage).toBe('url("/swatches/walnut.webp")')
  })

  test('an option that is not a colour (Size alone) draws no splotch and says nothing of colours', () => {
    card({ optionNames: ['Size'], variants: [v('s', ['Small']), v('l', ['Large'])], photos: [] })
    expect(options().querySelector('[data-swatch]')).toBeNull()
    expect(screen.queryByText('No colour on file')).toBeNull()
  })

  test('where the website shows the option values is said under the option names', () => {
    card()
    expect(screen.getByText("On the website: The name on each colour's button.")).toBeInTheDocument()
  })
})

describe('a photo for each colour', () => {
  test("each row shows the photo the website switches to for it (the first tied to it, never the drawing), or none", () => {
    card()
    expect(within(rowOf('Black')).getByRole('img', { name: 'The photo for Black' })).toHaveAttribute('src', expect.stringContaining('/images/kit/p2.svg'))
    expect(within(rowOf('Blue')).getByRole('img', { name: 'The photo for Blue' })).toBeInTheDocument()
    expect(within(rowOf('Teal')).getByRole('img', { name: 'No photo for Teal' })).toBeInTheDocument()
    expect(within(rowOf('Teal')).getByRole('button', { name: 'Choose photo for Teal' })).toBeInTheDocument()
  })

  test("Choose photo offers the product's photos but the drawing, each with what it belongs to now; a press makes it that colour's alone", async () => {
    vi.mocked(setVariantPhoto).mockResolvedValue(ok)
    card()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Teal' }))
    const dialog = screen.getByRole('dialog', { name: 'Photo for Teal' })
    expect(within(dialog).getByText('The page switches to this photo when the colour is picked. The cart shows it too. A photo taken from another colour leaves that colour with none. There is no Undo here. To go back, choose the old photo again for each colour that changed.')).toBeInTheDocument()
    const tiles = within(within(dialog).getByRole('group', { name: 'Photos' })).getAllByRole('button')
    expect(tiles.map((tile) => tile.textContent)).toEqual(['Main viewEvery colour', 'In blackBlack', 'In blueBlue'])
    // it has none yet: nothing to take away
    expect(within(dialog).queryByRole('button', { name: 'No photo' })).toBeNull()
    await userEvent.click(tiles[0])
    expect(setVariantPhoto).toHaveBeenCalledWith({ variantId: 'teal', photoId: 'p1' })
    expect(placePhoto).not.toHaveBeenCalled()
  })

  test('the one it has is marked; No photo takes it away; pressing the same one changes nothing', async () => {
    vi.mocked(setVariantPhoto).mockResolvedValue(ok)
    card()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Black' }))
    let dialog = screen.getByRole('dialog', { name: 'Photo for Black' })
    expect(within(dialog).getByRole('button', { name: 'In black' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(dialog).getByRole('button', { name: 'In black' }))
    expect(setVariantPhoto).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Black' }))
    dialog = screen.getByRole('dialog', { name: 'Photo for Black' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'No photo' }))
    expect(setVariantPhoto).toHaveBeenCalledWith({ variantId: 'black', photoId: null })
  })

  test('a refusal shows in the dialog, which stays open', async () => {
    vi.mocked(setVariantPhoto).mockResolvedValue({ ok: false, message: 'That photo cannot be used here.' })
    card()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Teal' }))
    const dialog = screen.getByRole('dialog', { name: 'Photo for Teal' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Main view' }))
    expect(await within(dialog).findByText('That photo cannot be used here.')).toBeInTheDocument()
  })

  test("on a product with a slideshow a colour the photo joins that one's slideshow, first; there is no No photo", async () => {
    vi.mocked(placePhoto).mockResolvedValue(ok)
    const shelf = { optionNames: ['Color'], variants: [v('birch', ['Birch']), v('oak', ['Oak'])], page: 'shelf' as const }
    // a slideshow is by what its photos show, tied or not: the one that leads Birch's here is not tied to it
    const shows = (one: ProductPhoto, ...optionValues: string[]): ProductPhoto => ({ ...one, optionValues })
    card({ ...shelf, photos: [shows(photo('p1', 'Birch front', 0, null), 'Birch'), shows(photo('p2', 'Birch side', 1, 'birch'), 'Birch'), photo('p3', 'Being made', 2, null)] })
    expect(screen.getByRole('img', { name: 'The photo for Birch' })).toHaveAttribute('src', '/images/kit/p1.svg')
    expect(screen.getByRole('img', { name: 'No photo for Oak' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Birch' }))
    let dialog = screen.getByRole('dialog', { name: 'Photo for Birch' })
    expect(within(dialog).getByText("It becomes the first photo of this one's slideshow. The cart shows it too.")).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'No photo' })).toBeNull()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Being made' }))
    // before the one that leads its slideshow now
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'p3', before: 'p1', box: { variantId: 'birch' } })
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Oak' }))
    dialog = screen.getByRole('dialog', { name: 'Photo for Oak' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Birch side' }))
    // Oak has none: it is simply Oak's
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'p2', before: null, box: { variantId: 'oak' } })
    expect(setVariantPhoto).not.toHaveBeenCalled()
  })

  test('a photo chosen for a slideshow can be undone from the card: one press, every photo back where it was and the photo what it was', async () => {
    vi.mocked(placePhoto).mockResolvedValue(ok)
    vi.mocked(undoPhotoMove).mockResolvedValue(ok)
    const shelf = { optionNames: ['Color'], variants: [v('birch', ['Birch']), v('oak', ['Oak'])], page: 'shelf' as const }
    const shows = (one: ProductPhoto, ...optionValues: string[]): ProductPhoto => ({ ...one, optionValues })
    // the photo chosen sits EARLIER than the slideshow's first: the case two moves by hand do not put back
    const stored = [photo('p1', 'Being made', 0, null), shows(photo('p2', 'Birch front', 1, 'birch'), 'Birch'), shows(photo('p3', 'Birch side', 2, 'birch'), 'Birch')]
    const { rerender } = card({ ...shelf, photos: stored })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Choose photo for Birch' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Photo for Birch' })).getByRole('button', { name: 'Being made' }))
    const to = { before: 'p2', box: { variantId: 'birch' } }
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'p1', ...to })
    // the save is back with the photos as the move left them
    rerender(cardOf({ ...shelf, photos: placePhotoIn(stored, 'p1', to, shelf.variants)! }))
    const line = screen.getByRole('status')
    expect(within(line).getByText('Being made is now first for Birch.')).toBeInTheDocument()
    await userEvent.click(within(line).getByRole('button', { name: 'Undo' }))
    expect(undoPhotoMove).toHaveBeenCalledWith({
      id: 'p1',
      rows: [{ id: 'p1', left: 0, was: 0 }, { id: 'p2', left: 1, was: 1 }, { id: 'p3', left: 2, was: 2 }],
      left: { variantId: 'birch', optionValues: ['Birch'] },
      was: { variantId: null, optionValues: [] },
    })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })
})
