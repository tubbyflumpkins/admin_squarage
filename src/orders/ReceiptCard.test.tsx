import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import type { PickableProduct } from '@/catalog/catalog'
import { ToastProvider } from '@/kit/Toast'
import { createPayLink, refundOrder, stopWaitingForPayment } from '@/payments/actions'
import { markOrderPaid, saveOrderReceipt } from './actions'
import type { OrderItem } from './order'
import ReceiptCard from './ReceiptCard'
import { hydrationProblems } from '@/lib/hydrates'

vi.mock('./actions', () => ({ saveOrderReceipt: vi.fn(), markOrderPaid: vi.fn() }))
vi.mock('@/payments/actions', () => ({ stopWaitingForPayment: vi.fn(), createPayLink: vi.fn(), replacePayLink: vi.fn(), removePayLink: vi.fn(), refundOrder: vi.fn() }))
const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
afterEach(() => vi.clearAllMocks())

const TODAY = '2026-12-10'
type Props = ComponentProps<typeof ReceiptCard>
const item = (over: Partial<OrderItem> = {}): OrderItem => ({
  id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false, state: 'to_build', taskId: null, productId: null, ...over,
})
// Two lines that come to $960.50, shipping $80: a total of $1,040.50
const order = (over: Partial<Props['order']> = {}): Props['order'] => ({
  id: 'o1', number: 102, items: [item(), item({ id: 'i2', title: 'Lamp', collection: '', quantity: 1, unitCents: 6_050, fromStock: true, productId: 'p9' })], delivery: 'shipping', shippingCents: 8_000, taxCents: 0,
  paidDay: null, paidVia: null, cancelled: false, paymentPendingAt: null, stripePaidCents: null, stripePaidAt: null, refundedCents: null, ...over,
})
const paid = (over: Partial<Props['order']> = {}) => order({ paidDay: '2026-12-05', paidVia: 'transfer', ...over })
const LINK: Props['payLink'] = { connected: true, testMode: false, tax: false, address: null }
const variant = (id: string, optionValues: string[], priceCents: number, forSale = true) => ({ id, optionValues, priceCents, forSale })
const chuck: PickableProduct = {
  id: 'p1', title: 'The Chuck', collectionTitle: 'Tiled', onWebsite: true, leadPhoto: { url: 'https://x.test/chuck.jpg', alt: '' },
  variants: [variant('v1', ['Yellow'], 45_000), variant('v2', ['Green'], 46_000, false)],
}
const holly: PickableProduct = { id: 'p2', title: 'The Holly', collectionTitle: null, onWebsite: false, leadPhoto: null, variants: [variant('v3', [], 30_000, false)] }

const card = (props: Partial<Props> = {}) => (
  <ToastProvider>
    <ReceiptCard order={order()} today={TODAY} products={[chuck, holly]} collections={['Tiled', 'Shelves']} payLink={LINK} {...props} />
  </ToastProvider>
)
async function openForm(props: Partial<Props> = {}) {
  render(card(props))
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  return screen.getByRole('dialog', { name: 'Receipt' })
}
const line = (dialog: HTMLElement, n: number) => within(dialog).getByRole('group', { name: `Item ${n}` })
/** The card's payment state, at its top: the mark's words (none when it has no mark), then its one line. */
const payment = () => screen.getByRole('group', { name: 'Payment' })
const state = () => Array.from(payment().children, (part) => part.textContent)
const TINTS = { green: 'text-squarage-green', orange: 'text-squarage-orange', gray: 'bg-gray-100' }

// The card

test('the card reads like a receipt: each line with how many at what price and what it comes to, then the sums', () => {
  render(card())
  const lines = within(screen.getByRole('list', { name: 'Items' })).getAllByRole('listitem')
  expect(lines.map((one) => one.textContent)).toEqual(['Chuck2 × $450.00$900.00', 'Lamp1 × $60.50 · From stock$60.50'])
  expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['Subtotal', 'Shipping', 'Tax', 'Total'])
  expect(screen.getAllByRole('definition').map((sum) => sum.textContent)).toEqual(['$960.50', '$80.00', '$0.00', '$1,040.50'])
})

test('an order with no items says so, and where to add them', () => {
  render(card({ order: order({ items: [] }) }))
  expect(screen.getByText('No items yet. Add them with Edit.')).toBeInTheDocument()
})

test('an order not paid says so, with Mark paid: the day, today unless changed, and how it was paid', async () => {
  vi.mocked(markOrderPaid).mockResolvedValue({ ok: true, data: undefined })
  render(card())
  expect(state()).toEqual(['Unpaid', 'Not paid yet.'])
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark paid' })
  expect(within(dialog).getByLabelText('Paid on')).toHaveValue(TODAY)
  expect(within(within(dialog).getByLabelText('How')).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Shopify', 'Cash', 'Transfer', 'Other'])
  await userEvent.selectOptions(within(dialog).getByLabelText('How'), 'Transfer')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
  expect(markOrderPaid).toHaveBeenCalledWith({ id: 'o1', paidDay: TODAY, paidVia: 'transfer' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a refused Mark paid says why in the dialog, which stays', async () => {
  vi.mocked(markOrderPaid).mockResolvedValue({ ok: false, message: 'Add an item first.' })
  render(card({ order: order({ items: [] }) }))
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark paid' })
  await userEvent.selectOptions(within(dialog).getByLabelText('How'), 'Cash')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
  expect(await within(dialog).findByText('Add an item first.')).toBeInTheDocument()
})

test('a paid order says when and how, and has neither Mark paid nor a payment link', () => {
  const { rerender } = render(card({ order: paid() }))
  expect(state()).toEqual(['Paid', 'Paid by transfer on Dec 5.'])
  expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull()
  expect(screen.queryByRole('group', { name: 'Payment link' })).toBeNull()
  rerender(card({ order: paid({ paidVia: 'cash' }) }))
  expect(state()).toEqual(['Paid', 'Paid in cash on Dec 5.'])
})

describe('the payment state, at the top of the card: the list\'s own mark, colour coded, and one plain line', () => {
  const took = { paidVia: 'stripe' as const, stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-05T18:00:00Z') }
  const mark = () => payment().firstElementChild as HTMLElement

  test('it comes before the receipt\'s lines', () => {
    render(card({ order: paid() }))
    expect(payment().compareDocumentPosition(screen.getByRole('list', { name: 'Items' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test.each([
    ['not paid', order(), ['Unpaid', 'Not paid yet.'], TINTS.orange],
    ['a bank payment clearing', order({ paymentPendingAt: new Date('2026-12-09T18:00:00Z') }), ['Payment clearing', 'A bank payment started on Dec 9. It has not cleared yet.'], TINTS.orange],
    ['paid by hand', paid({ paidVia: 'cash' }), ['Paid', 'Paid in cash on Dec 5.'], TINTS.green],
    ['paid by Stripe', paid(took), ['Paid', 'Paid by Stripe on Dec 5.'], TINTS.green],
    ['part refunded', paid({ ...took, refundedCents: 4_050 }), ['Part refunded', 'Paid by Stripe on Dec 5. Refunded $40.50 of $1,040.50.'], TINTS.green],
    ['refunded in full', paid({ ...took, refundedCents: 104_050 }), ['Refunded', 'Paid by Stripe on Dec 5. Refunded $1,040.50 on Dec 8.'], TINTS.gray],
  ])('%s', (_, shown, words, tint) => {
    render(card({ order: shown, refundedDay: '2026-12-08' }))
    expect(state()).toEqual(words)
    expect(mark()).toHaveClass('rounded-full', tint)
  })

  test('refunded in full with no day known: the amount alone', () => {
    render(card({ order: paid({ ...took, refundedCents: 104_050 }) }))
    expect(state()).toEqual(['Refunded', 'Paid by Stripe on Dec 5. Refunded $1,040.50.'])
  })

  test('a refund of a stray payment on an order paid another way is the stray line\'s, not the state\'s', () => {
    render(card({ order: paid({ ...took, paidVia: 'transfer', refundedCents: 4_050 }), refundedDay: '2026-12-08' }))
    expect(state()).toEqual(['Paid', 'Paid by transfer on Dec 5.'])
  })

  test('the refund is said once: no second Refunded line under the receipt', () => {
    render(card({ order: paid({ ...took, refundedCents: 4_050 }) }))
    expect(screen.getAllByText(/Refunded \$/)).toHaveLength(1)
  })
})

describe('Refund, on an order Stripe paid', () => {
  // Stripe took the order's whole $1,040.50
  const took = { paidVia: 'stripe' as const, stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-05T18:00:00Z') }
  const refund = () => screen.queryByRole('button', { name: 'Refund' })
  const SENT = 'Refund of $1,040.50 sent. It shows here once Stripe confirms it.'
  beforeEach(() => {
    // (braces: a hook that hands back a function has it called as its cleanup)
    vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'sent' } })
  })

  test('Refund sits under the receipt\'s sums, in the same card, and asks first, with all that is left filled in', async () => {
    render(card({ order: paid(took) }))
    const sums = screen.getByText('Total')
    expect(sums.compareDocumentPosition(screen.getByRole('button', { name: 'Refund' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(payment().compareDocumentPosition(sums) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    const dialog = screen.getByRole('dialog', { name: 'Refund $1,040.50 on order #0102?' })
    expect(within(dialog).getByLabelText('Amount')).toHaveValue('$1,040.50')
    expect(refundOrder).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(refundOrder).not.toHaveBeenCalled()
  })

  test('sent, the card says so and offers no second refund until the order shows it; then it says Refunded', async () => {
    const { rerender } = render(card({ order: paid(took) }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
    expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 104_050, leftCents: 104_050 })
    expect(await screen.findByText(SENT)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(refund()).toBeNull()
    expect(state()).toEqual(['Paid', 'Paid by Stripe on Dec 5.'])
    // the webhook recorded it, and the page's data came back
    rerender(card({ order: paid({ ...took, refundedCents: 104_050 }), refundedDay: TODAY }))
    expect(screen.queryByText(SENT)).toBeNull()
    expect(state()).toEqual(['Refunded', 'Paid by Stripe on Dec 5. Refunded $1,040.50 today.'])
    expect(refund()).toBeNull()
  })

  test('after a part refund what is left can still be refunded, and that is what the dialog is filled with', async () => {
    render(card({ order: paid({ ...took, refundedCents: 4_050 }) }))
    expect(state()).toEqual(['Part refunded', 'Paid by Stripe on Dec 5. Refunded $40.50 of $1,040.50.'])
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    expect(within(screen.getByRole('dialog', { name: 'Refund $1,000.00 on order #0102?' })).getByLabelText('Amount')).toHaveValue('$1,000')
  })

  test('no Refund on an order Stripe holds no money of (paid by hand, not paid, refunded in full), one still clearing, or with payments not connected', () => {
    const none = [paid(), order(), order({ paymentPendingAt: new Date('2026-12-09T18:00:00Z') }), paid({ ...took, refundedCents: 104_050 }), order({ cancelled: true })]
    const { rerender } = render(card({ order: none[0] }))
    for (const one of none) {
      rerender(card({ order: one }))
      expect(refund()).toBeNull()
    }
    for (const one of [paid(took), paid({ ...took, paidVia: 'cash' })]) {
      rerender(card({ order: one, payLink: { ...LINK, connected: false } }))
      expect(refund()).toBeNull()
    }
  })

  test('a refund Stripe only repeated is said as one it already has, not as sent again', async () => {
    vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'already' } })
    render(card({ order: paid(took) }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
    expect(await screen.findByText('Stripe already has this refund of $1,040.50. It shows here once Stripe confirms it.')).toBeInTheDocument()
    expect(screen.queryByText(SENT)).toBeNull()
    expect(refund()).toBeNull()
  })

  test('a refund Stripe holds for approval: the card says so in quiet words, with where to approve it, and offers no second one; approved, the order shows the refund', async () => {
    vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'held' } })
    const { rerender } = render(card({ order: paid(took) }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
    const held = await screen.findByText('Stripe is holding this refund for approval. Approve it in Stripe, under Settings, Approvals. It shows here once Stripe confirms it.')
    expect(held).toHaveClass('text-squarage-black/60')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(SENT)).toBeNull()
    expect(refund()).toBeNull()
    // nothing is refunded yet: the order still reads paid
    expect(state()).toEqual(['Paid', 'Paid by Stripe on Dec 5.'])
    // a reviewer approved it in Stripe, Stripe made the refund, and the webhook recorded it
    rerender(card({ order: paid({ ...took, refundedCents: 104_050 }), refundedDay: TODAY }))
    expect(screen.queryByText(/holding this refund/)).toBeNull()
    expect(state()).toEqual(['Refunded', 'Paid by Stripe on Dec 5. Refunded $1,040.50 today.'])
  })

  test('the order is not what the card showed (a refund was recorded since): the dialog closes and the card says so under the sums, until Refund is asked again', async () => {
    vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'This order changed. Look at it again.' })
    const { rerender } = render(card({ order: paid(took) }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
    const said = await screen.findByRole('alert')
    expect(said).toHaveTextContent('This order changed. Look at it again.')
    // in the card's own plain red words, as its other lines about Stripe's money
    expect(said.querySelector('p')).toHaveClass('text-squarage-red')
    expect(said).not.toHaveClass('border')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(SENT)).toBeNull()
    // the page comes back with what the order holds: the words outlive it, and Refund starts from the new amount
    rerender(card({ order: paid({ ...took, refundedCents: 4_050 }) }))
    expect(screen.getByRole('alert')).toHaveTextContent('This order changed. Look at it again.')
    await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
    expect(screen.queryByText('This order changed. Look at it again.')).toBeNull()
    expect(within(screen.getByRole('dialog', { name: 'Refund $1,000.00 on order #0102?' })).getByLabelText('Amount')).toHaveValue('$1,000')
  })

  describe('a stray payment: money Stripe holds that is not how the order was paid', () => {
    const strayLine = () => screen.getByRole('group', { name: 'Stripe payment' })
    const strayRefund = () => within(strayLine()).queryByRole('button', { name: 'Refund' })

    test('an order paid by hand that Stripe also took money for (that customer paid twice): Refund is on the red line, and its dialog names Stripe\'s payment', async () => {
      render(card({ order: paid({ ...took, paidVia: 'cash' }) }))
      expect(state()).toEqual(['Paid', 'Paid in cash on Dec 5.'])
      expect(within(strayLine()).getByText('Stripe took $1,040.50 on Dec 5. It is still to refund.')).toHaveClass('text-squarage-red')
      // one Refund, and it is the line's: nothing under the sums that could read as refunding the cash
      expect(screen.getAllByRole('button', { name: 'Refund' })).toEqual([strayRefund()])
      await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
      const dialog = screen.getByRole('dialog', { name: 'Refund $1,040.50 of the Stripe payment on order #0102?' })
      expect(within(dialog).getByText('It goes back to the way Stripe was paid. The order stays as it is. This cannot be undone.')).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Refund $1,040.50' }))
      expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 104_050, leftCents: 104_050 })
      expect(await screen.findByText(SENT)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull()
      // the order stays paid in cash
      expect(state()).toEqual(['Paid', 'Paid in cash on Dec 5.'])
    })

    test('part of it refunded: the line says what is left, and that is what Refund gives back', async () => {
      render(card({ order: paid({ ...took, paidVia: 'transfer', refundedCents: 4_050 }) }))
      expect(within(strayLine()).getByText('Stripe took $1,040.50 on Dec 5. $1,000.00 is still to refund.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
      expect(screen.getByRole('dialog', { name: 'Refund $1,000.00 of the Stripe payment on order #0102?' })).toBeInTheDocument()
    })

    test('an order not paid that Stripe holds money on: Mark paid stays, and Refund is the red line\'s', () => {
      render(card({ order: order({ stripePaidCents: 104_050, stripePaidAt: took.stripePaidAt }) }))
      expect(state()).toEqual(['Unpaid', 'Not paid yet.'])
      expect(screen.getByRole('button', { name: 'Mark paid' })).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Refund' })).toEqual([strayRefund()])
    })

    test.each([
      ['a cancelled order never paid', () => order({ cancelled: true, stripePaidCents: 104_050, stripePaidAt: took.stripePaidAt })],
      ['an order with no items', () => order({ items: [], stripePaidCents: 104_050, stripePaidAt: took.stripePaidAt })],
    ])('%s that Stripe holds money on gets Refund too: Stripe holds a real person\'s money', async (_, of) => {
      render(card({ order: of() }))
      expect(screen.getAllByRole('button', { name: 'Refund' })).toEqual([strayRefund()])
      await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
      expect(screen.getByRole('dialog', { name: 'Refund $1,040.50 of the Stripe payment on order #0102?' })).toBeInTheDocument()
    })

    test('a cancelled order Stripe paid: its money is said in red as still to refund, with Refund on that line (cancelling refunds nothing); the payment is the order\'s own, so the dialog says so', async () => {
      render(card({ order: paid({ ...took, cancelled: true }) }))
      expect(within(strayLine()).getByText('Stripe took $1,040.50 on Dec 5. It is still to refund.')).toHaveClass('text-squarage-red')
      expect(screen.getAllByRole('button', { name: 'Refund' })).toEqual([strayRefund()])
      await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
      expect(screen.getByRole('dialog', { name: 'Refund $1,040.50 on order #0102?' })).toBeInTheDocument()
    })

    test('money Stripe took today is said as "today", in a sentence', () => {
      render(card({ order: paid({ ...took, paidVia: 'cash', stripePaidAt: new Date('2026-12-10T18:00:00Z') }) }))
      expect(within(strayLine()).getByText('Stripe took $1,040.50 today. It is still to refund.')).toBeInTheDocument()
    })

    test('with payments not connected the line is there and has no Refund', () => {
      render(card({ order: paid({ ...took, paidVia: 'cash' }), payLink: { ...LINK, connected: false } }))
      expect(within(strayLine()).getByText('Stripe took $1,040.50 on Dec 5. It is still to refund.')).toBeInTheDocument()
      expect(refund()).toBeNull()
    })
  })

  describe('the page reads itself again while a sent refund is not shown yet', () => {
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
    afterEach(() => vi.useRealTimers())

    test('every three seconds, until the order shows the refund; never before one is sent', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { rerender } = render(card({ order: paid(took) }))
      await act(() => vi.advanceTimersByTime(10_000))
      expect(router.refresh).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Refund' }))
      await user.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      await waitFor(() => expect(screen.getByText(SENT)).toBeInTheDocument())
      router.refresh.mockClear()
      await act(() => vi.advanceTimersByTime(9_500))
      expect(router.refresh).toHaveBeenCalledTimes(3)
      rerender(card({ order: paid({ ...took, refundedCents: 104_050 }) }))
      router.refresh.mockClear()
      await act(() => vi.advanceTimersByTime(10_000))
      expect(router.refresh).not.toHaveBeenCalled()
    })

    test('for a minute at most: after that the words stay and the page is left alone', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      render(card({ order: paid(took) }))
      await user.click(screen.getByRole('button', { name: 'Refund' }))
      await user.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      await waitFor(() => expect(screen.getByText(SENT)).toBeInTheDocument())
      await act(() => vi.advanceTimersByTime(61_000))
      router.refresh.mockClear()
      await act(() => vi.advanceTimersByTime(30_000))
      expect(router.refresh).not.toHaveBeenCalled()
      expect(screen.getByText(SENT)).toBeInTheDocument()
    })
  })
})

test('a cancelled order that was never paid says Not paid and offers nothing', () => {
  render(card({ order: order({ cancelled: true }) }))
  // no mark: nothing is owed on a cancelled order
  expect(state()).toEqual(['Not paid.'])
  expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull()
  expect(screen.queryByRole('group', { name: 'Payment link' })).toBeNull()
})

test('money Stripe took on an order paid another way, or cancelled, is said in red until it is refunded', () => {
  // Stripe took $1,040.50 on Dec 9 (an instant late in the studio's day) for an order since paid by transfer
  const took = { stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-10T06:30:00Z') }
  const STRAY = 'Stripe took $1,040.50 on Dec 9. It is still to refund.'
  const { rerender } = render(card({ order: paid(took) }))
  expect(screen.getByText(STRAY)).toHaveClass('text-squarage-red')
  rerender(card({ order: order({ ...took, cancelled: true }) }))
  expect(screen.getByText(STRAY)).toBeInTheDocument()
  // part refunded: what Stripe took, and what is left to refund
  rerender(card({ order: paid({ ...took, refundedCents: 4_050 }) }))
  expect(screen.getByText('Stripe took $1,040.50 on Dec 9. $1,000.00 is still to refund.')).toBeInTheDocument()
  // refunded in full, or Stripe paid the order itself, or Stripe took nothing: no line
  for (const one of [paid({ ...took, refundedCents: 104_050 }), paid({ ...took, paidVia: 'stripe' }), paid()]) {
    rerender(card({ order: one }))
    expect(screen.queryByText(/^Stripe took/)).toBeNull()
  }
})

test('an order Stripe paid another amount than its total says both, in red', () => {
  const took = { paidVia: 'stripe' as const, stripePaidCents: 100_000, stripePaidAt: new Date('2026-12-10T06:30:00Z') }
  const { rerender } = render(card({ order: paid(took) }))
  expect(screen.getByText("Stripe took $1,000.00. The order's total is $1,040.50.")).toHaveClass('text-squarage-red')
  rerender(card({ order: paid({ ...took, stripePaidCents: 104_050 }) }))
  expect(screen.queryByText(/^Stripe took/)).toBeNull()
})

// Clearing

const clearing = () => order({ paymentPendingAt: new Date('2026-12-08T18:00:00Z') })

test('on a clearing order Mark paid asks first; only once that is answered is the day and how asked for', async () => {
  vi.mocked(markOrderPaid).mockResolvedValue({ ok: true, data: undefined })
  render(card({ order: clearing() }))
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  const asking = screen.getByRole('dialog', { name: 'Mark paid' })
  expect(within(asking).getByText('A bank payment is clearing. Mark it paid anyway?')).toBeInTheDocument()
  expect(within(asking).queryByLabelText('How')).toBeNull()
  await userEvent.click(within(asking).getByRole('button', { name: 'Keep waiting' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark paid anyway' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark paid' })
  await userEvent.selectOptions(within(dialog).getByLabelText('How'), 'Transfer')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
  expect(markOrderPaid).toHaveBeenCalledTimes(1)
})

test('on a clearing order a quiet Stop waiting asks first; Keep waiting does nothing, Stop waiting stops it', async () => {
  vi.mocked(stopWaitingForPayment).mockResolvedValue({ ok: true, data: undefined })
  render(card({ order: clearing() }))
  // One primary on the card: Mark paid
  expect(screen.getByRole('button', { name: 'Stop waiting' })).not.toHaveClass('bg-squarage-green')
  expect(screen.getByRole('button', { name: 'Mark paid' })).toHaveClass('bg-squarage-green')
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  const asking = screen.getByRole('dialog', { name: 'Stop waiting' })
  expect(within(asking).getByText('Stop waiting for this bank payment? If it arrives later, the order is still marked paid.')).toBeInTheDocument()
  await userEvent.click(within(asking).getByRole('button', { name: 'Keep waiting' }))
  expect(stopWaitingForPayment).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Stop waiting' })).getByRole('button', { name: 'Stop waiting' }))
  expect(stopWaitingForPayment).toHaveBeenCalledWith({ id: 'o1' })
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a refused Stop waiting says why in its dialog; an order not clearing has no Stop waiting', async () => {
  vi.mocked(stopWaitingForPayment).mockResolvedValue({ ok: false, message: 'That order is gone.' })
  const { unmount } = render(card({ order: clearing() }))
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  const asking = screen.getByRole('dialog', { name: 'Stop waiting' })
  await userEvent.click(within(asking).getByRole('button', { name: 'Stop waiting' }))
  expect(await within(asking).findByText('That order is gone.')).toBeInTheDocument()
  unmount()
  render(card())
  expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
})

// The payment link, a quiet line under Not paid

test('an order not paid has its payment link under Mark paid: Get payment link, or the link with Copy', async () => {
  vi.mocked(createPayLink).mockResolvedValue({ ok: true, data: { address: 'https://admin.example.test/pay/e2eInventedTokenAAAA' } })
  const { rerender } = render(card())
  const link = screen.getByRole('group', { name: 'Payment link' })
  await userEvent.click(within(link).getByRole('button', { name: 'Get payment link' }))
  expect(createPayLink).toHaveBeenCalledWith({ id: 'o1' })
  rerender(card({ payLink: { ...LINK, address: 'https://admin.example.test/pay/e2eInventedTokenAAAA' } }))
  expect(within(link).getByRole('textbox', { name: 'Payment link' })).toHaveValue('https://admin.example.test/pay/e2eInventedTokenAAAA')
  expect(within(link).getByRole('textbox', { name: 'Payment link' })).toHaveAttribute('readonly')
  expect(within(link).getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  expect(within(link).getByRole('button', { name: 'New link' })).toBeInTheDocument()
  expect(within(link).getByRole('button', { name: 'Turn off link' })).toBeInTheDocument()
})

test('the payment link line says why there is none: Stripe not connected, a test key, a bank payment clearing, no items', () => {
  const { rerender } = render(card({ payLink: { ...LINK, connected: false } }))
  const link = () => screen.getByRole('group', { name: 'Payment link' })
  expect(within(link()).getByText('Payments are not connected yet.')).toBeInTheDocument()
  expect(within(link()).queryByRole('button')).toBeNull()
  rerender(card({ payLink: { ...LINK, testMode: true } }))
  expect(within(link()).getByText('Test mode. No real money is taken.')).toBeInTheDocument()
  rerender(card({ order: clearing() }))
  expect(within(link()).getByText('A bank payment is clearing. Started Dec 8.')).toBeInTheDocument()
  rerender(card({ order: order({ items: [] }) }))
  expect(within(link()).queryByRole('button', { name: 'Get payment link' })).toBeNull()
})

// The one form

test('one Edit opens the whole receipt as one form: every line with its fields, shipping, tax, and what it comes to', async () => {
  const dialog = await openForm()
  const fields = (n: number) => ['Item', 'Collection', 'Quantity', 'Price each'].map((label) => (within(line(dialog, n)).getByLabelText(label) as HTMLInputElement).value)
  expect(fields(1)).toEqual(['Chuck', 'Tiled', '2', '$450'])
  expect(fields(2)).toEqual(['Lamp', '', '1', '$60.50'])
  expect(within(line(dialog, 1)).getByRole('switch', { name: 'From stock' })).toHaveAttribute('aria-checked', 'false')
  expect(within(line(dialog, 2)).getByRole('switch', { name: 'From stock' })).toHaveAttribute('aria-checked', 'true')
  expect(within(dialog).getByLabelText('Shipping')).toHaveValue('$80')
  expect(within(dialog).getByLabelText('Tax')).toHaveValue('$0')
  expect(within(dialog).getByText('Subtotal $960.50')).toBeInTheDocument()
  expect(within(dialog).getByText('Total $1,040.50')).toBeInTheDocument()
  // A line picked from a product links to it; a typed one does not
  expect(within(line(dialog, 2)).getByRole('link', { name: 'Product' })).toHaveAttribute('href', '/products/p9')
  expect(within(line(dialog, 1)).queryByRole('link')).toBeNull()
})

test("a line's collection offers the catalog's titles first, then the studio's names they lack, then the one stored", async () => {
  const dialog = await openForm({ order: order({ items: [item({ collection: 'Old range' })] }) })
  const options = within(within(line(dialog, 1)).getByLabelText('Collection')).getAllByRole('option').map((o) => o.textContent)
  expect(options).toEqual(['', 'Tiled', 'Shelves', 'Warped', 'Posé', 'Blob', 'Lighting', 'Custom', 'Old range'])
})

test('one Save writes the whole receipt: a line changed, one removed, one added, shipping and tax; the total follows as it is typed', async () => {
  vi.mocked(saveOrderReceipt).mockResolvedValue({ ok: true, data: undefined })
  const dialog = await openForm()
  const first = line(dialog, 1)
  await userEvent.clear(within(first).getByLabelText('Quantity'))
  await userEvent.type(within(first).getByLabelText('Quantity'), '3')
  await userEvent.click(within(first).getByRole('switch', { name: 'From stock' }))
  await userEvent.click(within(line(dialog, 2)).getByRole('button', { name: 'Remove' }))
  expect(within(dialog).queryByRole('group', { name: 'Item 2' })).toBeNull()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add item' }))
  const added = line(dialog, 2)
  await userEvent.type(within(added).getByLabelText('Item'), 'Speaker stand')
  await userEvent.type(within(added).getByLabelText('Price each'), '150')
  await userEvent.clear(within(dialog).getByLabelText('Tax'))
  await userEvent.type(within(dialog).getByLabelText('Tax'), '71.25')
  await userEvent.tab()
  expect(within(dialog).getByText('Subtotal $1,500.00')).toBeInTheDocument()
  expect(within(dialog).getByText('Total $1,651.25')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveOrderReceipt).toHaveBeenCalledWith({
    id: 'o1',
    lines: [
      { id: 'i1', variantId: null, title: 'Chuck', collection: 'Tiled', quantity: 3, unitCents: 45_000, fromStock: true },
      { id: null, variantId: null, title: 'Speaker stand', collection: '', quantity: 1, unitCents: 15_000, fromStock: false },
    ],
    removed: ['i2'],
    shippingCents: 8_000,
    taxCents: 7_125,
    // what the form opened with, so a save over an order that changed in between is refused
    opened: {
      lines: [
        { id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false },
        { id: 'i2', title: 'Lamp', collection: '', quantity: 1, unitCents: 6_050, fromStock: true },
      ],
      shippingCents: 8_000,
      taxCents: 0,
      paid: false,
    },
  })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('what the form opened with stays what it opened with: a page refreshed under the open form (the order paid meanwhile) does not change what the save says it saw', async () => {
  vi.mocked(saveOrderReceipt).mockResolvedValue({ ok: false, message: 'This order changed. Close this and open it again.' })
  const view = render(card())
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  // The page reads the order again: paid now, its tax set by the payment
  view.rerender(card({ order: paid({ taxCents: 7_125 }) }))
  const dialog = screen.getByRole('dialog', { name: 'Receipt' })
  await userEvent.clear(within(dialog).getByLabelText('Shipping'))
  await userEvent.type(within(dialog).getByLabelText('Shipping'), '90')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(vi.mocked(saveOrderReceipt).mock.calls[0][0]).toMatchObject({ shippingCents: 9_000, taxCents: 0, opened: { shippingCents: 8_000, taxCents: 0, paid: false } })
  // Refused: the form stays, with the words
  expect(await within(dialog).findByText('This order changed. Close this and open it again.')).toBeInTheDocument()
})

test('From products takes the dialog over; a product picked comes back as a line filled from it, still to change before the save', async () => {
  vi.mocked(saveOrderReceipt).mockResolvedValue({ ok: true, data: undefined })
  const dialog = await openForm({ order: order({ items: [] }) })
  await userEvent.click(within(dialog).getByRole('button', { name: 'From products' }))
  const picker = screen.getByRole('dialog', { name: 'Add from products' })
  const tiles = within(within(picker).getByRole('group', { name: 'Products' })).getAllByRole('button')
  expect(tiles.map((tile) => tile.textContent)).toEqual(['The ChuckTiled · $450 to $460', 'The Holly$300 · Off the website · Not for sale'])
  // Cancel returns to the form with nothing added
  await userEvent.click(within(picker).getByRole('button', { name: 'Cancel' }))
  expect(within(screen.getByRole('dialog', { name: 'Receipt' })).queryByRole('group', { name: 'Item 1' })).toBeNull()
  // A product with several variants: one pressed is the line
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'From products' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /The Chuck/ }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Choose one' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Green' }))
  const form = screen.getByRole('dialog', { name: 'Receipt' })
  expect(within(line(form, 1)).getByLabelText('Item')).toHaveValue('The Chuck, Green')
  expect(within(line(form, 1)).getByLabelText('Collection')).toHaveValue('Tiled')
  expect(within(line(form, 1)).getByLabelText('Price each')).toHaveValue('$460')
  expect(within(line(form, 1)).getByRole('link', { name: 'Product' })).toHaveAttribute('href', '/products/p1')
  // Nothing is saved until Save, and the line goes with the variant it came from
  expect(saveOrderReceipt).not.toHaveBeenCalled()
  await userEvent.click(within(form).getByRole('button', { name: 'Save' }))
  expect(saveOrderReceipt).toHaveBeenCalledWith({
    id: 'o1',
    lines: [{ id: null, variantId: 'v2', title: 'The Chuck, Green', collection: 'Tiled', quantity: 1, unitCents: 46_000, fromStock: false }],
    removed: [],
    shippingCents: 8_000,
    taxCents: 0,
    opened: { lines: [], shippingCents: 8_000, taxCents: 0, paid: false },
  })
})

test('a paid order keeps at least one line: its last one cannot be removed until another is there', async () => {
  const dialog = await openForm({ order: paid({ items: [item()] }) })
  expect(within(line(dialog, 1)).getByRole('button', { name: 'Remove' })).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add item' }))
  expect(within(line(dialog, 1)).getByRole('button', { name: 'Remove' })).toBeEnabled()
})

test('on an order Stripe paid, a total other than what Stripe took is said before the save', async () => {
  const dialog = await openForm({ order: paid({ paidVia: 'stripe', stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-05T18:00:00Z') }) })
  expect(within(dialog).queryByText(/^Stripe took/)).toBeNull()
  await userEvent.clear(within(dialog).getByLabelText('Shipping'))
  await userEvent.type(within(dialog).getByLabelText('Shipping'), '100')
  await userEvent.tab()
  expect(within(dialog).getByText('Stripe took $1,040.50. This makes the total $1,060.50. Nothing is charged or refunded here.')).toBeInTheDocument()
  // An order paid another way is told nothing
  expect(saveOrderReceipt).not.toHaveBeenCalled()
})

test('a refusal marks the line it is about, says why, and the dialog stays with what was typed', async () => {
  vi.mocked(saveOrderReceipt).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { 'lines.1.title': 'Write the item.', shippingCents: 'Enter an amount of zero or more.' } })
  const dialog = await openForm()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(await within(line(dialog, 2)).findByText('Write the item.')).toBeInTheDocument()
  expect(within(line(dialog, 1)).queryByText('Write the item.')).toBeNull()
  expect(within(dialog).getByText('Enter an amount of zero or more.')).toBeInTheDocument()
  expect(within(dialog).getByText('Check the marked fields.')).toBeInTheDocument()
})

test('closing with a change asks first; Discard closes without saving, and the form opens again as stored', async () => {
  const dialog = await openForm()
  await userEvent.click(within(line(dialog, 1)).getByRole('button', { name: 'Remove' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(within(dialog).getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(saveOrderReceipt).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(within(line(screen.getByRole('dialog', { name: 'Receipt' }), 1)).getByLabelText('Item')).toHaveValue('Chuck')
})

test('with nothing changed, Cancel closes at once', async () => {
  const dialog = await openForm()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

// A discounted website order: Stripe took the total after the discount

test('a discounted order shows the discount and its code, the total after it, and no word that Stripe took another amount', () => {
  // $960.50 of lines, $96.05 off, $80 shipping: $944.45
  render(card({ order: order({ paidDay: '2026-12-05', paidVia: 'stripe', stripePaidCents: 94_445, stripePaidAt: new Date('2026-12-05T18:00:00Z'), discountCents: 9_605, discountCode: 'INVENTED10-AAAAAA' }) }))
  expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['Subtotal', 'Discount (INVENTED10-AAAAAA)', 'Shipping', 'Tax', 'Total'])
  expect(screen.getAllByRole('definition').map((sum) => sum.textContent)).toEqual(['$960.50', '-$96.05', '$80.00', '$0.00', '$944.45'])
  expect(screen.queryByText(/Stripe took/)).toBeNull()
})

test('the form of a discounted order says the discount and adds up after it; opened and left alone it warns of nothing', async () => {
  const dialog = await openForm({ order: order({ paidDay: '2026-12-05', paidVia: 'stripe', stripePaidCents: 94_445, stripePaidAt: new Date('2026-12-05T18:00:00Z'), discountCents: 9_605 }) })
  expect(within(dialog).getByText('Subtotal $960.50')).toBeInTheDocument()
  expect(within(dialog).getByText('Discount -$96.05')).toBeInTheDocument()
  expect(within(dialog).getByText('Total $944.45')).toBeInTheDocument()
  expect(within(dialog).queryByText(/Stripe took/)).toBeNull()
})

test('the form of an order with no discount has no discount line', async () => {
  const dialog = await openForm()
  expect(within(dialog).queryByText(/Discount/)).toBeNull()
})

test('drawn by the server on one day and zone and by the browser on another: the same page, no hydration error, paid or not', async () => {
  const unpaid = await hydrationProblems(() => card())
  expect(unpaid.problems).toEqual([])
  // Stripe took the money at an instant late in the studio's Dec 9 (Dec 10 in UTC and on the server's machine, Dec 9 on the browser's): the
  // day said is the studio's on both
  const took = await hydrationProblems(() => card({ order: paid({ stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-10T06:30:00Z') }) }))
  expect(took.problems).toEqual([])
  expect(took.words).toContain('Stripe took $1,040.50 on Dec 9. It is still to refund.')
})
