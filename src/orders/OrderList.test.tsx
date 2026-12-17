import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addTrackingByHand } from '@/shipping/shipActions'
import { setOrderStep } from './actions'
import { emailOrder } from './emailActions'
import type { ListTab } from './list'
import type { OrderSummary } from './order'
import OrderList from './OrderList'

vi.mock('./actions', () => ({ setOrderStep: vi.fn() }))
vi.mock('./emailActions', () => ({ emailOrder: vi.fn() }))
vi.mock('@/shipping/shipActions', () => ({ addTrackingByHand: vi.fn() }))

const OK = { ok: true as const, data: undefined }
beforeEach(() => {
  vi.mocked(setOrderStep).mockReset().mockResolvedValue(OK)
  vi.mocked(addTrackingByHand).mockReset().mockResolvedValue(OK)
  vi.mocked(emailOrder).mockReset().mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
})

const summary = (over: Partial<OrderSummary> = {}): OrderSummary => ({
  id: 'o1', number: 23, customerName: 'Sarah K.', delivery: 'shipping', step: 'placed', stepDays: {}, money: 'paid', cancelled: false, hasEmail: true,
  itemsLine: 'Chuck, Green', totalCents: 104_050, placedDay: '2026-12-01', paidDay: '2026-12-02', dueDay: '2026-12-19', ...over,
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
const status = (number: string) => screen.getByLabelText(`Status of order ${number}`) as HTMLSelectElement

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
  // handed over and cancelled orders are on their own tabs
  expect(screen.queryByRole('link', { name: 'Order #0025' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Order #0026' })).toBeNull()
})

test('money that needs a look is a pill beside the step: Unpaid, Payment clearing, Refunded; an unpaid order sits in its step\'s group like any other', () => {
  show([
    summary({ id: 'o1', number: 1, step: 'in_production', ...unpaid }),
    summary({ id: 'o2', number: 2, ...unpaid, money: 'clearing' }),
    summary({ id: 'o3', number: 3, step: 'built', money: 'refunded' }),
    summary({ id: 'o4', number: 4 }),
  ])
  expect(within(rowOf('#0001')).getByText('Unpaid')).toBeInTheDocument()
  expect(groupOf('#0001')).toBe('In production')
  expect(within(rowOf('#0002')).getByText('Payment clearing')).toBeInTheDocument()
  expect(within(rowOf('#0003')).getByText('Refunded')).toBeInTheDocument()
  expect(within(rowOf('#0004')).queryByText(/Unpaid|Payment clearing|Refunded/)).toBeNull()
})

test('each tab shows its own orders, and says so when it has none', () => {
  const rows = [summary({}), summary({ id: 'o2', number: 24, ...unpaid }), summary({ id: 'o3', number: 25, step: 'delivered' }), summary({ id: 'o4', number: 26, cancelled: true })]
  const numbers = () => screen.getAllByRole('link').map((link) => link.textContent?.trim())
  const { unmount } = show(rows, 'unpaid')
  expect(numbers()).toEqual(['Order #0024'])
  unmount()
  const done = show(rows, 'done')
  expect(numbers()).toEqual(['Order #0025'])
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Done'])
  done.unmount()
  const cancelled = show(rows, 'cancelled')
  expect(numbers()).toEqual(['Order #0026'])
  // a cancelled order has no step to set
  expect(screen.queryByRole('combobox')).toBeNull()
  cancelled.unmount()
  for (const [tab, words] of [['open', 'No open orders.'], ['unpaid', 'No unpaid orders.'], ['done', 'No orders done yet.'], ['cancelled', 'No cancelled orders.']] as const) {
    const empty = show([], tab)
    expect(screen.getByText(words)).toBeInTheDocument()
    empty.unmount()
  }
})

test('a row\'s status offers its delivery\'s own steps, and one pick saves it', async () => {
  show([
    summary({}),
    summary({ id: 'o2', number: 24, delivery: 'pickup', step: 'built', hasEmail: false }),
    summary({ id: 'o3', number: 25, delivery: 'local_delivery' }),
    summary({ id: 'o4', number: 26, delivery: 'pickup', step: 'built' }),
  ])
  const labels = (number: string) => Array.from(status(number).options).map((option) => option.textContent)
  expect(labels('#0023')).toEqual(['Placed', 'In production', 'Built', 'Shipped...', 'Delivered'])
  // a pickup with no email address is asked nothing at Ready for pickup; one with an address is
  expect(labels('#0024')).toEqual(['Placed', 'In production', 'Built', 'Ready for pickup', 'Picked up'])
  expect(labels('#0026')).toEqual(['Placed', 'In production', 'Built', 'Ready for pickup...', 'Picked up'])
  expect(labels('#0025')).toEqual(['Placed', 'In production', 'Built', 'Delivered'])
  expect(status('#0024')).toHaveValue('built')

  await userEvent.selectOptions(status('#0024'), 'Ready for pickup')
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o2', step: 'ready_for_pickup' })
  expect(status('#0024')).toHaveValue('ready_for_pickup')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(emailOrder).not.toHaveBeenCalled()
  // the step it already has is not saved again
  await userEvent.selectOptions(status('#0023'), 'Placed')
  expect(setOrderStep).toHaveBeenCalledTimes(1)
})

test('a pick that does not save goes back to what is stored, and says why', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  show([summary({})])
  await userEvent.selectOptions(status('#0023'), 'Built')
  expect(await screen.findByText('This order is cancelled.')).toBeInTheDocument()
  expect(status('#0023')).toHaveValue('placed')
})

test('a saved pick shows until the page\'s rows come back, then the stored step shows', async () => {
  const rows = [summary({})]
  const { rerender } = show(rows)
  await userEvent.selectOptions(status('#0023'), 'In production')
  await waitFor(() => expect(setOrderStep).toHaveBeenCalled())
  expect(status('#0023')).toHaveValue('in_production')
  // fresh rows: what the database holds wins (a build to-do may have moved it on meanwhile)
  rerender(
    <ToastProvider>
      <OrderList rows={[summary({ step: 'built' })]} tab="open" today="2026-12-10" />
    </ToastProvider>,
  )
  expect(status('#0023')).toHaveValue('built')
})

describe('Shipped... asks for the tracking first', () => {
  async function open(over: Partial<OrderSummary> = {}) {
    show([summary({ step: 'built', ...over })])
    await userEvent.selectOptions(status('#0023'), 'Shipped...')
    return screen.getByRole('dialog', { name: 'Order #0023 shipped' })
  }

  test('nothing is saved by the pick itself, and Cancel leaves the order where it was', async () => {
    const dialog = await open()
    expect(setOrderStep).not.toHaveBeenCalled()
    expect(status('#0023')).toHaveValue('built')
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
    await userEvent.selectOptions(status('#0023'), 'Shipped...')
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
    await userEvent.selectOptions(status('#0023'), 'Ready for pickup...')
    return screen.getByRole('dialog', { name: 'Order #0023 ready for pickup' })
  }

  test('nothing is saved or sent until the dialog is answered, and Cancel leaves the order where it was', async () => {
    const dialog = await open()
    expect(setOrderStep).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(setOrderStep).not.toHaveBeenCalled()
    expect(emailOrder).not.toHaveBeenCalled()
    expect(status('#0023')).toHaveValue('built')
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
    vi.mocked(emailOrder).mockResolvedValue({ ok: false, message: 'Email is not set up on this machine.' })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Ready for pickup. The email did not go: Email is not set up on this machine.')).toBeInTheDocument()
  })

  test('held on this machine is said as it is', async () => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
    const dialog = await open()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
    expect(await screen.findByText('Held: this machine does not mail that address. It sends in production.')).toBeInTheDocument()
  })
})
