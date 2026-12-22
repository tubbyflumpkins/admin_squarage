import { act, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { CONFIRM_REFRESH_LIMIT_MS, CONFIRM_REFRESH_MS } from './ConfirmingRefresh'
import PayPage from './PayPage'
import { PAY_CLEARING, PAY_CLOSED, PAY_CONFIRMING, PAY_PAID, PAY_REFUNDED, PAY_RETRY, PAY_SHOW_FORM, TAX_AT_CHECKOUT } from './payWords'
import { payViewOf, type PayOrder, type PayView } from './view'
import { hydrationProblems } from '@/lib/hydrates'

// The confirming page asks the server again through its action (ConfirmingRefresh, confirming.ts): stood in, so a
// test counts the asks and says what each one answers. The token is the route's, as Next's useParams gives it
const TOKEN = 'e2eInventedPayTokenAAA'
const stillConfirming = vi.hoisted(() => vi.fn<(token: string) => Promise<boolean>>())
vi.mock('./confirming', () => ({ stillConfirming }))
vi.mock('next/navigation', () => ({ useParams: () => ({ token: 'e2eInventedPayTokenAAA' }) }))

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  stillConfirming.mockResolvedValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
  stillConfirming.mockReset()
})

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

test('an open order: the small logo, Order #N as the one h1, each line, shipping, tax, the total, and the payment form under the card; no button', () => {
  const { container } = render(<PayPage view={open} note={null} form={FORM} pagePath={PATH} />)
  // The studio's small logo: its name once, as one picture; no tiles, and the name not written again beside it
  expect(screen.getAllByRole('img').map((picture) => picture.getAttribute('aria-label'))).toEqual(['Squarage Studio'])
  expect(screen.queryByText('Squarage')).toBeNull()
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
  // the number as it is written everywhere: at least four digits
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Order #0002')
})

describe('the page asks again while it says it is confirming', () => {
  /** Whether the tab is shown, as the page reads it (document.visibilityState). */
  let shown = true
  beforeEach(() => {
    vi.useFakeTimers()
    shown = true
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (shown ? 'visible' : 'hidden') })
  })
  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
  })
  /** The clock moved on, every timer in it run and every answer taken. */
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  /** The tab hidden or shown again, as the browser tells the page. */
  const show = (now: boolean) =>
    act(async () => {
      shown = now
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
  const confirming = <PayPage view={open} note="back" form={FORM} pagePath={PATH} />
  const asks = () => stillConfirming.mock.calls.length

  test('every 3 seconds, with the link\'s token, and it stops once the page says paid', async () => {
    expect([CONFIRM_REFRESH_MS, CONFIRM_REFRESH_LIMIT_MS]).toEqual([3_000, 120_000])
    const { rerender } = render(confirming)
    expect(asks()).toBe(0)
    await pass(2_999)
    expect(asks()).toBe(0)
    await pass(1)
    expect(stillConfirming.mock.calls).toEqual([[TOKEN]])
    await pass(6_000)
    expect(asks()).toBe(3)
    expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()

    // The payment's event landed: the answer carries the paid page, and nothing is asked after it
    rerender(<PayPage view={{ state: 'paid', number: 1042 }} note="back" form={FORM} pagePath={PATH} />)
    expect(screen.getByText(PAY_PAID)).toBeInTheDocument()
    await pass(CONFIRM_REFRESH_LIMIT_MS)
    expect(asks()).toBe(3)
  })

  test('an ask that fails (no connection, a 429, a 5xx) leaves the words in place, throws nothing, and the next one still runs', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      stillConfirming.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new Error('Too many tries. Wait a minute and try again.'))
      render(confirming)
      await pass(3_000)
      expect(asks()).toBe(1)
      expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: PAY_SHOW_FORM })).toBeInTheDocument()
      await pass(3_000)
      expect(asks()).toBe(2)
      expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
      // The third gets through, and the fourth follows it as ever
      await pass(6_000)
      expect(asks()).toBe(4)
      expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
      expect(form()).toBeNull()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  test('one at a time: while an answer is still on its way, nothing more is asked; once it comes, the next tick asks', async () => {
    let answer: (still: boolean) => void = () => {}
    stillConfirming.mockImplementationOnce(() => new Promise<boolean>((resolve) => (answer = resolve)))
    render(confirming)
    await pass(12_000)
    expect(asks()).toBe(1)
    answer(true)
    await pass(3_000)
    expect(asks()).toBe(2)
  })

  test('a hidden tab asks nothing; shown again it asks once at once, then every 3 seconds as before', async () => {
    render(confirming)
    await pass(3_000)
    expect(asks()).toBe(1)
    await show(false)
    await pass(30_000)
    expect(asks()).toBe(1)
    await show(true)
    expect(asks()).toBe(2)
    await pass(2_999)
    expect(asks()).toBe(2)
    await pass(1)
    expect(asks()).toBe(3)
  })

  test('it stops two minutes after it began and leaves the words as they are', async () => {
    const { rerender } = render(confirming)
    await pass(CONFIRM_REFRESH_LIMIT_MS - 1)
    // One every 3 seconds, the last at 1:57; at the two minutes themselves nothing is asked
    expect(asks()).toBe(39)
    rerender(confirming)
    await pass(10 * 60 * 1000)
    expect(asks()).toBe(39)
    // Shown again after the two minutes: nothing either
    await show(false)
    await show(true)
    expect(asks()).toBe(39)
    expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: PAY_SHOW_FORM })).toBeInTheDocument()
  })

  test('the two minutes are the clock\'s, not a count of ticks: a tab that slept through them asks nothing when it wakes', async () => {
    render(confirming)
    await pass(6_000)
    expect(asks()).toBe(2)
    // The browser held the timers (a phone's background tab, a sleeping laptop): the clock moved, no tick ran
    await show(false)
    vi.setSystemTime(Date.now() + CONFIRM_REFRESH_LIMIT_MS)
    await show(true)
    expect(asks()).toBe(2)
    await pass(CONFIRM_REFRESH_LIMIT_MS)
    expect(asks()).toBe(2)
    expect(screen.getByText(PAY_CONFIRMING)).toBeInTheDocument()
  })

  test('a tab hidden for part of the two minutes still stops at the two minutes', async () => {
    render(confirming)
    await show(false)
    await pass(CONFIRM_REFRESH_LIMIT_MS - 9_000)
    expect(asks()).toBe(0)
    await show(true)
    expect(asks()).toBe(1)
    await pass(CONFIRM_REFRESH_LIMIT_MS)
    // The one as it was shown, then the ticks at 1:54 and 1:57
    expect(asks()).toBe(3)
  })

  test('it stops when the page goes: no tick asks, and the tab being shown again asks nothing', async () => {
    const { unmount } = render(confirming)
    await pass(3_000)
    expect(asks()).toBe(1)
    unmount()
    await pass(30_000)
    await show(false)
    await show(true)
    expect(asks()).toBe(1)
  })

  test('it stops when the session is gone and the form is back (it expired unpaid, or the bank payment failed)', async () => {
    const { rerender } = render(confirming)
    await pass(3_000)
    rerender(<PayPage view={{ ...open, sessionStored: false }} note="back" form={FORM} pagePath={PATH} />)
    expect(form()).toBeInTheDocument()
    await pass(CONFIRM_REFRESH_LIMIT_MS)
    expect(asks()).toBe(1)
  })

  test('mounted twice at once (React does in development): still one ask every 3 seconds, and the same two minutes', async () => {
    render(<StrictMode>{confirming}</StrictMode>)
    await pass(3_000)
    expect(asks()).toBe(1)
    await show(false)
    await show(true)
    expect(asks()).toBe(2)
    await pass(CONFIRM_REFRESH_LIMIT_MS)
    expect(asks()).toBe(40)
  })

  test('no other state asks again: the open page, an old retry address, back with no session, paid, clearing, refunded, closed', async () => {
    const others: [PayView, 'back' | 'retry' | null][] = [
      [open, null],
      [open, 'retry'],
      [{ ...open, sessionStored: false }, 'back'],
      [{ ...open, sessionStored: false }, null],
      [{ state: 'paid', number: 1042 }, 'back'],
      [{ state: 'clearing', number: 1042 }, 'back'],
      [{ state: 'refunded', number: 1042 }, 'back'],
      [{ state: 'closed' }, 'back'],
    ]
    for (const [view, note] of others) {
      const { unmount } = render(<PayPage view={view} note={note} form={FORM} pagePath={PATH} />)
      await pass(CONFIRM_REFRESH_LIMIT_MS)
      await show(false)
      await show(true)
      unmount()
    }
    expect(asks()).toBe(0)
  })
})

test('drawn by the server on one day and zone and by the browser on another: the customer\'s page is the same, no hydration error', async () => {
  const { words, problems } = await hydrationProblems(() => <PayPage view={open} note={null} form={FORM} pagePath={PATH} />)
  expect(problems).toEqual([])
  expect(words).toContain('The payment form')
})
