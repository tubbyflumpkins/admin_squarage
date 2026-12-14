import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import type { ProductPhoto, Variant } from './catalog'
import PhotosCard from './PhotosCard'
import { sendPhotos } from './upload'

// The upload (upload.ts has its own tests) and the actions are stood in: nothing leaves the page
vi.mock('./upload', () => ({ sendPhotos: vi.fn() }))
vi.mock('./actions', () => ({ savePhoto: vi.fn(), movePhoto: vi.fn(), removePhoto: vi.fn() }))

const variants: Variant[] = [
  { id: 'v1', optionValues: ['Black'], priceCents: 45000, weightLb: null, forSale: true },
  { id: 'v2', optionValues: ['Natural'], priceCents: 45000, weightLb: null, forSale: true },
]
const photos: ProductPhoto[] = [
  { id: 'ph1', url: '/images/kit/chair.svg', alt: 'The chair from the front', position: 0, isDimensions: false, variantId: null },
  { id: 'ph2', url: '/images/kit/stool.svg', alt: '', position: 1, isDimensions: false, variantId: 'v1' },
  { id: 'ph3', url: '/images/kit/table.svg', alt: 'Its sizes', position: 2, isDimensions: true, variantId: null },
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
})

test('the photos in order: each its option or Every option, its alt text or none, the drawing marked Dimensions; one opens its dialog', async () => {
  card()
  const tiles = screen.getAllByRole('button', { name: /^(Every option|Black)$/ })
  expect(tiles.map((tile) => tile.textContent)).toEqual(['Every optionThe chair from the front', 'BlackNo alt text', 'Every optionDimensionsIts sizes'])
  expect(within(tiles[2]).getByText('Dimensions')).toBeInTheDocument()
  await userEvent.click(tiles[1])
  const dialog = screen.getByRole('dialog', { name: 'Photo' })
  expect(within(dialog).getByLabelText('Belongs to')).toHaveValue('v1')
  expect(within(dialog).getByRole('button', { name: 'Move earlier' })).toBeEnabled()
  expect(within(dialog).getByRole('switch', { name: 'Dimensions drawing' })).toHaveAttribute('aria-checked', 'false')
})

test('no photos: a quiet empty card with Add photos', () => {
  card({ photos: [] })
  expect(screen.getByText('No photos yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add photos' })).toBeEnabled()
})

test('no store connected: an upload tried says so quietly and sends nothing; the photos still open', async () => {
  const { container } = card({ storeConnected: false })
  await userEvent.upload(input(container), [jpeg('a.jpg')])
  expect(screen.getByText('Photo storage is not connected yet.')).toBeInTheDocument()
  expect(sendPhotos).not.toHaveBeenCalled()
  await userEvent.click(screen.getAllByRole('button', { name: 'Every option' })[0])
  expect(screen.getByRole('dialog', { name: 'Photo' })).toBeInTheDocument()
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
