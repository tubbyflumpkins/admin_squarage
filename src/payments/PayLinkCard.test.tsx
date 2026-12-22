import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { createPayLink, removePayLink, replacePayLink } from './actions'
import PayLinkCard from './PayLinkCard'

vi.mock('./actions', () => ({ createPayLink: vi.fn(), replacePayLink: vi.fn(), removePayLink: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TODAY = '2026-12-14'
const ADDRESS = 'https://admin.example.test/pay/e2eInventedTokenAAAA'
const order = (over: Partial<ComponentProps<typeof PayLinkCard>['order']> = {}) => ({
  id: 'o1', paidDay: null, cancelled: false, paymentPendingAt: null, stripePaidCents: null, refundedCents: null, delivery: 'shipping' as const, shippingCents: 0, taxCents: 0, items: [{ quantity: 1, unitCents: 45_000 }], ...over,
})

function card(props: Partial<ComponentProps<typeof PayLinkCard>> = {}) {
  return (
    <ToastProvider>
      <PayLinkCard order={order()} tax={false} address={null} connected today={TODAY} {...props} />
    </ToastProvider>
  )
}

test('with no Stripe key the card says payments are not connected, and offers nothing', () => {
  render(card({ connected: false, address: ADDRESS }))
  expect(screen.getByRole('heading', { level: 3, name: 'Payment link' })).toBeInTheDocument()
  expect(screen.getByText('Payments are not connected yet.')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('an order with no link offers Get payment link, which asks for one', async () => {
  vi.mocked(createPayLink).mockResolvedValue({ ok: true, data: { address: ADDRESS } })
  render(card())
  await userEvent.click(screen.getByRole('button', { name: 'Get payment link' }))
  expect(createPayLink).toHaveBeenCalledWith({ id: 'o1' })
})

test('a refusal shows on the card', async () => {
  vi.mocked(createPayLink).mockResolvedValue({ ok: false, message: 'Stripe could not be reached. Try again.' })
  render(card())
  await userEvent.click(screen.getByRole('button', { name: 'Get payment link' }))
  expect(await screen.findByText('Stripe could not be reached. Try again.')).toBeInTheDocument()
})

test('the link is shown whole, as the server built it on the site\'s own address, to copy; Copy puts it on the clipboard', async () => {
  const user = userEvent.setup()
  render(card({ address: ADDRESS }))
  const field = screen.getByRole('textbox', { name: 'Payment link' })
  expect(field).toHaveValue(ADDRESS)
  expect(field).toHaveAttribute('readonly')
  await user.click(screen.getByRole('button', { name: 'Copy' }))
  expect(await navigator.clipboard.readText()).toBe(ADDRESS)
  expect(await screen.findByText('Link copied.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Get payment link' })).toBeNull()
})

test('New link and Turn off link each ask first, then act', async () => {
  vi.mocked(replacePayLink).mockResolvedValue({ ok: true, data: { address: 'https://admin.example.test/pay/e2eInventedTokenBBBB' } })
  vi.mocked(removePayLink).mockResolvedValue({ ok: true, data: undefined })
  render(card({ address: ADDRESS }))
  await userEvent.click(screen.getByRole('button', { name: 'New link' }))
  expect(replacePayLink).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Replace it?' }))
  expect(replacePayLink).toHaveBeenCalledWith({ id: 'o1' })
  expect(await screen.findByText('New link made. The old one no longer works.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Turn off link' }))
  expect(removePayLink).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Turn it off?' }))
  expect(removePayLink).toHaveBeenCalledWith({ id: 'o1' })
})

test('an order that may not have a link says why, and offers nothing', () => {
  const cases: [ReturnType<typeof order>, string][] = [
    [order({ paidDay: '2026-12-10' }), 'This order is paid.'],
    [order({ cancelled: true }), 'This order is cancelled.'],
    [order({ items: [] }), 'Add an item first.'],
    [order({ items: [{ quantity: 1, unitCents: 49 }] }), 'The total is under 50 cents.'],
    [order({ items: Array.from({ length: 101 }, () => ({ quantity: 1, unitCents: 100 })) }), 'This order has too many items for a payment link.'],
    [order({ stripePaidCents: 125_000, refundedCents: 25_000 }), 'Stripe holds a payment for this order. Refund it first.'],
  ]
  for (const [stored, why] of cases) {
    const { unmount } = render(card({ order: stored, address: ADDRESS }))
    expect(screen.getByText(why)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    unmount()
  }
})

test('the typed tax counts as a Stripe line only with Stripe Tax off', () => {
  const full = order({ items: Array.from({ length: 100 }, () => ({ quantity: 1, unitCents: 100 })), taxCents: 500 })
  const { rerender } = render(card({ order: full }))
  expect(screen.getByText('This order has too many items for a payment link.')).toBeInTheDocument()
  rerender(card({ order: full, tax: true }))
  expect(screen.getByRole('button', { name: 'Get payment link' })).toBeInTheDocument()
})

test('a bank payment clearing says since when, and offers no link', () => {
  render(card({ order: order({ paymentPendingAt: new Date('2026-12-11T18:00:00Z') }), address: ADDRESS }))
  expect(screen.getByText('A bank payment is clearing. Started Dec 11.')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

test('on a test key the card says no real money is taken, above the link; on a live key, and not connected, it does not', () => {
  const { rerender } = render(card({ testMode: true, address: ADDRESS }))
  expect(screen.getByText('Test mode. No real money is taken.')).toBeInTheDocument()
  expect(screen.getByRole('textbox')).toHaveValue(ADDRESS)
  rerender(card({ testMode: false, address: ADDRESS }))
  expect(screen.queryByText('Test mode. No real money is taken.')).toBeNull()
  rerender(card({ testMode: true, connected: false }))
  expect(screen.queryByText('Test mode. No real money is taken.')).toBeNull()
})
