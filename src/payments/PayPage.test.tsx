import { render, screen } from '@testing-library/react'
import PayPage from './PayPage'
import { PAY_CLEARING, PAY_CLOSED, PAY_CONFIRMING, PAY_PAID, PAY_REFUNDED, PAY_RETRY, PAY_SHOW_FORM, TAX_AT_CHECKOUT } from './payWords'
import { payViewOf, type PayOrder, type PayView } from './view'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

const PATH = '/pay/e2eInventedPayTokenAAA'
/** What the route's page hands in as the form (PayForm there). */
const FORM = <p>The payment form</p>
const open: PayView = {
  state: 'open',
  number: 1042,
  lines: [
    { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
    { title: 'Warped shelf', quantity: 1, unitCents: 185_050 },
  ],
  shippingCents: 12_500,
  taxCents: 4_180,
  totalCents: 291_730,
  sessionStored: true,
}

const form = () => screen.queryByText('The payment form')

test('an open order: the tiles, Order #N as the one h1, each line, shipping, tax, the total, and the payment form under the card; no button', () => {
  const { container } = render(<PayPage view={open} note={null} form={FORM} pagePath={PATH} />)
  expect(screen.getByRole('img', { name: 'Squarage' })).toBeInTheDocument()
  // The studio's name, written out beside the mark
  expect(screen.getByText('Squarage')).toBeVisible()
  expect(screen.queryByText('Admin')).toBeNull()
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Order #1042'])
  const lines = screen.getAllByRole('listitem').map((item) => item.textContent)
  expect(lines).toEqual(['Tiled side table2 × $450.00$900.00', 'Warped shelf$1,850.50'])
  expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual(['Shipping', 'Sales tax', 'Total'])
  expect(screen.getAllByRole('definition').map((d) => d.textContent)).toEqual(['$125.00', '$41.80', '$2,917.30'])
  // Under the order's card, on the page's own background: not inside the card
  expect(form()).toBeInTheDocument()
  expect(form()!.closest('section')).toBeNull()
  expect(container.querySelector('section')!.compareDocumentPosition(form()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryAllByRole('button')).toEqual([])
  expect(container.querySelector('form')).toBeNull()
})

test('with Stripe Tax on: no tax line, the total is before tax, and it says tax is worked out at checkout', () => {
  render(<PayPage view={{ ...open, taxCents: null, totalCents: 287_550 }} note={null} form={FORM} pagePath={PATH} />)
  expect(screen.getAllByRole('term').map((t) => t.textContent)).toEqual(['Shipping', 'Total before tax'])
  expect(screen.getByText(TAX_AT_CHECKOUT)).toBeInTheDocument()
})

test('back from Stripe and not yet paid: thanks and confirming, no form, and a quiet way to show it again on the plain address', () => {
  render(<PayPage view={open} note="back" form={FORM} pagePath={PATH} />)
  expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
  expect(form()).toBeNull()
  expect(screen.getByRole('link', { name: PAY_SHOW_FORM })).toHaveAttribute('href', PATH)
})

test('back, but no session is stored (it expired unpaid, or a bank payment failed): no confirming, the form is there', () => {
  render(<PayPage view={{ ...open, sessionStored: false }} note="back" form={FORM} pagePath={PATH} />)
  expect(screen.queryByText(PAY_CONFIRMING)).toBeNull()
  expect(form()).toBeInTheDocument()
})

test('an old address saying retry: it says so, and the form is there', () => {
  render(<PayPage view={open} note="retry" form={FORM} pagePath={PATH} />)
  expect(screen.getByRole('alert')).toHaveTextContent(PAY_RETRY)
  expect(form()).toBeInTheDocument()
})

test.each([
  ['paid', PAY_PAID],
  ['clearing', PAY_CLEARING],
  ['refunded', PAY_REFUNDED],
] as const)('%s: the number and the words, no lines and no form, whatever the note', (state, words) => {
  for (const note of [null, 'back', 'retry'] as const) {
    const { unmount } = render(<PayPage view={{ state, number: 1042 }} note={note} form={FORM} pagePath={PATH} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Order #1042' })).toBeInTheDocument()
    expect(screen.getByText(words)).toBeInTheDocument()
    expect(screen.queryByText(PAY_CONFIRMING)).toBeNull()
    expect(screen.queryAllByRole('listitem')).toEqual([])
    expect(form()).toBeNull()
    unmount()
  }
})

test('closed: the calm words, no number, nothing else', () => {
  for (const note of [null, 'back', 'retry'] as const) {
    const { container, unmount } = render(<PayPage view={{ state: 'closed' }} note={note} form={FORM} pagePath={PATH} />)
    expect(screen.getByText(PAY_CLOSED)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/#|\$/)
    expect(screen.queryAllByRole('button')).toEqual([])
    unmount()
  }
})

test('the page shows no customer detail: the order\'s name, email and address never reach it', () => {
  const order = {
    id: 'order-1',
    number: 1042,
    customerName: 'Invented Customer Name',
    customerEmail: 'invented.customer@example.com',
    address: '12 Invented Street\nPortland, OR',
    delivery: 'shipping',
    shippingCents: 12_500,
    taxCents: 0,
    paidDay: null,
    paidVia: null,
    cancelled: false,
    paymentPendingAt: null,
    stripePaidCents: null,
    refundedCents: null,
    items: [{ title: 'Tiled side table', quantity: 1, unitCents: 45_000 }],
  } satisfies PayOrder & { customerName: string; address: string }
  for (const shape of [order, { ...order, paidDay: '2026-12-01' as const, paidVia: 'cash' as const }, { ...order, paymentPendingAt: new Date() }, { ...order, cancelled: true }]) {
    const { container, unmount } = render(<PayPage view={payViewOf(shape, { tax: false }, true)} note={null} form={FORM} pagePath={PATH} />)
    const text = container.textContent ?? ''
    for (const detail of ['Invented Customer Name', 'invented.customer@example.com', '12 Invented Street', 'Portland', 'order-1']) expect(text).not.toContain(detail)
    unmount()
  }
})

test('two orders never show each other\'s: each view is its own order\'s lines and number', () => {
  const a = { ...open, number: 1, lines: [{ title: 'Only on A', quantity: 1, unitCents: 100 }], totalCents: 12_600 + 4_180 }
  const b = { ...open, number: 2, lines: [{ title: 'Only on B', quantity: 1, unitCents: 200 }] }
  const { container, rerender } = render(<PayPage view={a} note={null} form={FORM} pagePath={PATH} />)
  expect(container.textContent).toContain('Only on A')
  rerender(<PayPage view={b} note={null} form={FORM} pagePath={PATH} />)
  expect(container.textContent).toContain('Only on B')
  expect(container.textContent).not.toContain('Only on A')
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Order #2')
})
