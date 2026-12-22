import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { refundOrder } from '@/payments/actions'
import { addTrackingByHand } from '@/shipping/shipActions'
import { markOrderPaid, markOrderUnpaid, setOrderStep } from './actions'
import { emailOrder } from './emailActions'
import type { ListTab } from './list'
import type { OrderSummary } from './order'
import OrderList from './OrderList'

vi.mock('./actions', () => ({ setOrderStep: vi.fn(), markOrderPaid: vi.fn(), markOrderUnpaid: vi.fn() }))
vi.mock('./emailActions', () => ({ emailOrder: vi.fn() }))
vi.mock('@/shipping/shipActions', () => ({ addTrackingByHand: vi.fn() }))
vi.mock('@/payments/actions', () => ({ refundOrder: vi.fn() }))
const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

const OK = { ok: true as const, data: undefined }
beforeEach(() => {
  vi.mocked(setOrderStep).mockReset().mockResolvedValue(OK)
  vi.mocked(markOrderPaid).mockReset().mockResolvedValue(OK)
  vi.mocked(markOrderUnpaid).mockReset().mockResolvedValue(OK)
  vi.mocked(addTrackingByHand).mockReset().mockResolvedValue(OK)
  vi.mocked(emailOrder).mockReset().mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
})

const summary = (over: Partial<OrderSummary> = {}): OrderSummary => ({
  id: 'o1', number: 23, customerName: 'Sarah K.', delivery: 'shipping', step: 'placed', stepDays: {}, money: 'paid', cancelled: false, hasEmail: true,
  itemsLine: 'Chuck, Green', totalCents: 104_050, placedDay: '2026-12-01', paidDay: '2026-12-02', dueDay: '2026-12-19', stripeHolds: false, payIsFinal: false, refundLeftCents: null, refundStray: false, ...over,
})
const unpaid = { money: 'unpaid', paidDay: null, dueDay: null } as const

function show(rows: OrderSummary[], tab: ListTab = 'open') {
  return render(
    <ToastProvider>
      <OrderList rows={rows} tab={tab} today="2026-12-10" />
    </ToastProvider>,
  )
}
const rowOf = (number: string) => screen.getByRole('link', { name: `Order ${number}` }).closest('[role="row"]') as HTMLElement
const groupOf = (number: string) => rowOf(number).closest('[role="rowgroup"]')?.querySelector('h4')?.textContent
/** The row's two tags: each a pill that opens a menu, named for what it is of and what it holds. */
const status = (number: string) => screen.getByRole('button', { name: new RegExp(`^Status of order ${number}: `) })
const payment = (number: string) => screen.getByRole('button', { name: new RegExp(`^Payment of order ${number}: `) })
/** What a pill says it holds, after what it is of. */
const wordsOf = (pill: HTMLElement) => pill.textContent?.split(': ')[1]?.trim()
const holds = (pill: HTMLElement, words: string) => expect(wordsOf(pill)).toBe(words)
/** Opens a pill's menu and says its choices, the one it holds in brackets; the menu is left open. */
async function choicesOf(pill: HTMLElement) {
  await userEvent.click(pill)
  return screen.getAllByRole('menuitemradio').map((item) => (item.getAttribute('aria-checked') === 'true' ? `[${item.textContent}]` : item.textContent))
}
const shut = () => userEvent.keyboard('{Escape}')
/** Opens a pill's menu and picks from it. */
async function pick(pill: HTMLElement, label: string) {
  await userEvent.click(pill)
  await userEvent.click(screen.getByRole('menuitemradio', { name: label }))
}

test('Open is grouped by step, and a row says its number, customer, lines, total, money and what comes next, and opens the order', () => {
  show([
    summary({}),
    summary({ id: 'o2', number: 24, step: 'in_production', itemsLine: '' }),
    summary({ id: 'o3', number: 102, step: 'shipped', stepDays: { shipped: '2026-12-08' } }),
    summary({ id: 'o4', number: 25, step: 'delivered' }),
    summary({ id: 'o5', number: 26, cancelled: true }),
  ])
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Placed', 'In production', 'Shipped'])
  expect(screen.getByRole('link', { name: 'Order #0023' })).toHaveAttribute('href', '/orders/o1')
  const row = rowOf('#0023')
  for (const text of ['Sarah K.', 'Chuck, Green', '$1,040.50', 'Paid', 'Build by Dec 19']) expect(within(row).getByText(text)).toBeInTheDocument()
  expect(within(rowOf('#0024')).getByText('No items yet')).toBeInTheDocument()
  expect(within(rowOf('#0102')).getByText('Shipped Dec 8')).toBeInTheDocument()
  // handed over and paid, and cancelled, are on their own tabs
  expect(screen.queryByRole('link', { name: 'Order #0025' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Order #0026' })).toBeNull()
})

test('the columns keep their places: number, customer, lines, total, money, the note, then the status at the row\'s end', () => {
  show([summary({})])
  const cells = Array.from(rowOf('#0023').querySelectorAll('[role="cell"]')).map((cell) => cell.getAttribute('data-list-cell') ?? (cell.hasAttribute('data-list-trailing') ? 'trailing' : '?'))
  expect(cells).toEqual(['number', 'customer', 'items', 'total', 'money', 'note', 'trailing'])
  expect(rowOf('#0023').querySelector('[data-list-cell="money"]')).toContainElement(payment('#0023'))
  expect(rowOf('#0023').querySelector('[data-list-trailing]')).toContainElement(status('#0023'))
})

test('both tags are the same control in the row: a pill in its colour, never inside the row\'s link, and no native select', () => {
  show([
    summary({ id: 'o1', number: 1, step: 'in_production', ...unpaid }),
    summary({ id: 'o2', number: 2, ...unpaid, money: 'clearing' }),
    summary({ id: 'o3', number: 3, step: 'built', money: 'refunded' }),
    summary({ id: 'o4', number: 4, step: 'shipped' }),
  ])
  expect(screen.queryByRole('combobox')).toBeNull()
  const toneOf = (pill: HTMLElement) => /text-squarage-(green|orange|blue)/.exec(pill.className)?.[1] ?? 'neutral'
  expect(['#0001', '#0002', '#0003', '#0004'].map((n) => [wordsOf(payment(n)), toneOf(payment(n))])).toEqual([['Unpaid', 'orange'], ['Payment clearing', 'orange'], ['Refunded', 'neutral'], ['Paid', 'green']])
  expect(['#0001', '#0002', '#0003', '#0004'].map((n) => [wordsOf(status(n)), toneOf(status(n))])).toEqual([['In production', 'blue'], ['Placed', 'neutral'], ['Built', 'orange'], ['Shipped', 'blue']])
  for (const pill of [payment('#0001'), status('#0001')]) {
    expect(pill.closest('a')).toBeNull()
    expect(pill).toHaveAttribute('aria-haspopup', 'menu')
    expect(pill.className).toContain('rounded-full')
  }
  // an unpaid order sits in its step's group like any other
  expect(groupOf('#0001')).toBe('In production')
})

test('each tab shows its own orders, and says so when it has none; an order handed over and not paid stays in Open', () => {
  const rows = [summary({}), summary({ id: 'o2', number: 24, ...unpaid }), summary({ id: 'o3', number: 25, step: 'delivered' }), summary({ id: 'o4', number: 26, cancelled: true }), summary({ id: 'o5', number: 27, step: 'delivered', ...unpaid })]
  const numbers = () => screen.getAllByRole('link').map((link) => link.textContent?.trim())
  const open = show(rows)
  // within Placed the one with no build-by day sorts by the day it was placed
  expect(numbers()).toEqual(['Order #0024', 'Order #0023', 'Order #0027'])
  expect(groupOf('#0027')).toBe('Delivered')
  open.unmount()
  const done = show(rows, 'done')
  expect(numbers()).toEqual(['Order #0025'])
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Done'])
  done.unmount()
  const cancelled = show(rows, 'cancelled')
  expect(numbers()).toEqual(['Order #0026'])
  // a cancelled order has no step to set and no money to mark: its money is a plain tag
  expect(screen.queryByRole('button')).toBeNull()
  expect(within(rowOf('#0026')).getByText('Paid')).toBeInTheDocument()
  cancelled.unmount()
  for (const [tab, words] of [['open', 'No open orders.'], ['done', 'No orders done yet.'], ['cancelled', 'No cancelled orders.']] as const) {
    const empty = show([], tab)
    expect(screen.getByText(words)).toBeInTheDocument()
    empty.unmount()
  }
})

test('a row\'s status offers its delivery\'s own steps, the one it holds marked, and one pick saves it', async () => {
  show([
    summary({}),
    summary({ id: 'o2', number: 24, delivery: 'pickup', step: 'built', hasEmail: false }),
    summary({ id: 'o3', number: 25, delivery: 'local_delivery' }),
    summary({ id: 'o4', number: 26, delivery: 'pickup', step: 'built' }),
  ])
  expect(await choicesOf(status('#0023'))).toEqual(['[Placed]', 'In production', 'Built', 'Shipped...', 'Delivered'])
  await shut()
  // a pickup with no email address is asked nothing at Ready for pickup; one with an address is
  expect(await choicesOf(status('#0024'))).toEqual(['Placed', 'In production', '[Built]', 'Ready for pickup', 'Picked up'])
  await shut()
  expect(await choicesOf(status('#0026'))).toEqual(['Placed', 'In production', '[Built]', 'Ready for pickup...', 'Picked up'])
  await shut()
  expect(await choicesOf(status('#0025'))).toEqual(['[Placed]', 'In production', 'Built', 'Delivered'])
  await shut()

  await pick(status('#0024'), 'Ready for pickup')
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o2', step: 'ready_for_pickup' })
  holds(status('#0024'), 'Ready for pickup')
  expect(status('#0024').className).toContain('text-squarage-blue')
  expect(screen.queryByRole('dialog', { name: /Order/ })).toBeNull()
  expect(emailOrder).not.toHaveBeenCalled()
  // the step it already has is not saved again
  await pick(status('#0023'), 'Placed')
  expect(setOrderStep).toHaveBeenCalledTimes(1)
})

test('a pick that does not save goes back to what is stored, and says why', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  show([summary({})])
  await pick(status('#0023'), 'Built')
  expect(await screen.findByText('This order is cancelled.')).toBeInTheDocument()
  holds(status('#0023'), 'Placed')
})

test('a saved pick shows until the page\'s rows come back, then the stored step shows', async () => {
  const rows = [summary({})]
  const { rerender } = show(rows)
  await pick(status('#0023'), 'In production')
  await waitFor(() => expect(setOrderStep).toHaveBeenCalled())
  holds(status('#0023'), 'In production')
  // fresh rows: what the database holds wins (a build to-do may have moved it on meanwhile)
  rerender(
    <ToastProvider>
      <OrderList rows={[summary({ step: 'built' })]} tab="open" today="2026-12-10" />
    </ToastProvider>,
  )
  holds(status('#0023'), 'Built')
})

describe('the money tag marks an order paid from the list, as the order\'s page would', () => {
  test('not paid: the menu is the ways it was paid, and one pick pays it in full today, with no dialog', async () => {
    show([summary({ ...unpaid })])
    expect(await choicesOf(payment('#0023'))).toEqual(['[Unpaid]', 'Paid by Shopify', 'Paid by cash', 'Paid by transfer', 'Paid another way'])
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Paid by transfer' }))
    expect(markOrderPaid).toHaveBeenCalledExactlyOnceWith({ id: 'o1', paidDay: '2026-12-10', paidVia: 'transfer' })
    expect(screen.queryByRole('dialog', { name: /paid/ })).toBeNull()
    expect(within(rowOf('#0023')).getByText('Paid')).toBeInTheDocument()
  })

  test('while the payment saves the tag says Paid and offers nothing; once it is saved it still says Paid until the rows come back', async () => {
    let finish: (answer: typeof OK) => void = () => {}
    vi.mocked(markOrderPaid).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const rows = [summary({ ...unpaid })]
    const { rerender } = show(rows)
    await pick(payment('#0023'), 'Paid by cash')
    const cell = rowOf('#0023').querySelector('[data-list-cell="money"]') as HTMLElement
    expect(within(cell).getByText('Paid')).toBeInTheDocument()
    expect(within(cell).queryByRole('button')).toBeNull()
    finish(OK)
    await waitFor(() => expect(within(cell).queryByRole('button')).not.toBeNull())
    holds(payment('#0023'), 'Paid')
    rerender(
      <ToastProvider>
        <OrderList rows={[summary({})]} tab="open" today="2026-12-10" />
      </ToastProvider>,
    )
    holds(payment('#0023'), 'Paid')
    expect(markOrderPaid).toHaveBeenCalledTimes(1)
  })

  test('a payment that is refused goes back to Unpaid and says why, in the action\'s own words', async () => {
    vi.mocked(markOrderPaid).mockResolvedValue({ ok: false, message: 'This order is being paid right now. Try again in a minute.' })
    show([summary({ ...unpaid })])
    await pick(payment('#0023'), 'Paid by cash')
    expect(await screen.findByText('This order is being paid right now. Try again in a minute.')).toBeInTheDocument()
    holds(payment('#0023'), 'Unpaid')
  })

  test('not paid and no items: nothing to pick, and the menu says why', async () => {
    show([summary({ ...unpaid, itemsLine: '' })])
    expect(await choicesOf(payment('#0023'))).toEqual(['[Unpaid]'])
    expect(screen.getByText('Add an item first.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Unpaid' }))
    expect(markOrderPaid).not.toHaveBeenCalled()
  })

  test('a bank payment clearing: Mark paid... asks the order page\'s question first, then its form; nothing is saved by the pick', async () => {
    show([summary({ ...unpaid, money: 'clearing' })])
    expect(await choicesOf(payment('#0023'))).toEqual(['[Payment clearing]', 'Mark paid...'])
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Mark paid...' }))
    const dialog = screen.getByRole('dialog', { name: 'Mark order #0023 paid' })
    expect(within(dialog).getByText('A bank payment is clearing. Mark it paid anyway?')).toBeInTheDocument()
    expect(markOrderPaid).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep waiting' }))
    expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid' })).toBeNull()
    expect(markOrderPaid).not.toHaveBeenCalled()
    // asked again, and answered: the form with the day and how
    await pick(payment('#0023'), 'Mark paid...')
    const again = screen.getByRole('dialog', { name: 'Mark order #0023 paid' })
    await userEvent.click(within(again).getByRole('button', { name: 'Mark paid anyway' }))
    await userEvent.selectOptions(within(again).getByLabelText(/^How/), 'Cash')
    await userEvent.click(within(again).getByRole('button', { name: 'Mark paid' }))
    await waitFor(() => expect(markOrderPaid).toHaveBeenCalledExactlyOnceWith({ id: 'o1', paidDay: '2026-12-10', paidVia: 'cash' }))
  })

  test('paid by hand: Not paid after all... opens the order page\'s confirm, and only its second press marks it not paid', async () => {
    show([summary({})])
    expect(await choicesOf(payment('#0023'))).toEqual(['[Paid]', 'Not paid after all...'])
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Not paid after all...' }))
    const dialog = screen.getByRole('dialog', { name: 'Mark order #0023 not paid?' })
    expect(within(dialog).getByText('The paid day and the due day are cleared. Its build tasks are removed.')).toBeInTheDocument()
    expect(markOrderUnpaid).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not paid after all' }))
    expect(markOrderUnpaid).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark not paid?' }))
    await waitFor(() => expect(markOrderUnpaid).toHaveBeenCalledExactlyOnceWith({ id: 'o1' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mark order #0023 not paid?' })).toBeNull())
  })

  test('Keep as paid closes the confirm with nothing done; a refusal (work has started) stays in it', async () => {
    vi.mocked(markOrderUnpaid).mockResolvedValue({ ok: false, message: 'Work has started. Cancel the order instead.' })
    show([summary({ money: 'refunded' })])
    expect(await choicesOf(payment('#0023'))).toEqual(['[Refunded]', 'Not paid after all...'])
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Not paid after all...' }))
    const dialog = screen.getByRole('dialog', { name: 'Mark order #0023 not paid?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not paid after all' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark not paid?' }))
    expect(await within(dialog).findByText('Work has started. Cancel the order instead.')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep as paid' }))
    expect(screen.queryByRole('dialog', { name: 'Mark order #0023 not paid?' })).toBeNull()
    expect(markOrderUnpaid).toHaveBeenCalledTimes(1)
  })

  test('while Stripe holds the payment there is no way back by hand: the tag is plain, the same shape, with no menu', () => {
    show([summary({ stripeHolds: true }), summary({ id: 'o2', number: 24 })])
    const cell = rowOf('#0023').querySelector('[data-list-cell="money"]') as HTMLElement
    expect(within(cell).queryByRole('button')).toBeNull()
    const plain = within(cell).getByText('Paid')
    const shape = (className: string) => className.split(' ').filter((one) => ['rounded-full', 'px-2.5', 'py-0.5', 'text-[12px]', 'font-medium', 'text-squarage-green'].includes(one)).sort()
    expect(shape(plain.className)).toEqual(shape(payment('#0024').className))
    expect(shape(plain.className)).toHaveLength(6)
  })

  describe('an order Stripe paid that still holds money is refunded from its tag', () => {
    const held = { stripeHolds: true, refundLeftCents: 104_050 } as const
    const SENT = 'Refund of $1,040.50 sent. It shows here once Stripe confirms it.'
    beforeEach(() => {
      vi.mocked(refundOrder).mockReset().mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'sent' } })
    })

    test('its menu is Paid and Refund...; the pick asks first with all that is left, and Cancel sends nothing', async () => {
      show([summary(held)])
      expect(await choicesOf(payment('#0023'))).toEqual(['[Paid]', 'Refund...'])
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Refund...' }))
      const dialog = screen.getByRole('dialog', { name: 'Refund $1,040.50 on order #0023?' })
      expect(within(dialog).getByLabelText('Amount')).toHaveValue('$1,040.50')
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus())
      expect(refundOrder).not.toHaveBeenCalled()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(refundOrder).not.toHaveBeenCalled()
    })

    test('from the keyboard: open, ArrowDown, Enter lands on the dialog, and Enter again is Cancel', async () => {
      show([summary(held)])
      payment('#0023').focus()
      await userEvent.keyboard('{Enter}{ArrowDown}{Enter}')
      const dialog = screen.getByRole('dialog', { name: 'Refund $1,040.50 on order #0023?' })
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus())
      await userEvent.keyboard('{Enter}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(refundOrder).not.toHaveBeenCalled()
    })

    test('sent: it is said, and the tag offers no second refund until the rows show it', async () => {
      const { rerender } = show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 104_050, leftCents: 104_050 })
      expect(await screen.findByText(SENT)).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).toBeNull()
      // the tag still says Paid; its menu holds only the words
      holds(payment('#0023'), 'Paid')
      await userEvent.click(payment('#0023'))
      expect(screen.queryAllByRole('menuitemradio')).toEqual([])
      expect(screen.getAllByText(SENT).length).toBeGreaterThanOrEqual(1)
      await userEvent.keyboard('{Escape}')
      // the webhook recorded it and the rows came back: refunded in full
      rerender(
        <ToastProvider>
          <OrderList rows={[summary({ money: 'refunded', stripeHolds: false, refundLeftCents: null })]} tab="open" today="2026-12-10" />
        </ToastProvider>,
      )
      expect(await choicesOf(payment('#0023'))).toEqual(['[Refunded]', 'Not paid after all...'])
    })

    test('a part refund: the rows come back with less left, and that can be refunded next', async () => {
      vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 4_050, how: 'sent' } })
      const { rerender } = show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.clear(screen.getByLabelText('Amount'))
      await userEvent.type(screen.getByLabelText('Amount'), '40.50')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $40.50' }))
      expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 4_050, leftCents: 104_050 })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      rerender(
        <ToastProvider>
          <OrderList rows={[summary({ ...held, refundLeftCents: 100_000 })]} tab="open" today="2026-12-10" />
        </ToastProvider>,
      )
      await pick(payment('#0023'), 'Refund...')
      expect(within(screen.getByRole('dialog', { name: 'Refund $1,000.00 on order #0023?' })).getByLabelText('Amount')).toHaveValue('$1,000')
    })

    test('part refunded, the tag says so in green, and offers the rest', async () => {
      show([summary({ ...held, money: 'part_refunded', refundLeftCents: 100_000 })])
      holds(payment('#0023'), 'Part refunded')
      expect(payment('#0023')).toHaveClass('text-squarage-green')
      await pick(payment('#0023'), 'Refund...')
      expect(within(screen.getByRole('dialog', { name: 'Refund $1,000.00 on order #0023?' })).getByLabelText('Amount')).toHaveValue('$1,000')
    })

    test('a refund Stripe only repeated is said as one it already has, not as sent again', async () => {
      vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'already' } })
      show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      expect(await screen.findByText('Stripe already has this refund of $1,040.50. It shows here once Stripe confirms it.')).toBeInTheDocument()
      expect(screen.queryByText(SENT)).toBeNull()
    })

    test('a refund Stripe holds for approval: a quiet toast says so and where to approve it, and the tag\'s menu holds those words, with no second Refund', async () => {
      vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 104_050, how: 'held' } })
      show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      expect((await screen.findAllByText('Stripe is holding this refund for approval. Approve it in Stripe, under Settings, Approvals. It shows here once Stripe confirms it.')).length).toBeGreaterThan(0)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(SENT)).toBeNull()
      await userEvent.click(payment('#0023'))
      expect(screen.queryAllByRole('menuitemradio')).toEqual([])
    })

    test('the order is not what the row showed (a refund was recorded since): the dialog closes, the words are a toast, nothing is said as sent', async () => {
      vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'This order changed. Look at it again.' })
      show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('This order changed. Look at it again.')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(SENT)).toBeNull()
      // the tag still offers Refund, from what the rows hold next
      expect(await choicesOf(payment('#0023'))).toEqual(['[Paid]', 'Refund...'])
    })

    test('a stray payment on an order paid by hand: the choice and the dialog name Stripe\'s payment', async () => {
      show([summary({ ...held, refundStray: true })])
      expect(await choicesOf(payment('#0023'))).toEqual(['[Paid]', 'Refund Stripe payment...'])
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Refund Stripe payment...' }))
      const dialog = screen.getByRole('dialog', { name: 'Refund $1,040.50 of the Stripe payment on order #0023?' })
      expect(within(dialog).getByText('It goes back to the way Stripe was paid. The order stays as it is. This cannot be undone.')).toBeInTheDocument()
    })

    test('a refusal stays in the dialog, and the tag still offers Refund', async () => {
      vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'The Stripe key is not allowed to refund. It needs the Refunds: Write permission.' })
      show([summary(held)])
      await pick(payment('#0023'), 'Refund...')
      await userEvent.click(screen.getByRole('button', { name: 'Refund $1,040.50' }))
      expect(await screen.findByText('The Stripe key is not allowed to refund. It needs the Refunds: Write permission.')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(await choicesOf(payment('#0023'))).toEqual(['[Paid]', 'Refund...'])
    })
  })

  describe('a payment that could not be taken back (Not paid after all would be refused after it) asks once first', () => {
    const final = { ...unpaid, step: 'delivered', payIsFinal: true } as const
    const confirm = () => screen.getByRole('dialog', { name: 'Mark order #0023 paid?' })

    test('the ways end in three dots, and a pick opens a confirm that says the amount and the way, with focus on Cancel; nothing is saved by the pick', async () => {
      show([summary(final)])
      expect(await choicesOf(payment('#0023'))).toEqual(['[Unpaid]', 'Paid by Shopify...', 'Paid by cash...', 'Paid by transfer...', 'Paid another way...'])
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Paid by cash...' }))
      expect(within(confirm()).getByText('$1,040.50 by cash. This cannot be undone here.')).toBeInTheDocument()
      expect(within(confirm()).getAllByRole('button').map((button) => button.textContent).filter((text) => text !== '')).toEqual(expect.arrayContaining(['Cancel', 'Mark paid']))
      await waitFor(() => expect(within(confirm()).getByRole('button', { name: 'Cancel' })).toHaveFocus())
      expect(markOrderPaid).not.toHaveBeenCalled()
      holds(payment('#0023'), 'Unpaid')
    })

    test('Mark paid in the confirm pays it once: in full, today, the way picked', async () => {
      show([summary(final)])
      await pick(payment('#0023'), 'Paid another way...')
      expect(within(confirm()).getByText('$1,040.50 another way. This cannot be undone here.')).toBeInTheDocument()
      await userEvent.click(within(confirm()).getByRole('button', { name: 'Mark paid' }))
      expect(markOrderPaid).toHaveBeenCalledExactlyOnceWith({ id: 'o1', paidDay: '2026-12-10', paidVia: 'other' })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid?' })).toBeNull())
      expect(within(rowOf('#0023')).getByText('Paid')).toBeInTheDocument()
    })

    test('Cancel writes nothing, and neither does Escape; the tag still says Unpaid and can be asked again', async () => {
      show([summary(final)])
      await pick(payment('#0023'), 'Paid by cash...')
      await userEvent.click(within(confirm()).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid?' })).toBeNull()
      await pick(payment('#0023'), 'Paid by transfer...')
      expect(within(confirm()).getByText('$1,040.50 by transfer. This cannot be undone here.')).toBeInTheDocument()
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid?' })).toBeNull()
      expect(markOrderPaid).not.toHaveBeenCalled()
      holds(payment('#0023'), 'Unpaid')
    })

    test('from the keyboard: open, ArrowDown, Enter lands on the confirm, not on a write; Enter again is Cancel', async () => {
      show([summary(final)])
      payment('#0023').focus()
      await userEvent.keyboard('{Enter}{ArrowDown}{Enter}')
      expect(within(confirm()).getByText('$1,040.50 by Shopify. This cannot be undone here.')).toBeInTheDocument()
      expect(markOrderPaid).not.toHaveBeenCalled()
      await waitFor(() => expect(within(confirm()).getByRole('button', { name: 'Cancel' })).toHaveFocus())
      await userEvent.keyboard('{Enter}')
      expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid?' })).toBeNull()
      expect(markOrderPaid).not.toHaveBeenCalled()
    })

    test('a refusal after the confirm is still a toast, and the tag goes back to Unpaid', async () => {
      vi.mocked(markOrderPaid).mockResolvedValue({ ok: false, message: 'Stripe could not be reached. Try again.' })
      show([summary(final)])
      await pick(payment('#0023'), 'Paid by cash...')
      await userEvent.click(within(confirm()).getByRole('button', { name: 'Mark paid' }))
      expect(await screen.findByText('Stripe could not be reached. Try again.')).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Mark order #0023 paid?' })).toBeNull()
      holds(payment('#0023'), 'Unpaid')
      expect(markOrderPaid).toHaveBeenCalledTimes(1)
    })

    test('a status picked here that the rows do not hold yet: the payment asks first, whatever the rows said', async () => {
      // the rows say it could be taken back (still at Placed); then it is set Delivered from its own pill
      show([summary({ ...unpaid, payIsFinal: false })])
      await pick(status('#0023'), 'Delivered')
      expect(setOrderStep).toHaveBeenCalledTimes(1)
      await pick(payment('#0023'), 'Paid by cash...')
      expect(within(confirm()).getByText('$1,040.50 by cash. This cannot be undone here.')).toBeInTheDocument()
      expect(markOrderPaid).not.toHaveBeenCalled()
    })

    test('one that can be taken back keeps the single press: no dots, no confirm', async () => {
      show([summary({ ...unpaid, payIsFinal: false })])
      await pick(payment('#0023'), 'Paid by cash')
      expect(screen.queryByRole('dialog', { name: /paid/ })).toBeNull()
      expect(markOrderPaid).toHaveBeenCalledExactlyOnceWith({ id: 'o1', paidDay: '2026-12-10', paidVia: 'cash' })
    })
  })

  test('two rows paid one after the other are each paid once, each its own way', async () => {
    show([summary({ ...unpaid }), summary({ id: 'o2', number: 24, ...unpaid })])
    await pick(payment('#0023'), 'Paid by cash')
    await pick(payment('#0024'), 'Paid by Shopify')
    expect(vi.mocked(markOrderPaid).mock.calls.map(([input]) => input)).toEqual([{ id: 'o1', paidDay: '2026-12-10', paidVia: 'cash' }, { id: 'o2', paidDay: '2026-12-10', paidVia: 'shopify' }])
  })
})

describe('Shipped... asks for the tracking first', () => {
  async function open(over: Partial<OrderSummary> = {}) {
    show([summary({ step: 'built', ...over })])
    await pick(status('#0023'), 'Shipped...')
    return screen.getByRole('dialog', { name: 'Order #0023 shipped' })
  }

  test('nothing is saved by the pick itself, and Cancel leaves the order where it was', async () => {
    const dialog = await open()
    expect(setOrderStep).not.toHaveBeenCalled()
    holds(status('#0023'), 'Built')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setOrderStep).not.toHaveBeenCalled()
    expect(addTrackingByHand).not.toHaveBeenCalled()
  })

  test('with tracking: one call adds the shipment (which ships the order itself) and emails the customer when the tick says so; the step is not set a second time', async () => {
    const dialog = await open()
    await userEvent.type(within(dialog).getByLabelText(/^Carrier/), 'UPS')
    await userEvent.type(within(dialog).getByLabelText(/^Tracking number/), '1Z999')
    expect(within(dialog).getByRole('switch', { name: 'Email the customer the tracking' })).toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add tracking' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(addTrackingByHand).toHaveBeenCalledExactlyOnceWith({ orderId: 'o1', carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: '', emailCustomer: true })
    expect(setOrderStep).not.toHaveBeenCalled()
  })

  test('an order not paid yet cannot hold tracking: the dialog says so and offers the step alone', async () => {
    show([summary({ step: 'built', money: 'unpaid', paidDay: null, dueDay: null })])
    await pick(status('#0023'), 'Shipped...')
    const dialog = screen.getByRole('dialog', { name: 'Order #0023 shipped' })
    expect(within(dialog).getByText('This order is not paid yet. Tracking is added once it is paid.')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/^Carrier/)).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Add tracking' })).toBeNull()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark shipped' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(setOrderStep).toHaveBeenCalledExactlyOnceWith({ id: 'o1', step: 'shipped' })
    expect(addTrackingByHand).not.toHaveBeenCalled()
  })

  test('the tick taken off, or an order with no email address: no email is asked for', async () => {
    const dialog = await open({ hasEmail: false })
    const tick = within(dialog).getByRole('switch', { name: 'Email the customer the tracking' })
    expect(tick).not.toBeChecked()
    expect(tick).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText(/^Carrier/), 'UPS')
    await userEvent.type(within(dialog).getByLabelText(/^Tracking number/), '1Z999')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add tracking' }))
    await waitFor(() => expect(addTrackingByHand).toHaveBeenCalledWith(expect.objectContaining({ emailCustomer: false })))
  })

  test('No tracking sets the step alone: no shipment, no email', async () => {
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'No tracking' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'shipped' })
    expect(addTrackingByHand).not.toHaveBeenCalled()
  })

  test('tracking that is refused stays in the dialog with its reason, and the step is not set', async () => {
    vi.mocked(addTrackingByHand).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { trackingUrl: 'The tracking address must start with https://.' } })
    const dialog = await open()
    await userEvent.type(within(dialog).getByLabelText(/^Carrier/), 'UPS')
    await userEvent.type(within(dialog).getByLabelText(/^Tracking number/), '1Z999')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add tracking' }))
    expect(await within(dialog).findByText('Check the marked fields.')).toBeInTheDocument()
    expect(within(dialog).getByText('The tracking address must start with https://.')).toBeInTheDocument()
    expect(setOrderStep).not.toHaveBeenCalled()
  })
})

describe('Ready for pickup... asks whether to email the customer first', () => {
  async function open() {
    show([summary({ delivery: 'pickup', step: 'built' })])
    await pick(status('#0023'), 'Ready for pickup...')
    return screen.getByRole('dialog', { name: 'Order #0023 ready for pickup' })
  }

  test('nothing is saved or sent until the dialog is answered, and Cancel leaves the order where it was', async () => {
    const dialog = await open()
    expect(setOrderStep).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setOrderStep).not.toHaveBeenCalled()
    expect(emailOrder).not.toHaveBeenCalled()
    holds(status('#0023'), 'Built')
  })

  test('the tick is on to start: the step is saved, then the email is sent', async () => {
    const dialog = await open()
    expect(within(dialog).getByRole('switch', { name: 'Email the customer' })).toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'ready_for_pickup' })
    expect(emailOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', kind: 'ready_for_pickup' })
    expect(vi.mocked(setOrderStep).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(emailOrder).mock.invocationCallOrder[0])
    expect(await screen.findByText('Email sent.')).toBeInTheDocument()
  })

  test('unticked, the step is saved and nothing is sent', async () => {
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Email the customer' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'ready_for_pickup' })
    expect(emailOrder).not.toHaveBeenCalled()
  })

  test('a step that is refused stays in the dialog with its reason, and nothing is sent', async () => {
    vi.mocked(setOrderStep).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    expect(await within(dialog).findByText('This order is cancelled.')).toBeInTheDocument()
    expect(emailOrder).not.toHaveBeenCalled()
  })

  test('an email that does not go still leaves the order ready: the dialog closes and says so', async () => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: false, message: 'Email is not set up yet.' })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Ready for pickup. The email did not go: Email is not set up yet.')).toBeInTheDocument()
  })

  test('held on this machine is said as it is', async () => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    expect(await screen.findByText('Held: this machine does not mail that address. It sends in production.')).toBeInTheDocument()
  })
})
