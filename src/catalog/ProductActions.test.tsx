import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { setOnWebsite } from './actions'
import ProductActions from './ProductActions'

// The actions are stood in, and the router: nothing leaves the page
vi.mock('./actions', () => ({ setOnWebsite: vi.fn(), deleteProduct: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }))
afterEach(() => vi.clearAllMocks())

const ADDRESS = 'https://www.squarage.com/products/the-chuck'
const actions = (onWebsite: boolean) =>
  render(
    <ToastProvider>
      <ProductActions product={{ id: 'p1', onWebsite }} websiteAddress={ADDRESS} />
    </ToastProvider>,
  )

test("on the website: View on the website opens the product's live page in a new tab, beside the switch", () => {
  actions(true)
  const link = screen.getByRole('link', { name: /^View on the website/ })
  expect(link).toHaveAttribute('href', ADDRESS)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(screen.getByRole('switch', { name: 'On the website' })).toHaveAttribute('aria-checked', 'true')
})

test('off the website there is no page to view: no link, and flipping the switch alone does not make one before it is stored', async () => {
  vi.mocked(setOnWebsite).mockResolvedValue({ ok: true, data: undefined })
  actions(false)
  expect(screen.queryByRole('link')).toBeNull()
  await userEvent.click(screen.getByRole('switch', { name: 'On the website' }))
  expect(setOnWebsite).toHaveBeenCalledWith({ id: 'p1', onWebsite: true })
  // the link follows what is stored (the page comes back with it), not the switch as it is flipped
  expect(screen.queryByRole('link')).toBeNull()
})
