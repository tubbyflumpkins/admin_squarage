import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { savePayByBank, saveStripeTax } from '@/settings/actions'
import StripeCard from './StripeCard'

vi.mock('@/settings/actions', () => ({ saveStripeTax: vi.fn(), savePayByBank: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TAX = 'Stripe works out sales tax'
const BANK = 'Customers may pay by bank'

function card(props: Partial<ComponentProps<typeof StripeCard>> = {}) {
  return (
    <ToastProvider>
      <StripeCard mode="test" tax={false} bank={true} unmatched={0} {...props} />
    </ToastProvider>
  )
}

test('the Payments card says how Stripe is connected, in one line', () => {
  const { rerender } = render(card({ mode: 'off' }))
  expect(screen.getByRole('heading', { level: 3, name: 'Payments' })).toBeInTheDocument()
  expect(screen.getByText('Not connected')).toBeInTheDocument()
  rerender(card({ mode: 'test' }))
  expect(screen.getByText('Test mode')).toBeInTheDocument()
  rerender(card({ mode: 'live' }))
  expect(screen.getByText('Live')).toBeInTheDocument()
  expect(screen.queryByText('The Stripe key does not look right.')).toBeNull()
})

test('a key that does not look like one: not connected, and the card says why', () => {
  render(card({ mode: 'invalid' }))
  expect(screen.getByText('Not connected')).toBeInTheDocument()
  expect(screen.getByText('The Stripe key does not look right.')).toBeInTheDocument()
})

test('the two switches show what is stored', () => {
  render(card({ tax: false, bank: true }))
  expect(screen.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByRole('switch', { name: BANK })).toHaveAttribute('aria-checked', 'true')
})

test('flipping a switch saves it at once and says so', async () => {
  vi.mocked(saveStripeTax).mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(savePayByBank).mockResolvedValue({ ok: true, data: undefined })
  render(card())
  await userEvent.click(screen.getByRole('switch', { name: TAX }))
  expect(vi.mocked(saveStripeTax).mock.calls).toEqual([[{ on: true }]])
  expect(await screen.findByText('Stripe works out the tax.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(screen.getByRole('switch', { name: BANK }))
  expect(vi.mocked(savePayByBank).mock.calls).toEqual([[{ on: false }]])
  expect(await screen.findByText('Customers pay by card only.')).toBeInTheDocument()
})

test('a refused save says why and the switch goes back', async () => {
  vi.mocked(savePayByBank).mockResolvedValue({ ok: false, message: 'You cannot do that.' })
  render(card({ bank: true }))
  await userEvent.click(screen.getByRole('switch', { name: BANK }))
  expect(await screen.findByText('You cannot do that.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: BANK })).toHaveAttribute('aria-checked', 'true')
})

test('payments that matched no order are counted; with none the line is not drawn', () => {
  const { rerender } = render(card({ unmatched: 0 }))
  expect(screen.queryByText(/matched no order/)).toBeNull()
  rerender(card({ unmatched: 1 }))
  expect(screen.getByText('1 Stripe payment matched no order. Find it in Stripe.')).toBeInTheDocument()
  rerender(card({ unmatched: 3 }))
  expect(screen.getByText('3 Stripe payments matched no order. Find them in Stripe.')).toBeInTheDocument()
})
