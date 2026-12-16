import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { saveStripeTax } from '@/settings/actions'
import StripeCard from './StripeCard'

vi.mock('@/settings/actions', () => ({ saveStripeTax: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TAX = 'Stripe works out sales tax'
/** The signing secret set, the last message at 2:05pm in the studio today, none from the wrong mode. */
const HEARD = { secretSet: true, lastAt: new Date('2026-12-15T22:05:00Z'), wrongMode: 0 }

function card(props: Partial<ComponentProps<typeof StripeCard>> = {}) {
  return (
    <ToastProvider>
      <StripeCard mode="test" tax={false} pickupLocationSet={true} unmatched={0} webhook={HEARD} today="2026-12-15" {...props} />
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

test('the tax switch shows what is stored; payment methods are said to be Stripe\'s, with no switch', () => {
  render(card({ tax: false }))
  expect(screen.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getAllByRole('switch')).toHaveLength(1)
  expect(screen.getByText('Payment methods are switched on and off in Stripe.')).toBeInTheDocument()
  expect(screen.queryByText(/by bank/)).toBeNull()
})

test('flipping the switch saves it at once and says so', async () => {
  vi.mocked(saveStripeTax).mockResolvedValue({ ok: true, data: undefined })
  render(card())
  await userEvent.click(screen.getByRole('switch', { name: TAX }))
  expect(vi.mocked(saveStripeTax).mock.calls).toEqual([[{ on: true }]])
  expect(await screen.findByText('Stripe works out the tax.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'true')
})

test('a refused save says why and the switch goes back', async () => {
  vi.mocked(saveStripeTax).mockResolvedValue({ ok: false, message: 'You cannot do that.' })
  render(card({ tax: true }))
  await userEvent.click(screen.getByRole('switch', { name: TAX }))
  expect(await screen.findByText('You cannot do that.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'true')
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

test('no pickup location set: one line when the tax switch is on or Stripe Tax is ready; nothing when it is set', () => {
  const LINE = "No pickup location is set. A pickup is taxed by the customer's own address."
  const { rerender } = render(card({ tax: true, pickupLocationSet: false }))
  expect(screen.getByText(LINE)).toBeInTheDocument()
  rerender(card({ tax: false, taxReadiness: 'ready', pickupLocationSet: false }))
  expect(screen.getByText(LINE)).toBeInTheDocument()
  rerender(card({ tax: false, taxReadiness: 'not_set_up', pickupLocationSet: false }))
  expect(screen.queryByText(LINE)).toBeNull()
  rerender(card({ tax: false, taxReadiness: null, pickupLocationSet: false }))
  expect(screen.queryByText(LINE)).toBeNull()
  rerender(card({ tax: true, taxReadiness: 'ready', pickupLocationSet: true }))
  expect(screen.queryByText(LINE)).toBeNull()
})

test('the publishable key: said in red when missing or of the other mode, only with a key set; nothing when right', () => {
  const MISSING = 'The publishable key is missing.'
  const MISMATCH = 'The publishable key does not match the secret key.'
  const { rerender } = render(card({ publishableKey: 'missing' }))
  expect(screen.getByText(MISSING)).toBeInTheDocument()
  rerender(card({ mode: 'live', publishableKey: 'mismatch' }))
  expect(screen.getByText(MISMATCH)).toBeInTheDocument()
  expect(screen.queryByText(MISSING)).toBeNull()
  rerender(card({ publishableKey: null }))
  expect(screen.queryByText(MISSING)).toBeNull()
  expect(screen.queryByText(MISMATCH)).toBeNull()
  // No key: nothing to match, the card says Not connected and nothing of the publishable key
  rerender(card({ mode: 'off', publishableKey: 'missing' }))
  expect(screen.queryByText(MISSING)).toBeNull()
})

test('an invalid PAY_LINK_BASE: said in red, with what links use instead; nothing when it is fine', () => {
  const WORDS = "The pay link address is not valid. Links use this site's address."
  const { rerender } = render(card({ payLinkBaseInvalid: true }))
  expect(screen.getByText(WORDS)).toBeInTheDocument()
  rerender(card({ payLinkBaseInvalid: false }))
  expect(screen.queryByText(WORDS)).toBeNull()
  rerender(card({}))
  expect(screen.queryByText(WORDS)).toBeNull()
})
