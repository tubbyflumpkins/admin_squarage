import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import type { ProductPhoto, Variant } from './catalog'
import PhotosCard from './PhotosCard'
import { savePhoto } from './actions'
import { sendPhotos } from './upload'

// The upload (upload.ts has its own tests) and the actions are stood in: nothing leaves the page
vi.mock('./upload', () => ({ sendPhotos: vi.fn() }))
vi.mock('./actions', () => ({ savePhoto: vi.fn(), movePhoto: vi.fn(), removePhoto: vi.fn() }))

const variants: Variant[] = [
  { id: 'v1', optionValues: ['Black'], priceCents: 45000, weightLb: null, forSale: true },
  { id: 'v2', optionValues: ['Natural'], priceCents: 45000, weightLb: null, forSale: true },
]
const photos: ProductPhoto[] = [
  { id: 'ph1', url: '/images/kit/chair.svg', alt: 'The chair from the front', position: 0, isDimensions: false, variantId: null, optionValues: [] },
  { id: 'ph2', url: '/images/kit/stool.svg', alt: '', position: 1, isDimensions: false, variantId: 'v1', optionValues: ['Black'] },
  { id: 'ph3', url: '/images/kit/table.svg', alt: 'Its sizes', position: 2, isDimensions: true, variantId: null, optionValues: [] },
]

function card(over: Partial<Parameters<typeof PhotosCard>[0]> = {}) {
  const props = { productId: 'p1', optionNames: ['Color'], variants, photos, storeConnected: true, ...over }
  return render(
    <ToastProvider>
      <PhotosCard {...props} />
    </ToastProvider>,
  )
}
const input = (container: HTMLElement) => container.querySelector('input[type="file"]') as HTMLInputElement
const jpeg = (name: string) => new File(['x'], name, { type: 'image/jpeg' })

beforeEach(() => {
  vi.mocked(sendPhotos).mockReset()
  vi.mocked(savePhoto).mockReset()
})

test('the photos in order: each named by its alt text or its place, its option or Every option quiet under it, the drawing marked Dimensions; one opens its dialog', async () => {
  card()
  const tiles = screen.getAllByRole('button', { name: /^(The chair from the front|Photo 2|Its sizes)$/ })
  expect(tiles.map((tile) => tile.textContent)).toEqual(['The chair from the frontEvery option', 'Photo 2Black', 'Its sizesDimensionsEvery option'])
  expect(tiles.map((tile) => tile.getAttribute('aria-describedby') && document.getElementById(tile.getAttribute('aria-describedby')!)?.textContent)).toEqual(['Every option', 'Black', 'Every option'])
  expect(within(tiles[2]).getByText('Dimensions')).toBeInTheDocument()
  await userEvent.click(tiles[1])
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByLabelText('Belongs to')).toHaveValue('v1')
  expect(within(dialog).getByRole('button', { name: 'Move earlier' })).toBeEnabled()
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
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'The stool', variantId: 'v1', isDimensions: false })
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

test("a photo in the store is asked of the optimizer at the size it is drawn: a tile's 16rem, the dialog's 8rem box", async () => {
  // Invented: the store's real host is never written in this repo
  const host = 'teststore123.public.blob.vercel-storage.com'
  vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', host)
  try {
    card({ photos: [{ ...photos[0], url: `https://${host}/catalog/p1/chair-Ab12.png` }] })
    const tile = screen.getByRole('button', { name: 'The chair from the front' })
    expect(tile.querySelector('img')).toHaveAttribute('sizes', '16rem')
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
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'The stool', variantId: 'v1', isDimensions: false })
})

test('the alt text says the website reads it, and the photo shows the option values it is marked with', async () => {
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Photo 2' }))
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByText(/The website reads this text/)).toBeInTheDocument()
  expect(within(dialog).getByTestId('photo-shows')).toHaveTextContent('Shows: Black.')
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
  expect(savePhoto).toHaveBeenCalledWith({ id: 'ph2', alt: 'Black stool by the Natural wall', variantId: 'v1', isDimensions: false })
})
