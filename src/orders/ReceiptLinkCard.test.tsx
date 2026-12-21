import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { emailOrder } from './emailActions'
import ReceiptLinkCard from './ReceiptLinkCard'
import { hydrationProblems } from '@/lib/hydrates'

vi.mock('./emailActions', () => ({ emailOrder: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const ADDRESS = 'https://www.squarage.test/order/TOKENTOKEN'
type Props = ComponentProps<typeof ReceiptLinkCard>
const card = (over: Partial<Props> = {}) =>
  render(
    <ToastProvider>
      <ReceiptLinkCard orderId="o1" link={{ address: ADDRESS }} hasEmail mayEmail sent={[]} {...over} />
    </ToastProvider>,
  )

test('the link is shown whole, to select or copy, and cannot be typed over', async () => {
  const user = userEvent.setup()
  card()
  expect(screen.getByRole('heading', { name: 'Receipt link' })).toBeInTheDocument()
  const field = screen.getByLabelText('Receipt link')
  expect(field).toHaveValue(ADDRESS)
  expect(field).toHaveAttribute('readonly')
  await user.click(screen.getByRole('button', { name: 'Copy link' }))
  expect(await screen.findByText('Link copied.')).toBeInTheDocument()
  expect(await navigator.clipboard.readText()).toBe(ADDRESS)
})

test('Email the receipt asks before it sends; the second press sends it, and it can be asked again', async () => {
  vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Email the receipt' }))
  expect(emailOrder).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
  expect(emailOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', kind: 'receipt' })
  expect(await screen.findByText('Receipt sent.')).toBeInTheDocument()
  await userEvent.click(await screen.findByRole('button', { name: 'Email the receipt' }))
  await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
  expect(emailOrder).toHaveBeenCalledTimes(2)
})

test('what the sender answers is said: held as it is, a refusal beside the button', async () => {
  vi.mocked(emailOrder).mockResolvedValueOnce({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
  card()
  await userEvent.click(screen.getByRole('button', { name: 'Email the receipt' }))
  await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
  expect(await screen.findByText('Held: this machine does not mail that address. It sends in production.')).toBeInTheDocument()
  vi.mocked(emailOrder).mockResolvedValueOnce({ ok: false, message: 'Email is not set up on this machine.' })
  await userEvent.click(await screen.findByRole('button', { name: 'Email the receipt' }))
  await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
  expect(await screen.findByText('Email is not set up on this machine.')).toBeInTheDocument()
})

test('an order with no email address says so and cannot be mailed; the link is still there to copy', () => {
  card({ hasEmail: false })
  expect(screen.getByRole('button', { name: 'Email the receipt' })).toBeDisabled()
  expect(screen.getByText('This order has no email address.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Copy link' })).toBeEnabled()
})

test('a cancelled order, or one refunded in full, is not offered the email; its link still shows', () => {
  card({ mayEmail: false })
  expect(screen.queryByRole('button', { name: 'Email the receipt' })).toBeNull()
  expect(screen.getByLabelText('Receipt link')).toHaveValue(ADDRESS)
})

test.each([
  ['no_link', 'This order has no receipt link yet.'],
  ['no_site', 'The website address is not set on this machine, so the link cannot be shown.'],
] as const)('with no link to show (%s) it says why, and offers neither the copy nor the email', (why, words) => {
  card({ link: { address: null, why } })
  expect(screen.getByText(words)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Email the receipt' })).toBeNull()
})

test('what the order has mailed about itself is listed, each line leading to the Emails tab', () => {
  card({ sent: ['Confirmation sent 12/5', 'Receipt last emailed 12/17'] })
  expect(screen.getByRole('link', { name: 'Confirmation sent 12/5' })).toHaveAttribute('href', '/emails')
  expect(screen.getByRole('link', { name: 'Receipt last emailed 12/17' })).toHaveAttribute('href', '/emails')
})

test('drawn by the server on one day and zone and by the browser on another: the same page, no hydration error', async () => {
  const drawn = () => (
    <ToastProvider>
      <ReceiptLinkCard orderId="o1" link={{ address: ADDRESS }} hasEmail mayEmail sent={['Receipt sent Dec 9.']} />
    </ToastProvider>
  )
  const { words, problems } = await hydrationProblems(drawn)
  expect(problems).toEqual([])
  expect(words).toContain('Receipt sent Dec 9.')
})
