import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { savePayByBank, saveStripeTax } from '@/settings/actions'
import StripeCard from './StripeCard'

vi.mock('@/settings/actions', () => ({ saveStripeTax: vi.fn(), savePayByBank: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TAX = 'Stripe works out sales tax'
/** The signing secret set, the last message at 2:05pm in the studio today, none from the wrong mode. */
const HEARD = { secretSet: true, lastAt: new Date('2026-12-15T22:05:00Z'), wrongMode: 0 }
const BANK = 'Customers may pay by bank'

function card(props: Partial<ComponentProps<typeof StripeCard>> = {}) {
  return (
    <ToastProvider>
      <StripeCard mode="test" tax={false} bank={true} unmatched={0} webhook={HEARD} today="2026-12-15" {...props} />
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

test('with a key set: when the last message came from Stripe, or that none has; the wrong mode counted; never the secret', () => {
  const { rerender } = render(card())
  expect(screen.getByText('Last message from Stripe: Today, 2:05pm')).toBeInTheDocument()
  expect(screen.queryByText(/signing secret is missing/)).toBeNull()
  expect(screen.queryByText(/wrong mode/)).toBeNull()
  rerender(card({ webhook: { ...HEARD, lastAt: null } }))
  expect(screen.getByText('No message from Stripe yet.')).toBeInTheDocument()
  rerender(card({ webhook: { ...HEARD, wrongMode: 1 } }))
  expect(screen.getByText('1 message came from the wrong mode.')).toBeInTheDocument()
  rerender(card({ webhook: { ...HEARD, wrongMode: 3 } }))
  expect(screen.getByText('3 messages came from the wrong mode.')).toBeInTheDocument()
})

test('a key set and no signing secret: said in red; with no key, nothing of messages is said', () => {
  const { rerender } = render(card({ webhook: { ...HEARD, secretSet: false } }))
  expect(screen.getByText('Stripe cannot tell admin about payments yet. The signing secret is missing.')).toBeInTheDocument()
  rerender(card({ mode: 'off', webhook: { secretSet: false, lastAt: null, wrongMode: 0 } }))
  expect(screen.queryByText(/signing secret/)).toBeNull()
  expect(screen.queryByText(/message from Stripe/)).toBeNull()
})

test('with a key set, a line under the tax switch says whether Stripe Tax is ready; nothing when it is', () => {
  const { rerender } = render(card({ taxReadiness: 'not_set_up' }))
  expect(screen.getByText('Stripe Tax is not set up yet. Add your business address in Stripe.')).toBeInTheDocument()
  rerender(card({ taxReadiness: 'no_registration' }))
  expect(screen.getByText('Stripe has no tax registration. No tax would be charged.')).toBeInTheDocument()
  rerender(card({ taxReadiness: 'unknown' }))
  expect(screen.getByText('Could not check Stripe Tax.')).toBeInTheDocument()
  rerender(card({ taxReadiness: 'ready' }))
  expect(screen.queryByText(/Stripe Tax|tax registration/)).toBeNull()
  // No key: nothing was read, nothing is said
  rerender(card({ mode: 'off', taxReadiness: null }))
  expect(screen.queryByText(/Stripe Tax|tax registration/)).toBeNull()
})
