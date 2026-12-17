import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addLinkToOrders } from './actions'
import CustomLinksCard from './CustomLinksCard'
import type { CustomLink } from './links'

vi.mock('./actions', () => ({ addLinkToOrders: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TODAY = '2026-12-14'
// Invented names only
const link = (n: number, over: Partial<CustomLink> = {}): CustomLink => ({
  token: `e2eLinksToken${String(n).padStart(9, 'A')}`,
  customerName: `E2E links: Customer ${n}`,
  state: 'open',
  createdDay: '2026-12-01',
  options: [{ number: 1, variant: 'console', finish: 'Walnut', priceCents: 55_000, state: 'open' }],
  order: null,
  ...over,
})

function card(links: CustomLink[] | null, labsAddress: string | null = null) {
  return (
    <ToastProvider>
      <CustomLinksCard links={links} labsAddress={labsAddress} today={TODAY} />
    </ToastProvider>
  )
}

const rowOf = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement

test('one row per link: the customer, what it is, its price, its state and day', () => {
  render(card([link(1)]))
  expect(screen.getByRole('heading', { level: 3, name: 'Customer links' })).toBeInTheDocument()
  const row = within(rowOf('E2E links: Customer 1'))
  expect(row.getByText('Custom console, Walnut')).toBeInTheDocument()
  expect(row.getByText('$550')).toBeInTheDocument()
  expect(row.getByText('Open')).toBeInTheDocument()
  expect(row.getByText('Dec 1')).toBeInTheDocument()
  expect(row.queryByRole('button')).toBeNull()
})

test('several options read as how many, priced low to high', () => {
  render(
    card([
      link(1, {
        options: [
          { number: 1, variant: 'console', finish: 'Walnut', priceCents: 55_000, state: 'open' },
          { number: 2, variant: 'console', finish: 'Oak', priceCents: 69_216, state: 'open' },
          { number: 3, variant: 'console', finish: 'Birch', priceCents: 10, state: 'revoked' },
        ],
      }),
    ]),
  )
  const row = within(rowOf('E2E links: Customer 1'))
  expect(row.getByText('2 options')).toBeInTheDocument()
  expect(row.getByText('$550 to $692.16')).toBeInTheDocument()
})

test('a paid link with no order offers Add to orders, a secondary button, which asks for it by token', async () => {
  vi.mocked(addLinkToOrders).mockResolvedValue({ ok: true, data: { id: 'o1', number: 42, already: false } })
  const paid = link(1, { state: 'paid', options: [{ number: 1, variant: 'materials', finish: 'Birch', priceCents: 50_500, state: 'paid' }] })
  render(card([paid]))
  const row = within(rowOf('E2E links: Customer 1'))
  expect(row.getByText('Invoice')).toBeInTheDocument()
  expect(row.getByText('Paid')).toBeInTheDocument()
  await userEvent.click(row.getByRole('button', { name: 'Add to orders' }))
  expect(addLinkToOrders).toHaveBeenCalledWith({ token: paid.token })
  expect(await screen.findByText('Added as order #0042.')).toBeInTheDocument()
})

test('a link some other press already made an order of says so, not Added', async () => {
  vi.mocked(addLinkToOrders).mockResolvedValue({ ok: true, data: { id: 'o1', number: 41, already: true } })
  render(card([link(1, { state: 'paid' })]))
  await userEvent.click(screen.getByRole('button', { name: 'Add to orders' }))
  expect(await screen.findByText('Already order #0041.')).toBeInTheDocument()
  expect(screen.queryByText(/Added as/)).toBeNull()
})

test('a refusal shows as a toast', async () => {
  vi.mocked(addLinkToOrders).mockResolvedValue({ ok: false, message: 'Labs has no paid day for this link.' })
  render(card([link(1, { state: 'paid' })]))
  await userEvent.click(screen.getByRole('button', { name: 'Add to orders' }))
  expect(await screen.findByText('Labs has no paid day for this link.')).toBeInTheDocument()
})

test('while a link offers Add to orders, the card asks to check it is not already an order', () => {
  const { unmount } = render(card([link(1, { state: 'paid' })]))
  expect(screen.getByText('Check it is not already an order.')).toBeInTheDocument()
  unmount()
  render(card([link(1), link(2, { state: 'paid', order: { id: 'o7', number: 41 } })]))
  expect(screen.queryByText('Check it is not already an order.')).toBeNull()
})

test('a link with an order links to it, and offers nothing to add', () => {
  render(card([link(1, { state: 'paid', order: { id: 'o7', number: 41 } })]))
  const row = within(rowOf('E2E links: Customer 1'))
  expect(row.getByRole('link', { name: 'Order #0041' })).toHaveAttribute('href', '/orders/o7')
  expect(row.queryByRole('button')).toBeNull()
})

test('an open or revoked link offers nothing', () => {
  render(card([link(1), link(2, { state: 'revoked' })]))
  expect(screen.getByText('Revoked')).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})

test('the newest five, then Show all and Show fewer', async () => {
  render(card(Array.from({ length: 7 }, (_, at) => link(at + 1))))
  expect(screen.getByText('E2E links: Customer 5')).toBeInTheDocument()
  expect(screen.queryByText('E2E links: Customer 6')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show all 7' }))
  expect(screen.getByText('E2E links: Customer 7')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
  expect(screen.queryByText('E2E links: Customer 7')).toBeNull()
})

test('five or fewer: no Show all', () => {
  render(card(Array.from({ length: 5 }, (_, at) => link(at + 1))))
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull()
})

test('Open labs only when labs\' address is known, to its orders page in a new tab', () => {
  const { unmount } = render(card([link(1)]))
  expect(screen.queryByRole('link', { name: /Open labs/ })).toBeNull()
  unmount()
  render(card([link(1)], 'https://labs.example.test/orders'))
  const open = screen.getByRole('link', { name: /Open labs/ })
  expect(open).toHaveAttribute('href', 'https://labs.example.test/orders')
  expect(open).toHaveAttribute('target', '_blank')
})

test('no links: says so', () => {
  render(card([]))
  expect(screen.getByText('No customer links yet.')).toBeInTheDocument()
})

test('links that could not be read: the card says so quietly, and offers nothing', () => {
  render(card(null, 'https://labs.example.test/orders'))
  expect(screen.getByRole('heading', { level: 3, name: 'Customer links' })).toBeInTheDocument()
  expect(screen.getByText("Labs' links could not be read.")).toBeInTheDocument()
  expect(screen.queryByText('No customer links yet.')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})
