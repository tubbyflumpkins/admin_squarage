import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import type { ProductPhoto, Variant } from './catalog'
import PhotosCard from './PhotosCard'
import { placePhoto, savePhoto, undoPhotoMove } from './actions'
import { placePhotoIn } from './photoOrder'
import { sendPhotos } from './upload'

// The upload (upload.ts has its own tests) and the actions are stood in: nothing leaves the page
vi.mock('./upload', () => ({ sendPhotos: vi.fn() }))
vi.mock('./actions', () => ({ savePhoto: vi.fn(), placePhoto: vi.fn(), removePhoto: vi.fn(), undoPhotoMove: vi.fn() }))

const variants: Variant[] = [
  { id: 'v1', optionValues: ['Black'], priceCents: 45000, weightLb: null, forSale: true },
  { id: 'v2', optionValues: ['Natural'], priceCents: 45000, weightLb: null, forSale: true },
]
const photos: ProductPhoto[] = [
  { id: 'ph1', url: '/images/kit/chair.svg', alt: 'The chair from the front', position: 0, isDimensions: false, variantId: null, optionValues: [] },
  { id: 'ph2', url: '/images/kit/stool.svg', alt: '', position: 1, isDimensions: false, variantId: 'v1', optionValues: ['Black'] },
  { id: 'ph3', url: '/images/kit/table.svg', alt: 'Its sizes', position: 2, isDimensions: true, variantId: null, optionValues: [] },
]

function cardOf(over: Partial<Parameters<typeof PhotosCard>[0]> = {}) {
  const props = { productId: 'p1', optionNames: ['Color'], variants, photos, page: 'table' as const, storeConnected: true, ...over }
  return (
    <ToastProvider>
      <PhotosCard {...props} />
    </ToastProvider>
  )
}
const card = (over: Partial<Parameters<typeof PhotosCard>[0]> = {}) => render(cardOf(over))
const input = (container: HTMLElement) => container.querySelector('input[type="file"]') as HTMLInputElement
const jpeg = (name: string) => new File(['x'], name, { type: 'image/jpeg' })

beforeEach(() => {
  vi.mocked(sendPhotos).mockReset()
  vi.mocked(savePhoto).mockReset()
  vi.mocked(placePhoto).mockReset()
  vi.mocked(undoPhotoMove).mockReset()
})

const transfer = () => ({ dataTransfer: { effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn() } })
const tileOf = (name: string | RegExp) => screen.getByRole('button', { name }).closest('[data-sort-tile]') as HTMLElement
/** Drags a tile onto another (jsdom has no layout, so a tile's left half: just before it), or onto a box (its end), and lets go. */
async function drag(name: string | RegExp, onto: HTMLElement) {
  const box = onto.closest('[data-sort-box]') as HTMLElement
  fireEvent.dragStart(tileOf(name), transfer())
  fireEvent.dragOver(onto, transfer())
  // the drop starts the save: awaited, so what the page does while it is out can be read
  await act(async () => {
    fireEvent.drop(box, transfer())
  })
}
const tileNames = (within_: HTMLElement = document.body) => Array.from(within_.querySelectorAll('[data-sort-tile] [role="button"]')).map((tile) => tile.getAttribute('aria-labelledby') && document.getElementById(tile.getAttribute('aria-labelledby')!)?.textContent)

test('the photos in order: each named by its alt text or its place, its option or Every option quiet under it, the drawing marked Dimensions; one opens its dialog', async () => {
  card()
  const tiles = screen.getAllByRole('button', { name: /^(The chair from the front|Photo 2|Its sizes)$/ })
  expect(tiles.map((tile) => tile.textContent)).toEqual(['The chair from the frontEvery colour', 'Photo 2Black', 'Its sizesEvery colourDimensions'])
  expect(tiles.map((tile) => tile.getAttribute('aria-describedby') && document.getElementById(tile.getAttribute('aria-describedby')!)?.textContent)).toEqual(['Every colour', 'Black', 'Every colour'])
  // a splotch of its colour beside what it belongs to: Black is on file for a table
  expect(tiles[1].querySelector('[data-swatch="colour"]')).not.toBeNull()
  expect(tiles[0].querySelector('[data-swatch]')).toBeNull()
  expect(within(tiles[2]).getByText('Dimensions')).toBeInTheDocument()
  await userEvent.click(tiles[1])
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByLabelText('Belongs to')).toHaveValue('v1')
  // its place is the card's to change, not the dialog's
  expect(within(dialog).queryByRole('button', { name: 'Move earlier' })).toBeNull()
  expect(dialog.querySelector('[data-swatch="colour"]')).not.toBeNull()
  expect(within(dialog).getByRole('switch', { name: 'Dimensions drawing' })).toHaveAttribute('aria-checked', 'false')
})

test('a product with no options: no option on any tile, no Belongs to, and a photo still tied to its one variant is saved as every option', async () => {
  vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
  const only: Variant[] = [{ id: 'v0', optionValues: [], priceCents: 45000, weightLb: null, forSale: true }]
  card({ optionNames: [], variants: only, photos: [photos[0], { ...photos[1], variantId: 'v0' }] })
  const tiles = screen.getAllByRole('button', { name: /^(The chair from the front|Photo 2)$/ })
  expect(tiles.map((tile) => tile.textContent)).toEqual(['The chair from the front', 'Photo 2'])
  for (const tile of tiles) expect(tile).not.toHaveAttribute('aria-describedby')
  await userEvent.click(tiles[1])
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).queryByLabelText('Belongs to')).toBeNull()
  await userEvent.type(within(dialog).getByLabelText('Alt text'), 'The stool')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'The stool', variantId: null, isDimensions: false })
})

test('no photos: a quiet empty card with Add photos', () => {
  card({ photos: [] })
  expect(screen.getByText('No photos yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeEnabled()
})

test('no store connected: the card says so at once and Add photos is disabled; the photos still open and save', async () => {
  vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
  card({ storeConnected: false })
  expect(screen.getByText('Photo storage is not connected yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeDisabled()
  expect(sendPhotos).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  await userEvent.type(within(dialog).getByLabelText('Alt text'), 'The stool')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'The stool', isDimensions: false })
})

test('connected: no word about the store', () => {
  card()
  expect(screen.queryByText('Photo storage is not connected yet.')).toBeNull()
})

test('several files: sent one call for all, the line counts along, the button waits, and each that failed is named', async () => {
  let finish: (failures: { name: string; why: string }[]) => void = () => {}
  let step: (at: number, total: number) => void = () => {}
  vi.mocked(sendPhotos).mockImplementation((_, __, onStep) => {
    step = onStep
    return new Promise((resolve) => (finish = resolve))
  })
  const { container } = card()
  const files = [jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.HEIC')]
  await userEvent.upload(input(container), files)
  expect(vi.mocked(sendPhotos).mock.calls[0].slice(0, 2)).toEqual(['p1', files])
  act(() => step(2, 3))
  expect(screen.getByRole('status')).toHaveTextContent('Uploading 2 of 3')
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeDisabled()
  await act(async () => finish([{ name: 'c.HEIC', why: 'It is not a JPEG, PNG or WebP.' }]))
  expect(screen.queryByText(/Uploading/)).toBeNull()
  expect(screen.getByRole('alert')).toHaveTextContent('c.HEIC: It is not a JPEG, PNG or WebP.')
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeEnabled()
})

test("a photo in the store is asked of the optimizer at the size it is drawn: a tile's 10rem, the dialog's 8rem box", async () => {
  // Invented: the store's real host is never written in this repo
  const host = 'teststore123.public.blob.vercel-storage.com'
  vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', host)
  try {
    card({ photos: [{ ...photos[0], url: `https://${host}/catalog/p1/chair-Ab12.png` }] })
    const tile = screen.getByRole('button', { name: 'The chair from the front' })
    expect(tile.querySelector('img')).toHaveAttribute('sizes', '10rem')
    await userEvent.click(tile)
    expect(within(screen.getByRole('dialog', { name: 'Photo' })).getByRole('img')).toHaveAttribute('sizes', '8rem')
  } finally {
    vi.unstubAllEnvs()
  }
})

test('uploads paused (the repo backup is on): one line says so and Add photos is disabled; the photos still open and save', async () => {
  vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
  card({ uploadsPaused: true })
  expect(screen.getByText('Photo uploads are paused until the photo store is back.')).toBeInTheDocument()
  expect(screen.queryByText('Photo storage is not connected yet.')).toBeNull()
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  await userEvent.type(within(dialog).getByLabelText('Alt text'), 'The stool')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'The stool', isDimensions: false })
})

test('the alt text says where the website uses it, and the photo shows the option values it is marked with', async () => {
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByText(/On the website: Read out for the photo, and shown if it cannot load\. Name an option here only when the photo shows it\./)).toBeInTheDocument()
  expect(within(dialog).getByText('Shows: Black.')).toBeInTheDocument()
})

test('an alt that names a value the photo is not marked as showing warns, and still saves', async () => {
  vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  // Black is what it shows: no warning
  await userEvent.type(within(dialog).getByLabelText('Alt text'), 'Black stool')
  expect(within(dialog).queryByText(/not marked as showing/)).toBeNull()
  await userEvent.type(within(dialog).getByLabelText('Alt text'), ' by the Natural wall')
  expect(within(dialog).getByText(/names Natural, which this photo is not marked as showing/)).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'Black stool by the Natural wall', isDimensions: false })
})

// Photos by drag. The order is the product's one order (the website's); the card shows a move at once and saves it.
test('Belongs to on a product with one slideshow starts from what the photo is tied to, and is sent only when it is changed here', async () => {
  vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  let dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByLabelText('Belongs to')).toHaveValue('v1')
  await userEvent.selectOptions(within(dialog).getByLabelText('Belongs to'), 'Natural')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenLastCalledWith({ id: 'ph2', alt: '', variantId: 'v2', isDimensions: false })
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  dialog = screen.getByRole('dialog', { name: 'Photo' })
  await userEvent.selectOptions(within(dialog).getByLabelText('Belongs to'), 'Every colour')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenLastCalledWith({ id: 'ph2', alt: '', variantId: null, isDimensions: false })
  // made the drawing: nothing about what it belongs to is sent (the drawing belongs to none, whatever a row says)
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  dialog = screen.getByRole('dialog', { name: 'Photo' })
  await userEvent.click(within(dialog).getByRole('switch', { name: 'Dimensions drawing' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(savePhoto).toHaveBeenLastCalledWith({ id: 'ph2', alt: '', isDimensions: true })
})

describe('one grid (a product the website gives one slideshow)', () => {
  test('a photo dragged onto another goes just before it: shown at once, and saved by the two ids, with no box', async () => {
    let finish: (result: { ok: true; data: undefined }) => void = () => {}
    vi.mocked(placePhoto).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    card()
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    expect(tileNames()).toEqual(['The chair from the front', 'Photo 2', 'Its sizes'])
    await drag('Its sizes', tileOf('The chair from the front'))
    expect(placePhoto).toHaveBeenCalledWith({ id: 'ph3', before: 'ph1' })
    // while it saves, the page already shows it (the place numbers follow: the untitled one is now third)
    expect(tileNames()).toEqual(['Its sizes', 'The chair from the front', 'Photo 3'])
    await act(async () => finish({ ok: true, data: undefined }))
  })

  test('dragged to the end of the grid it goes last; dropped where it is, nothing is sent', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    const { container } = card()
    const grid = container.querySelector('[data-sort-box="all"]') as HTMLElement
    await drag('The chair from the front', grid)
    expect(placePhoto).toHaveBeenCalledWith({ id: 'ph1', before: null })
    vi.mocked(placePhoto).mockClear()
    await drag('The chair from the front', tileOf('Photo 2'))
    await drag('Its sizes', grid)
    expect(placePhoto).not.toHaveBeenCalled()
  })

  test("each tile's menu is the keyboard and touch way: Move earlier, Move later, Move to the front, only where there is somewhere to go", async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    card()
    const items = async (name: string) => {
      await userEvent.click(screen.getByRole('button', { name }))
      const labels = screen.getAllByRole('menuitem').map((item) => item.textContent)
      await userEvent.keyboard('{Escape}')
      return labels
    }
    expect(await items('Move The chair from the front')).toEqual(['Move later'])
    expect(await items('Move Photo 2')).toEqual(['Move earlier', 'Move later'])
    expect(await items('Move Its sizes')).toEqual(['Move earlier', 'Move to the front'])
    await userEvent.click(screen.getByRole('button', { name: 'Move The chair from the front' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move later' }))
    // later is just before the one after its neighbour
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'ph1', before: 'ph3' })
    await userEvent.click(screen.getByRole('button', { name: 'Move Its sizes' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to the front' }))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'ph3', before: 'ph1' })
    // once that save is back the photos are the stored ones again, and the untitled one is Photo 2 as before
    await userEvent.click(await screen.findByRole('button', { name: 'Move Photo 2' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move later' }))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'ph2', before: null })
  })

  test('a move that is refused is a toast, and the photos go back to what is stored', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: false, message: 'The photos have changed. Look again.' })
    card()
    await drag('Its sizes', tileOf('The chair from the front'))
    expect(await screen.findByText('The photos have changed. Look again.')).toBeInTheDocument()
    await waitFor(() => expect(tileNames()).toEqual(['The chair from the front', 'Photo 2', 'Its sizes']))
  })

  test('a move that saved leaves a line saying what it did, with Undo: every photo back at the position it had, said by ids; then the line is gone', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    vi.mocked(undoPhotoMove).mockResolvedValue({ ok: true, data: undefined })
    // stored positions with a gap, as old rows have them
    const stored = [photos[0], { ...photos[1], position: 4 }, { ...photos[2], position: 9 }]
    const { rerender } = card({ photos: stored })
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await drag('Its sizes', tileOf('The chair from the front'))
    // the save is back and the page has the stored photos again, as the move left them
    rerender(cardOf({ photos: placePhotoIn(stored, 'ph3', { before: 'ph1' }, variants)! }))
    const line = screen.getByRole('status')
    expect(within(line).getByText('Moved Its sizes.')).toBeInTheDocument()
    await userEvent.click(within(line).getByRole('button', { name: 'Undo' }))
    expect(undoPhotoMove).toHaveBeenCalledWith({
      id: 'ph3',
      rows: [{ id: 'ph3', left: 0, was: 9 }, { id: 'ph1', left: 1, was: 0 }, { id: 'ph2', left: 2, was: 4 }],
      left: { variantId: null, optionValues: [] },
      was: { variantId: null, optionValues: [] },
    })
    expect(await screen.findByText('Put back.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  test('Undo is offered only while the photos are as the move left them; a refused move offers none; a refused Undo is a toast', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    const { rerender } = card()
    await drag('Its sizes', tileOf('The chair from the front'))
    const moved = placePhotoIn(photos, 'ph3', { before: 'ph1' }, variants)!
    rerender(cardOf({ photos: moved }))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    // something else changed them since (another tab, a photo removed): the line goes
    rerender(cardOf({ photos: moved.slice(0, 2) }))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    rerender(cardOf({ photos: moved }))
    // the database is asked all the same, and may refuse
    vi.mocked(undoPhotoMove).mockResolvedValue({ ok: false, message: 'That photo has moved since. Put it back by hand.' })
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText('That photo has moved since. Put it back by hand.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    // a move that is refused leaves nothing to undo
    vi.mocked(placePhoto).mockResolvedValue({ ok: false, message: 'The photos have changed. Look again.' })
    await drag('Photo 3', tileOf('Its sizes'))
    rerender(cardOf({ photos: placePhotoIn(moved, 'ph2', { before: 'ph3' }, variants)! }))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  test('a chair is one grid too, whatever its colours', () => {
    card({ page: 'chair' })
    expect(screen.queryAllByRole('region')).toHaveLength(0)
    expect(screen.getByText('Drag a photo to reorder. This is the order the website shows.')).toBeInTheDocument()
  })
})

describe('a box for each colour (a product the website gives a slideshow a colour)', () => {
  const shelfVariants: Variant[] = [
    { id: 'birch', optionValues: ['Birch'], priceCents: 45000, weightLb: null, forSale: true },
    { id: 'teal', optionValues: ['Teal'], priceCents: 45000, weightLb: null, forSale: true },
    { id: 'oak', optionValues: ['Oak'], priceCents: 45000, weightLb: null, forSale: true },
  ]
  const shot = (id: string, alt: string, position: number, variantId: string | null, isDimensions = false): ProductPhoto => ({
    id, url: '/images/kit/shelf.svg', alt, position, isDimensions, variantId, optionValues: variantId ? shelfVariants.find((v) => v.id === variantId)!.optionValues : [],
  })
  const shelfPhotos = [shot('a', 'Birch front', 0, 'birch'), shot('b', 'Oak front', 1, 'oak'), shot('c', 'Birch side', 2, 'birch'), shot('d', 'Being made', 3, null), shot('e', 'Its sizes', 4, null, true)]
  const shelf = (over: Partial<Parameters<typeof PhotosCard>[0]> = {}) => card({ page: 'shelf', variants: shelfVariants, photos: shelfPhotos, ...over })
  const region = (name: string | RegExp) => screen.getByRole('region', { name })

  test("one box a variant in their order, each its slideshow in the product's order with its splotch, then Every colour, and the drawing apart", () => {
    shelf()
    expect(screen.getAllByRole('region').map((box) => within(box).getByRole('heading', { level: 4 }).textContent)).toEqual(['Birch', 'TealNo colour on file', 'Oak', 'Every colour', 'Dimensions drawing'])
    expect(tileNames(region('Birch'))).toEqual(['Birch front', 'Birch side'])
    expect(tileNames(region('Oak'))).toEqual(['Oak front'])
    expect(tileNames(region('Every colour'))).toEqual(['Being made'])
    expect(tileNames(region('Dimensions drawing'))).toEqual(['Its sizes'])
    expect(within(region(/Teal/)).getByText('No photos yet. Drag one here.')).toBeInTheDocument()
    // the wood's picture, and a pale ring for a name with no colour on file
    expect(within(region('Birch')).getByRole('heading').querySelector('[data-swatch="image"]')).not.toBeNull()
    expect(within(region(/Teal/)).getByRole('heading').querySelector('[data-swatch="none"]')).not.toBeNull()
    expect(within(region('Every colour')).getByRole('heading').querySelector('[data-swatch]')).toBeNull()
    // the box says what a photo belongs to: no line of it on the tile
    expect(screen.getByRole('button', { name: 'Birch front' })).not.toHaveAttribute('aria-describedby')
  })

  test('dragged within its box it is reordered, still that colour\'s', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    shelf()
    await drag('Birch side', tileOf('Birch front'))
    expect(placePhoto).toHaveBeenCalledWith({ id: 'c', before: 'a', box: { variantId: 'birch' } })
  })

  test("dragged into another box it belongs to that colour and keeps its place in the product's order: no place is sent, and it shows there at once where that place puts it", async () => {
    let finish: (result: { ok: true; data: undefined }) => void = () => {}
    vi.mocked(placePhoto).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    shelf()
    // dropped on a tile of the other box all the same: the box as a whole, never a place in it
    await drag('Birch side', tileOf('Oak front'))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'c', box: { variantId: 'oak' } })
    // Birch side is third of the product's photos and Oak front second: it is after it in Oak's slideshow
    expect(tileNames(region('Oak'))).toEqual(['Oak front', 'Birch side'])
    expect(tileNames(region('Birch'))).toEqual(['Birch front'])
    await act(async () => finish({ ok: true, data: undefined }))
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    await drag('Birch front', region('Every colour'))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'a', box: { variantId: null } })
    await drag('Being made', region(/Teal/))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'd', box: { variantId: 'teal' } })
  })

  test("Undo after a move to another box: the line says where it sits there, and Undo sends what it was tied to and showed, even what no screen can make", async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    vi.mocked(undoPhotoMove).mockResolvedValue({ ok: true, data: undefined })
    // Being made is tied to nothing and shows values no one variant has: it is with Every colour, and no screen can give a photo such values
    const odd = shelfPhotos.map((photo) => (photo.id === 'd' ? { ...photo, optionValues: ['Birch', 'Matte'] } : photo))
    const { rerender } = shelf({ photos: odd })
    expect(tileNames(region('Every colour'))).toEqual(['Being made'])
    await drag('Being made', region('Birch'))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'd', box: { variantId: 'birch' } })
    rerender(cardOf({ page: 'shelf', variants: shelfVariants, photos: placePhotoIn(odd, 'd', { box: { variantId: 'birch' } }, shelfVariants)! }))
    expect(within(screen.getByRole('status')).getByText('Moved Being made to Birch. It is last there.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undoPhotoMove).toHaveBeenCalledWith({
      id: 'd',
      rows: ['a', 'b', 'c', 'd', 'e'].map((id, at) => ({ id, left: at, was: at })),
      left: { variantId: 'birch', optionValues: ['Birch'] },
      was: { variantId: null, optionValues: ['Birch', 'Matte'] },
    })
  })

  test('Undo after a move inside a box says only that it moved; into a box of one, no word of where', async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    const { rerender } = shelf()
    await drag('Birch side', tileOf('Birch front'))
    const within_ = placePhotoIn(shelfPhotos, 'c', { before: 'a', box: { variantId: 'birch' } }, shelfVariants)!
    rerender(cardOf({ page: 'shelf', variants: shelfVariants, photos: within_ }))
    expect(within(screen.getByRole('status')).getByText('Moved Birch side.')).toBeInTheDocument()
    await drag('Birch side', region(/Teal/))
    rerender(cardOf({ page: 'shelf', variants: shelfVariants, photos: placePhotoIn(within_, 'c', { box: { variantId: 'teal' } }, shelfVariants)! }))
    expect(within(screen.getByRole('status')).getByText('Moved Birch side to Teal.')).toBeInTheDocument()
  })

  test("Belongs to starts from the box the photo is in, by what it shows, not from what it is tied to; the alt text alone sends nothing about it; changed, it is sent", async () => {
    vi.mocked(savePhoto).mockResolvedValue({ ok: true, data: undefined })
    // Birch side shows Birch in its own spelling and is tied to nothing: it is in Birch's box all the same
    const untied = shelfPhotos.map((photo) => (photo.id === 'c' ? { ...photo, variantId: null, optionValues: [' birch'] } : photo))
    shelf({ photos: untied })
    expect(tileNames(region('Birch'))).toEqual(['Birch front', 'Birch side'])
    await userEvent.click(screen.getByRole('button', { name: 'Birch side' }))
    let dialog = screen.getByRole('dialog', { name: 'Photo' })
    expect(within(dialog).getByLabelText('Belongs to')).toHaveValue('birch')
    expect(dialog.querySelector('[data-swatch="image"]')).not.toBeNull()
    await userEvent.type(within(dialog).getByLabelText('Alt text'), ' again')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    // nothing about what it belongs to: the row keeps its tie to nothing and its own spelling
    expect(savePhoto).toHaveBeenLastCalledWith({ id: 'c', alt: 'Birch side again', isDimensions: false })
    await userEvent.click(screen.getByRole('button', { name: 'Birch side' }))
    dialog = screen.getByRole('dialog', { name: 'Photo' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Belongs to'), 'Every colour')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    // tied to nothing before and after, yet it is a change: sent, so it leaves Birch's box
    expect(savePhoto).toHaveBeenLastCalledWith({ id: 'c', alt: 'Birch side', variantId: null, isDimensions: false })
    // one with every colour that shows a finish alone opens on Every colour
    await userEvent.click(screen.getByRole('button', { name: 'Being made' }))
    expect(within(screen.getByRole('dialog', { name: 'Photo' })).getByLabelText('Belongs to')).toHaveValue('every')
  })

  test('the drawing does not drag, and nothing is dropped in its box', async () => {
    shelf()
    expect(tileOf('Its sizes')).toHaveAttribute('draggable', 'false')
    await drag('Birch front', region('Dimensions drawing'))
    expect(placePhoto).not.toHaveBeenCalled()
    // it has no menu: there is nowhere for it to go
    expect(screen.queryByRole('button', { name: 'Move Its sizes' })).toBeNull()
  })

  test("the menu: earlier and later within its box, and Move to each other box", async () => {
    vi.mocked(placePhoto).mockResolvedValue({ ok: true, data: undefined })
    shelf()
    await userEvent.click(screen.getByRole('button', { name: 'Move Birch front' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Move later', 'Move to Teal', 'Move to Oak', 'Move to Every colour'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move later' }))
    // last of its box, not of all the photos
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'a', before: null, box: { variantId: 'birch' } })
    await userEvent.click(screen.getByRole('button', { name: 'Move Oak front' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Move to Birch', 'Move to Teal', 'Move to Every colour'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to Teal' }))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'b', box: { variantId: 'teal' } })
    await userEvent.click(screen.getByRole('button', { name: 'Move Being made' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Move to Birch' }))
    expect(placePhoto).toHaveBeenLastCalledWith({ id: 'd', box: { variantId: 'birch' } })
  })

  describe('a box is by what a photo shows, as the website files it', () => {
    const sized: Variant[] = [
      { id: 'ws', optionValues: ['Walnut', 'Small'], priceCents: 35000, weightLb: null, forSale: true },
      { id: 'wl', optionValues: ['Walnut', 'Large'], priceCents: 55000, weightLb: null, forSale: true },
    ]
    const row = (id: string, alt: string, position: number, variantId: string | null, optionValues: string[]): ProductPhoto => ({ id, url: '/images/kit/shelf.svg', alt, position, isDimensions: false, variantId, optionValues })
    const rows = [
      row('t', 'Tied small', 0, 'ws', ['Walnut', 'Small']),
      row('u', 'Untied small', 1, null, ['walnut', 'small']),
      row('f', 'Walnut alone', 2, null, ['Walnut']),
      row('n', 'Being made', 3, null, []),
    ]
    const rack = () => shelf({ optionNames: ['Color', 'Size'], variants: sized, photos: rows })

    test('an untied photo that shows a variant is in its box; one that shows a finish alone is with every option and says what it shows', () => {
      rack()
      expect(tileNames(region('Walnut / Small'))).toEqual(['Tied small', 'Untied small'])
      expect(tileNames(region('Walnut / Large'))).toEqual([])
      expect(tileNames(region('Every option'))).toEqual(['Walnut alone', 'Being made'])
      const alone = screen.getByRole('button', { name: 'Walnut alone' })
      expect(document.getElementById(alone.getAttribute('aria-describedby')!)?.textContent).toBe('Shows Walnut on the website. Another box changes that.')
      expect(screen.getByRole('button', { name: 'Being made' })).not.toHaveAttribute('aria-describedby')
      expect(screen.getByRole('button', { name: 'Untied small' })).not.toHaveAttribute('aria-describedby')
    })

    test('reordered inside Every option it still says what it shows: the page changes its place and nothing else', async () => {
      let finish: (result: { ok: true; data: undefined }) => void = () => {}
      vi.mocked(placePhoto).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
      rack()
      await userEvent.click(screen.getByRole('button', { name: 'Move Walnut alone' }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Move later' }))
      expect(placePhoto).toHaveBeenLastCalledWith({ id: 'f', before: null, box: { variantId: null } })
      // shown at once, while the save is still out
      expect(tileNames(region('Every option'))).toEqual(['Being made', 'Walnut alone'])
      const alone = screen.getByRole('button', { name: 'Walnut alone' })
      expect(document.getElementById(alone.getAttribute('aria-describedby')!)?.textContent).toBe('Shows Walnut on the website. Another box changes that.')
      await act(async () => finish({ ok: true, data: undefined }))
    })

    test('reordered inside a variant\'s box an untied photo stays in it', async () => {
      let finish: (result: { ok: true; data: undefined }) => void = () => {}
      vi.mocked(placePhoto).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
      rack()
      await drag('Untied small', tileOf('Tied small'))
      expect(placePhoto).toHaveBeenLastCalledWith({ id: 'u', before: 't', box: { variantId: 'ws' } })
      expect(tileNames(region('Walnut / Small'))).toEqual(['Untied small', 'Tied small'])
      await act(async () => finish({ ok: true, data: undefined }))
    })
  })

  test('a shelf with no options has nothing to box by: one grid', () => {
    shelf({ optionNames: [], variants: [{ id: 'v0', optionValues: [], priceCents: 1, weightLb: null, forSale: true }], photos: [shot('d', 'Being made', 0, null)] })
    expect(screen.queryAllByRole('region')).toHaveLength(0)
  })
})
