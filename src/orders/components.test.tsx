import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PickableProduct } from '@/catalog/catalog'
import { ToastProvider } from '@/kit/Toast'
import { addOrderItem, cancelOrder, deleteOrder, markOrderPaid, markOrderUnpaid, saveOrderDetails, setItemState, setOrderDueDay, updateOrderItem } from './actions'
import CustomerCard from './CustomerCard'
import ItemsCard from './ItemsCard'
import MoneyCard from './MoneyCard'
import OrderActions from './OrderActions'
import OrderList from './OrderList'
import type { OrderItem, OrderSummary } from './order'
import type { ScheduleRow } from './queries'
import ScheduleList from './ScheduleList'
import { stopWaitingForPayment } from '@/payments/actions'

vi.mock('./actions', () => ({
  createOrder: vi.fn(),
  saveOrderDetails: vi.fn(),
  saveOrderMoney: vi.fn(),
  addOrderItem: vi.fn(),
  updateOrderItem: vi.fn(),
  removeOrderItem: vi.fn(),
  deleteOrder: vi.fn(),
  markOrderPaid: vi.fn(),
  markOrderUnpaid: vi.fn(),
  setOrderDueDay: vi.fn(),
  cancelOrder: vi.fn(),
  setItemState: vi.fn(),
}))
vi.mock('@/payments/actions', () => ({ stopWaitingForPayment: vi.fn() }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

afterEach(() => vi.clearAllMocks())

const summary = (over: Partial<OrderSummary>): OrderSummary => ({
  id: 'o1', number: 23, customerName: 'Sarah K.', status: 'unpaid', group: 'unpaid', itemsLine: 'Chuck, Green', totalCents: 104_050,
  placedDay: '2026-12-08', paidDay: null, dueDay: null, ...over,
})
const item = (over: Partial<OrderItem> = {}): OrderItem => ({
  id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false, state: 'to_build', taskId: null, productId: null, ...over,
})

test('the list groups orders, and a row opens its order, named by its number', () => {
  render(<OrderList rows={[summary({}), summary({ id: 'o2', number: 24, status: 'cancelled', group: 'cancelled', itemsLine: '' })]} today="2026-12-10" />)
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Unpaid', 'Cancelled'])
  expect(screen.getByRole('link', { name: 'Order 23' })).toHaveAttribute('href', '/orders/o1')
  const row = screen.getByRole('link', { name: 'Order 23' }).closest('[role="row"]') as HTMLElement
  expect(within(row).getByText('$1,040.50')).toBeInTheDocument()
  expect(within(row).getByText('Chuck, Green')).toBeInTheDocument()
  expect(within(row).getByText('Dec 8')).toBeInTheDocument()
  expect(screen.getByText('No items yet')).toBeInTheDocument()
})

test('an order whose shipments say shipped or arrived wears a badge; an unpaid or a cancelled one wears none', () => {
  render(
    <OrderList
      rows={[
        summary({ id: 'o1', number: 31, status: 'to_make', group: 'to_make', shipState: 'shipped' }),
        summary({ id: 'o2', number: 32, status: 'to_make', group: 'to_make', shipState: 'delivered' }),
        summary({ id: 'o3', number: 33, status: 'to_make', group: 'to_make', shipState: null }),
        summary({ id: 'o4', number: 34, status: 'cancelled', group: 'cancelled', shipState: 'shipped' }),
      ]}
      today="2026-12-10"
    />,
  )
  const badge = (number: number) => (screen.getByRole('link', { name: `Order ${number}` }).closest('[role="row"]') as HTMLElement).textContent ?? ''
  expect(badge(31)).toContain('Shipped')
  expect(badge(32)).toContain('Arrived')
  expect(badge(33)).not.toMatch(/Shipped|Arrived/)
  expect(badge(34)).not.toMatch(/Shipped|Arrived/)
})

test('a clearing order sits in Unpaid with a Payment clearing badge; a refunded one in its paid group with a Refunded badge; others wear none', () => {
  render(
    <OrderList
      rows={[
        summary({}),
        summary({ id: 'o2', number: 24, status: 'clearing' }),
        summary({ id: 'o3', number: 25, status: 'refunded', group: 'to_make', paidDay: '2026-12-01', dueDay: '2026-12-31' }),
        summary({ id: 'o4', number: 26, status: 'refunded', group: 'delivered', paidDay: '2026-11-01', dueDay: '2026-12-01' }),
        summary({ id: 'o5', number: 27, status: 'to_make', group: 'to_make', paidDay: '2026-12-02', dueDay: '2027-01-01' }),
      ]}
      today="2026-12-10"
    />,
  )
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Unpaid', 'To make', 'Delivered'])
  const row = (n: number) => screen.getByRole('link', { name: `Order ${n}` }).closest('[role="row"]') as HTMLElement
  const groupOf = (n: number) => row(n).closest('[role="rowgroup"]')?.querySelector('h4')?.textContent
  expect(within(row(24)).getByText('Payment clearing')).toBeInTheDocument()
  expect(groupOf(24)).toBe('Unpaid')
  expect(within(row(25)).getByText('Refunded')).toBeInTheDocument()
  expect(groupOf(25)).toBe('To make')
  expect(within(row(26)).getByText('Refunded')).toBeInTheDocument()
  expect(groupOf(26)).toBe('Delivered')
  for (const n of [23, 27]) expect(within(row(n)).queryByText(/Payment clearing|Refunded/)).toBeNull()
})

test('with no orders the list says so', () => {
  render(<OrderList rows={[]} today="2026-12-10" />)
  expect(screen.getByText('No orders yet.')).toBeInTheDocument()
})

const customer = { id: 'o1', customerName: 'Sarah K.', customerEmail: '', delivery: 'pickup' as const, address: '', channel: 'Market' }

test('the customer card says None for what is empty, and keeps a stored channel the list lacks', async () => {
  render(<CustomerCard customer={customer} />)
  expect(screen.getAllByText('None')).toHaveLength(2)
  expect(screen.getByText('Pickup')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  const dialog = screen.getByRole('dialog', { name: 'Customer' })
  expect(within(dialog).getByLabelText('Came from')).toHaveValue('Market')
  expect(within(within(dialog).getByLabelText('Came from')).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Flea', 'Personal', 'Outreach', 'Ads', 'Website', 'Market'])
})

test('a website order\'s customer card shows the phone and the delivery choice the customer picked; any other order shows neither', () => {
  const website = { ...customer, delivery: 'shipping' as const, address: '12 Invented Street\nAustin, TX 78701', channel: 'Website', customerPhone: '512-555-0100', shippingService: 'Standard shipping' }
  const { unmount } = render(<CustomerCard customer={website} />)
  expect(screen.getByText('512-555-0100')).toBeInTheDocument()
  expect(screen.getByText('Standard shipping')).toBeInTheDocument()
  expect(screen.queryByText('Shipping')).not.toBeInTheDocument()
  expect(screen.getByText('Website')).toBeInTheDocument()
  unmount()
  render(<CustomerCard customer={{ ...customer, delivery: 'shipping', customerPhone: null, shippingService: null }} />)
  expect(screen.queryByText('Phone')).not.toBeInTheDocument()
  expect(screen.getByText('Shipping')).toBeInTheDocument()
})

test('editing the customer saves every field, and a failure shows in the dialog', async () => {
  vi.mocked(saveOrderDetails).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { customerEmail: 'Use an email address like name@example.com.' } })
  render(<CustomerCard customer={customer} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  const dialog = screen.getByRole('dialog', { name: 'Customer' })
  await userEvent.type(within(dialog).getByLabelText('Email'), 'sarah@example.com')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Local delivery' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveOrderDetails).toHaveBeenCalledWith({ id: 'o1', customerName: 'Sarah K.', customerEmail: 'sarah@example.com', delivery: 'local_delivery', address: '', channel: 'Market' })
  expect(await within(dialog).findByText('Use an email address like name@example.com.')).toBeInTheDocument()
})

const TODAY = '2026-12-10'
const money = (over: Partial<Parameters<typeof MoneyCard>[0]['order']> = {}) => ({
  id: 'o1', items: [item(), item({ id: 'i2', quantity: 1, unitCents: 6_050 })], shippingCents: 8_000, taxCents: 0,
  paidDay: null, paidVia: null, dueDay: null, cancelled: false, paymentPendingAt: null, stripePaidCents: null, stripePaidAt: null, refundedCents: null, ...over,
})
const paidMoney = (over: Partial<Parameters<typeof MoneyCard>[0]['order']> = {}) => money({ paidDay: '2026-12-05', paidVia: 'transfer', dueDay: '2027-01-04', ...over })

test('the money card adds the lines, shipping and tax', () => {
  render(<MoneyCard order={money()} today={TODAY} />)
  expect(screen.getByText('$960.50')).toBeInTheDocument()
  expect(screen.getByText('$80.00')).toBeInTheDocument()
  expect(screen.getByText('$1,040.50')).toBeInTheDocument()
})

test('an unpaid order offers Mark paid: the day, today unless changed, and how it was paid, one of four ways', async () => {
  vi.mocked(markOrderPaid).mockResolvedValue({ ok: true, data: undefined })
  render(<MoneyCard order={money()} today={TODAY} />)
  expect(screen.queryByText('Paid')).toBeNull()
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
  render(<MoneyCard order={money({ items: [] })} today={TODAY} />)
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark paid' })
  await userEvent.selectOptions(within(dialog).getByLabelText('How'), 'Cash')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
  expect(await within(dialog).findByText('Add an item first.')).toBeInTheDocument()
})

test('a paid order says when and how it was paid and when it is due, and has no Mark paid', () => {
  render(<MoneyCard order={paidMoney()} today={TODAY} />)
  expect(screen.getByText('Paid').nextElementSibling).toHaveTextContent('Dec 5 by transfer')
  expect(screen.getByText('Due').nextElementSibling).toHaveTextContent('Jan 4, 2027')
  expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull()
})

test('the due day is changed in place: a date field on the card, saved with its own button', async () => {
  vi.mocked(setOrderDueDay).mockResolvedValue({ ok: true, data: undefined })
  render(<MoneyCard order={paidMoney()} today={TODAY} />)
  await userEvent.click(screen.getByRole('button', { name: 'Change due day' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  const field = screen.getByLabelText('Due day')
  expect(field).toHaveValue('2027-01-04')
  await userEvent.clear(field)
  await userEvent.type(field, '2027-01-20')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(setOrderDueDay).toHaveBeenCalledWith({ id: 'o1', dueDay: '2027-01-20' })
  expect(await screen.findByRole('button', { name: 'Change due day' })).toBeInTheDocument()
})

test('a refused due day says why beside the field, which stays', async () => {
  vi.mocked(setOrderDueDay).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  render(<MoneyCard order={paidMoney()} today={TODAY} />)
  await userEvent.click(screen.getByRole('button', { name: 'Change due day' }))
  await userEvent.clear(screen.getByLabelText('Due day'))
  await userEvent.type(screen.getByLabelText('Due day'), '2027-01-20')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('This order is cancelled.')).toBeInTheDocument()
  expect(screen.getByLabelText('Due day')).toBeInTheDocument()
})

test('a cancelled order can be neither marked paid nor given another due day', () => {
  const { rerender } = render(<MoneyCard order={money({ cancelled: true })} today={TODAY} />)
  expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull()
  rerender(<MoneyCard order={paidMoney({ cancelled: true })} today={TODAY} />)
  expect(screen.getByText('Due').nextElementSibling).toHaveTextContent('Jan 4, 2027')
  expect(screen.queryByRole('button', { name: 'Change due day' })).toBeNull()
})

test('money Stripe took on an order paid another way, or cancelled, is said in red until it is refunded', () => {
  // Stripe took $1,040.50 on Dec 9 (an instant late in the studio's day) for an order since paid by transfer
  const took = { stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-10T06:30:00Z') }
  const STRAY = 'Stripe took $1,040.50 on Dec 9. Refund it in Stripe.'
  const { rerender } = render(<MoneyCard order={paidMoney(took)} today={TODAY} />)
  expect(screen.getByText(STRAY)).toBeInTheDocument()
  rerender(<MoneyCard order={money({ ...took, cancelled: true })} today={TODAY} />)
  expect(screen.getByText(STRAY)).toBeInTheDocument()
  // part refunded: what Stripe took, and what is left to refund
  rerender(<MoneyCard order={paidMoney({ ...took, refundedCents: 4_050 })} today={TODAY} />)
  expect(screen.getByText('Stripe took $1,040.50 on Dec 9. $1,000.00 is still to refund.')).toBeInTheDocument()
  // refunded in full, or Stripe paid the order itself, or Stripe took nothing: no line
  for (const order of [paidMoney({ ...took, refundedCents: 104_050 }), paidMoney({ ...took, paidVia: 'stripe' }), paidMoney()]) {
    rerender(<MoneyCard order={order} today={TODAY} />)
    expect(screen.queryByText(/^Stripe took/)).toBeNull()
  }
})

test('an order Stripe paid another amount than its total says both, in red', () => {
  // The total is $1,040.50
  const took = { paidVia: 'stripe' as const, stripePaidCents: 100_000, stripePaidAt: new Date('2026-12-10T06:30:00Z') }
  const { rerender } = render(<MoneyCard order={paidMoney(took)} today={TODAY} />)
  expect(screen.getByText("Stripe took $1,000.00. The order's total is $1,040.50.")).toBeInTheDocument()
  rerender(<MoneyCard order={paidMoney({ ...took, stripePaidCents: 104_050 })} today={TODAY} />)
  expect(screen.queryByText(/^Stripe took/)).toBeNull()
})

test('a line is added with its item and price, then the line clears', async () => {
  vi.mocked(addOrderItem).mockResolvedValue({ ok: true, data: { id: 'new' } })
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[]} paid={false} cancelled={false} />)
  await userEvent.type(screen.getByLabelText('Item'), 'Green')
  await userEvent.type(screen.getByLabelText('Price'), '60.50{Enter}')
  expect(addOrderItem).toHaveBeenCalledWith({ orderId: 'o1', title: 'Green', unitCents: 6_050 })
  expect(await screen.findByLabelText('Item')).toHaveValue('')
})

test('a line opens in its dialog, with quantity, price, collection and from stock to change', async () => {
  vi.mocked(updateOrderItem).mockResolvedValue({ ok: true, data: undefined })
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item()]} paid={false} cancelled={false} />)
  expect(screen.getByText('$900')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  await userEvent.selectOptions(within(dialog).getByLabelText('Collection'), 'Warped')
  await userEvent.click(within(dialog).getByRole('switch', { name: 'From stock' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(updateOrderItem).toHaveBeenCalledWith({ id: 'i1', title: 'Chuck', collection: 'Warped', quantity: 2, unitCents: 45_000, fromStock: true })
})

const actions = (paid: boolean, cancelled = false) => <OrderActions orderId="o1" paid={paid} cancelled={cancelled} />
async function menuItems() {
  await userEvent.click(screen.getByRole('button', { name: 'Order actions' }))
  return screen.getAllByRole('menuitem').map((entry) => entry.textContent)
}

test('an unpaid order can be deleted from its menu, after a second press', async () => {
  vi.mocked(deleteOrder).mockResolvedValue({ ok: true, data: undefined })
  render(actions(false))
  expect(await menuItems()).toEqual(['Cancel order', 'Delete order'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete order' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete this order?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  expect(deleteOrder).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good?' }))
  expect(deleteOrder).toHaveBeenCalledWith({ id: 'o1' })
  expect(router.replace).toHaveBeenCalledWith('/orders')
})

test.each([
  ['a bank payment clearing', { clearing: true }],
  ['a Stripe payment that has taken nothing yet (Stop waiting pressed)', { stripeWaiting: true }],
  ['Stripe holding its money', { stripeHolds: true }],
])('an unpaid order with %s offers Cancel order, not Delete', async (_, held) => {
  render(<OrderActions orderId="o1" paid={false} cancelled={false} {...held} />)
  expect(await menuItems()).toEqual(['Cancel order'])
})

test('a paid order offers Not paid after all and Cancel order, never Delete', async () => {
  render(actions(true))
  expect(await menuItems()).toEqual(['Not paid after all', 'Cancel order'])
})

test('Not paid after all asks first: a dialog says what is cleared, and Keep as paid closes it with nothing done', async () => {
  render(actions(true))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Not paid after all' }))
  expect(markOrderUnpaid).not.toHaveBeenCalled()
  const dialog = screen.getByRole('dialog', { name: 'Mark this order not paid?' })
  expect(within(dialog).getByText('The paid day and the due day are cleared. Its build tasks are removed.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Keep as paid' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(markOrderUnpaid).not.toHaveBeenCalled()
})

test('Not paid after all takes two presses in its dialog, and only the second marks the order not paid', async () => {
  vi.mocked(markOrderUnpaid).mockResolvedValue({ ok: true, data: undefined })
  render(actions(true))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Not paid after all' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark this order not paid?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Not paid after all' }))
  expect(markOrderUnpaid).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark not paid?' }))
  expect(markOrderUnpaid).toHaveBeenCalledWith({ id: 'o1' })
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('while Stripe holds the payment, Not paid after all says to refund it in Stripe first, and offers only Keep as paid', async () => {
  render(<OrderActions orderId="o1" paid cancelled={false} stripeHolds />)
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Not paid after all' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark this order not paid?' })
  expect(within(dialog).getByText('Stripe took this payment. Refund it in Stripe first.')).toBeInTheDocument()
  expect(within(dialog).queryByRole('button', { name: 'Not paid after all' })).toBeNull()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Keep as paid' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(markOrderUnpaid).not.toHaveBeenCalled()
})

test('a refused Not paid after all says why in the dialog, which stays; nothing is said in a toast', async () => {
  vi.mocked(markOrderUnpaid).mockResolvedValue({ ok: false, message: 'Work has started. Cancel the order instead.' })
  render(actions(true))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Not paid after all' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark this order not paid?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Not paid after all' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark not paid?' }))
  expect(await within(dialog).findByText('Work has started. Cancel the order instead.')).toBeInTheDocument()
  expect(screen.getAllByText('Work has started. Cancel the order instead.')).toHaveLength(1)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Keep as paid' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(markOrderUnpaid).toHaveBeenCalledTimes(1)
})

test('Cancel order says it is final before the second press, and cancels only on that press', async () => {
  vi.mocked(cancelOrder).mockResolvedValue({ ok: true, data: undefined })
  render(actions(true))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Cancel order' }))
  const dialog = screen.getByRole('dialog', { name: 'Cancel this order?' })
  expect(within(dialog).getByText(/This is final\./)).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }))
  expect(cancelOrder).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel for good?' }))
  expect(cancelOrder).toHaveBeenCalledWith({ id: 'o1' })
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a refused cancel says why in the dialog; Keep order closes it without cancelling', async () => {
  vi.mocked(cancelOrder).mockResolvedValue({ ok: false, message: 'That order is gone.' })
  render(actions(false))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Cancel order' }))
  const dialog = screen.getByRole('dialog', { name: 'Cancel this order?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel for good?' }))
  expect(await within(dialog).findByText('That order is gone.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Keep order' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(cancelOrder).toHaveBeenCalledTimes(1)
})

test('a cancelled order that was never paid can still be deleted; one that was paid has no menu', async () => {
  const { rerender } = render(actions(false, true))
  expect(await menuItems()).toEqual(['Delete order'])
  rerender(actions(true, true))
  expect(screen.queryByRole('button', { name: 'Order actions' })).toBeNull()
})

test('the line dialog says what From stock means for the build task', async () => {
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item()]} paid={false} cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  expect(within(screen.getByRole('dialog', { name: 'Chuck' })).getByText('An item from stock needs no build task.')).toBeInTheDocument()
})

// A line's state on the order's page: seen in the Items card, set in the line's dialog, on a paid order that is not cancelled

const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent)
const stateField = () => within(screen.getByRole('dialog')).queryByLabelText('State')

test('a paid order\'s items say where each stands; an order not paid, or cancelled, has no State column', () => {
  const lines = [item({ state: 'delivered' }), item({ id: 'i2', title: 'Green', state: 'building' })]
  const { rerender } = render(<ItemsCard products={[]} collections={[]} orderId="o1" items={lines} paid cancelled={false} />)
  expect(headers()).toEqual(['Item', 'Collection', 'State', 'Qty', 'Each', 'Total'])
  expect(within(screen.getByRole('button', { name: /Chuck/ }).closest('[role="row"]') as HTMLElement).getByText('Delivered')).toBeInTheDocument()
  expect(within(screen.getByRole('button', { name: /Green/ }).closest('[role="row"]') as HTMLElement).getByText('Building')).toBeInTheDocument()
  rerender(<ItemsCard products={[]} collections={[]} orderId="o1" items={lines} paid={false} cancelled={false} />)
  expect(headers()).toEqual(['Item', 'Collection', 'Qty', 'Each', 'Total'])
  expect(screen.queryByText('Delivered')).toBeNull()
  rerender(<ItemsCard products={[]} collections={[]} orderId="o1" items={lines} paid cancelled />)
  expect(headers()).toEqual(['Item', 'Collection', 'Qty', 'Each', 'Total'])
})

test('the line dialog of a paid order has the state, which saves as it is picked, through setItemState and never with the line', async () => {
  let answer: (result: { ok: true; data: undefined }) => void = () => {}
  vi.mocked(setItemState).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const { rerender } = render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ state: 'delivered' })]} paid cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  const select = within(dialog).getByLabelText('State')
  expect(select).toHaveValue('delivered')
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['To build', 'Building', 'Ready', 'Delivered'])
  expect(within(dialog).getByText('The state saves as you pick it.')).toBeInTheDocument()
  await userEvent.selectOptions(select, 'Ready')
  expect(setItemState).toHaveBeenCalledWith({ id: 'i1', state: 'ready' })
  expect(updateOrderItem).not.toHaveBeenCalled()
  // The pick shows while it saves, and the dialog stays
  expect(select).toHaveValue('ready')
  await act(async () => answer({ ok: true, data: undefined }))
  expect(select).toHaveValue('ready')
  // Once the page's rows come back, it shows what is stored
  rerender(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ state: 'building' })]} paid cancelled={false} />)
  await waitFor(() => expect(within(dialog).getByLabelText('State')).toHaveValue('building'))
  // Save still saves the line alone
  vi.mocked(updateOrderItem).mockResolvedValue({ ok: true, data: undefined })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(updateOrderItem).toHaveBeenCalledWith({ id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false })
  expect(setItemState).toHaveBeenCalledTimes(1)
})

test('a refused state says why in the dialog, and goes back to what it was', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ state: 'delivered' })]} paid cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  await userEvent.selectOptions(within(dialog).getByLabelText('State'), 'Ready')
  expect(await within(dialog).findByText('This order is cancelled.')).toBeInTheDocument()
  expect(within(dialog).getByLabelText('State')).toHaveValue('delivered')
})

test('a line from stock is only ever ready or delivered in its dialog too', async () => {
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ fromStock: true, state: 'ready' })]} paid cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  expect(within(stateField() as HTMLElement).getAllByRole('option').map((o) => o.textContent)).toEqual(['Ready', 'Delivered'])
})

test('a state picked is not an unsaved change: the dialog closes without asking', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: true, data: undefined })
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item()]} paid cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  await userEvent.selectOptions(within(dialog).getByLabelText('State'), 'Building')
  await waitFor(() => expect(setItemState).toHaveBeenCalledWith({ id: 'i1', state: 'building' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each([
  ['not paid', false, false],
  ['cancelled', true, true],
])('the line dialog of an order %s has no state to set', async (_, paid, cancelled) => {
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item()]} paid={paid} cancelled={cancelled} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  expect(screen.getByRole('dialog', { name: 'Chuck' })).toBeInTheDocument()
  expect(stateField()).toBeNull()
})

test('a refused state that is still saving holds the dialog open: Escape and the buttons wait, and the refusal shows in it', async () => {
  let answer!: (result: { ok: false; message: string }) => void
  vi.mocked(setItemState).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ state: 'delivered' })]} paid cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  await userEvent.selectOptions(within(dialog).getByLabelText('State'), 'Ready')
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Chuck' })).toBeInTheDocument()
  for (const name of ['Cancel', 'Save']) expect(within(dialog).getByRole('button', { name })).toBeDisabled()
  await act(async () => answer({ ok: false, message: 'This order is cancelled.' }))
  expect(within(screen.getByRole('dialog', { name: 'Chuck' })).getByText('This order is cancelled.')).toBeInTheDocument()
  // Settled, it closes as before
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

// Lines picked from the products

const variant = (id: string, optionValues: string[], priceCents: number, forSale = true) => ({ id, optionValues, priceCents, forSale })
const chuck: PickableProduct = {
  id: 'p1', title: 'The Chuck', collectionTitle: 'Tiled', onWebsite: true, leadPhoto: { url: 'https://x.test/chuck.jpg', alt: '' },
  variants: [variant('v1', ['Yellow'], 45_000), variant('v2', ['Green'], 46_000, false)],
}
const holly: PickableProduct = { id: 'p2', title: 'The Holly', collectionTitle: null, onWebsite: false, leadPhoto: null, variants: [variant('v3', [], 30_000, false)] }

async function openPicker(products: PickableProduct[] = [chuck, holly]) {
  render(<ItemsCard products={products} collections={[]} orderId="o1" items={[]} paid={false} cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'From products' }))
  return screen.getByRole('dialog', { name: 'Add from products' })
}

test('From products: the tiles say each product\'s collection, prices, and that it is off the website or not for sale; a search narrows them', async () => {
  const dialog = await openPicker()
  const tiles = within(within(dialog).getByRole('group', { name: 'Products' })).getAllByRole('button')
  expect(tiles.map((tile) => tile.textContent)).toEqual(['The ChuckTiled · $450 to $460', 'The Holly$300 · Off the website · Not for sale'])
  await userEvent.type(within(dialog).getByLabelText('Search products'), 'tiled')
  expect(within(within(dialog).getByRole('group', { name: 'Products' })).getAllByRole('button').map((tile) => tile.textContent)).toEqual(['The ChuckTiled · $450 to $460'])
})

test('a product with one variant is added by the primary, which sends only the order and the variant, and the dialog closes', async () => {
  vi.mocked(addOrderItem).mockResolvedValue({ ok: true, data: { id: 'new' } })
  const dialog = await openPicker()
  expect(within(dialog).getByRole('button', { name: 'Add to order' })).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('button', { name: /The Holly/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add to order' }))
  expect(addOrderItem).toHaveBeenCalledWith({ orderId: 'o1', variantId: 'v3' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a product with several shows its variants as a list, each with its price and a quiet Not for sale; one pressed is added; Back returns', async () => {
  vi.mocked(addOrderItem).mockResolvedValue({ ok: true, data: { id: 'new' } })
  const dialog = await openPicker()
  await userEvent.click(within(dialog).getByRole('button', { name: /The Chuck/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Choose one' }))
  expect(within(dialog).getByText('Pick one to add it.')).toBeInTheDocument()
  const green = within(dialog).getByRole('button', { name: 'Green' }).closest('[role="row"]') as HTMLElement
  expect(within(green).getByText('Not for sale')).toBeInTheDocument()
  expect(within(green).getByText('$460')).toBeInTheDocument()
  expect(within(within(dialog).getByRole('button', { name: 'Yellow' }).closest('[role="row"]') as HTMLElement).queryByText('Not for sale')).toBeNull()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
  expect(within(dialog).getByRole('group', { name: 'Products' })).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Choose one' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Green' }))
  expect(addOrderItem).toHaveBeenCalledWith({ orderId: 'o1', variantId: 'v2' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a pick the search hides is no pick: the primary cannot add it, and clearing the search does not bring it back', async () => {
  const dialog = await openPicker()
  await userEvent.click(within(dialog).getByRole('button', { name: /The Holly/ }))
  expect(within(dialog).getByRole('button', { name: 'Add to order' })).toBeEnabled()
  await userEvent.type(within(dialog).getByLabelText('Search products'), 'chuck')
  expect(within(dialog).getByRole('button', { name: /The Chuck/ })).toHaveAttribute('aria-pressed', 'false')
  expect(within(dialog).getByRole('button', { name: 'Add to order' })).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add to order' }))
  await userEvent.clear(within(dialog).getByLabelText('Search products'))
  expect(within(dialog).getByRole('button', { name: /The Holly/ })).toHaveAttribute('aria-pressed', 'false')
  expect(within(dialog).getByRole('button', { name: 'Add to order' })).toBeDisabled()
  expect(addOrderItem).not.toHaveBeenCalled()
})

test('while a picked line saves the dialog is held open, Cancel waits, and a refusal shows in it', async () => {
  let answer!: (result: { ok: false; message: string }) => void
  vi.mocked(addOrderItem).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const dialog = await openPicker()
  await userEvent.click(within(dialog).getByRole('button', { name: /The Holly/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add to order' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Add from products' })).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await act(async () => answer({ ok: false, message: 'That product is gone.' }))
  expect(within(screen.getByRole('dialog', { name: 'Add from products' })).getByText('That product is gone.')).toBeInTheDocument()
})

test('with no products the picker says where to add them', async () => {
  const dialog = await openPicker([])
  expect(within(dialog).getByText('No products yet.')).toBeInTheDocument()
})

test('a line picked from a product links to it, in its row and in its dialog; a typed line does not', async () => {
  render(<ItemsCard products={[]} collections={[]} orderId="o1" items={[item({ productId: 'p1' }), item({ id: 'i2', title: 'Green' })]} paid={false} cancelled={false} />)
  const links = screen.getAllByRole('link', { name: 'Product' })
  expect(links).toHaveLength(1)
  expect(links[0]).toHaveAttribute('href', '/products/p1')
  expect(links[0].closest('[role="row"]')).toBe(screen.getByRole('button', { name: /Chuck/ }).closest('[role="row"]'))
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  expect(within(screen.getByRole('dialog', { name: 'Chuck' })).getByRole('link', { name: 'Open the product' })).toHaveAttribute('href', '/products/p1')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: /Green/ }))
  expect(within(screen.getByRole('dialog', { name: 'Green' })).queryByRole('link')).toBeNull()
})

test("a line's collection offers the catalog's titles first, then the studio's names they lack, then the one stored", async () => {
  render(<ItemsCard products={[]} collections={['Warped', 'Mateo']} orderId="o1" items={[item({ collection: 'Old shelves' })]} paid={false} cancelled={false} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const select = within(screen.getByRole('dialog', { name: 'Chuck' })).getByLabelText('Collection')
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Warped', 'Mateo', 'Tiled', 'Posé', 'Blob', 'Lighting', 'Custom', 'Old shelves'])
  expect(select).toHaveValue('Old shelves')
})
test('an order Stripe paid says so: Paid <day> by Stripe; what it refunded says Refunded <amount>', () => {
  const took = { paidVia: 'stripe' as const, stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-05T18:00:00Z') }
  const { rerender } = render(<MoneyCard order={paidMoney(took)} today={TODAY} />)
  expect(screen.getByText('Paid').nextElementSibling).toHaveTextContent('Dec 5 by Stripe')
  expect(screen.queryByText('Refunded')).toBeNull()
  rerender(<MoneyCard order={paidMoney({ ...took, refundedCents: 4_050 })} today={TODAY} />)
  expect(screen.getByText('Refunded').nextElementSibling).toHaveTextContent('$40.50')
  rerender(<MoneyCard order={paidMoney({ ...took, refundedCents: 104_050 })} today={TODAY} />)
  expect(screen.getByText('Refunded').nextElementSibling).toHaveTextContent('$1,040.50')
  // a refund of a stray payment on an order paid another way is the stray line's, not this
  rerender(<MoneyCard order={paidMoney({ ...took, paidVia: 'transfer', refundedCents: 4_050 })} today={TODAY} />)
  expect(screen.queryByText('Refunded')).toBeNull()
})

test('on a clearing order Mark paid asks first; only once that is answered is the day and how asked for', async () => {
  vi.mocked(markOrderPaid).mockResolvedValue({ ok: true, data: undefined })
  render(<MoneyCard order={money({ paymentPendingAt: new Date('2026-12-08T18:00:00Z') })} today={TODAY} />)
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  const asking = screen.getByRole('dialog', { name: 'Mark paid' })
  expect(within(asking).getByText('A bank payment is clearing. Mark it paid anyway?')).toBeInTheDocument()
  expect(within(asking).queryByLabelText('How')).toBeNull()
  // Keep waiting closes it, nothing done
  await userEvent.click(within(asking).getByRole('button', { name: 'Keep waiting' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark paid anyway' }))
  const dialog = screen.getByRole('dialog', { name: 'Mark paid' })
  await userEvent.selectOptions(within(dialog).getByLabelText('How'), 'Transfer')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark paid' }))
  expect(markOrderPaid).toHaveBeenCalledTimes(1)
  expect(markOrderPaid).toHaveBeenCalledWith({ id: 'o1', paidDay: TODAY, paidVia: 'transfer' })
})

test('on a clearing order a quiet Stop waiting asks first; Keep waiting does nothing, Stop waiting stops it', async () => {
  vi.mocked(stopWaitingForPayment).mockResolvedValue({ ok: true, data: undefined })
  render(<MoneyCard order={money({ paymentPendingAt: new Date('2026-12-08T18:00:00Z') })} today={TODAY} />)
  // One primary on the card: Mark paid
  expect(screen.getByRole('button', { name: 'Stop waiting' })).not.toHaveClass('bg-squarage-green')
  expect(screen.getByRole('button', { name: 'Mark paid' })).toHaveClass('bg-squarage-green')
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  const asking = screen.getByRole('dialog', { name: 'Stop waiting' })
  expect(within(asking).getByText('Stop waiting for this bank payment? If it arrives later, the order is still marked paid.')).toBeInTheDocument()
  await userEvent.click(within(asking).getByRole('button', { name: 'Keep waiting' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(stopWaitingForPayment).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Stop waiting' })).getByRole('button', { name: 'Stop waiting' }))
  expect(stopWaitingForPayment).toHaveBeenCalledWith({ id: 'o1' })
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a refused Stop waiting says why in its dialog', async () => {
  vi.mocked(stopWaitingForPayment).mockResolvedValue({ ok: false, message: 'That order is gone.' })
  render(<MoneyCard order={money({ paymentPendingAt: new Date('2026-12-08T18:00:00Z') })} today={TODAY} />)
  await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
  const asking = screen.getByRole('dialog', { name: 'Stop waiting' })
  await userEvent.click(within(asking).getByRole('button', { name: 'Stop waiting' }))
  expect(await within(asking).findByText('That order is gone.')).toBeInTheDocument()
})

test('an order not clearing goes straight to the day and how', async () => {
  render(<MoneyCard order={money()} today={TODAY} />)
  expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mark paid' }))
  expect(within(screen.getByRole('dialog')).getByLabelText('How')).toBeInTheDocument()
  expect(screen.queryByText(/A bank payment is clearing/)).toBeNull()
})

test("marked paid by hand while a bank payment cleared, the bank payment's later success is flagged as a stray payment", () => {
  // The row as the webhook's paid_by_hand path leaves it: paid by transfer, Stripe's payment recorded, clearing over
  const order = paidMoney({ paidVia: 'transfer', paymentPendingAt: null, stripePaidCents: 104_050, stripePaidAt: new Date('2026-12-09T18:00:00Z') })
  render(<MoneyCard order={order} today={TODAY} />)
  expect(screen.getByText('Paid').nextElementSibling).toHaveTextContent('Dec 5 by transfer')
  expect(screen.getByText('Stripe took $1,040.50 on Dec 9. Refund it in Stripe.')).toBeInTheDocument()
  expect(screen.queryByText('Refunded')).toBeNull()
})

// The Schedule

const scheduled = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  itemId: 'i1', orderId: 'o1', orderNumber: 23, customerName: 'Sarah K.', title: 'Mateo chair', quantity: 4, fromStock: false, state: 'to_build',
  paidDay: '2026-12-05', dueDay: '2027-01-04', refunded: false, ...over,
})
const schedule = (toMake: ScheduleRow[], delivered: ScheduleRow[] = []) => (
  <ToastProvider>
    <ScheduleList toMake={toMake} delivered={delivered} today={TODAY} />
  </ToastProvider>
)
const rowOf = (text: string) => screen.getByText(text).closest('[role="row"]') as HTMLElement

test('the schedule groups To make and Delivered; a row says whose, what and how many, bought on and due on, and opens the order', () => {
  render(schedule([scheduled(), scheduled({ itemId: 'i2', orderId: 'o2', customerName: 'Ana R.', title: 'Chuck', quantity: 1 })], [scheduled({ itemId: 'i3', orderId: 'o3', customerName: 'Tom B.', title: 'Green', quantity: 1, state: 'delivered' })]))
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['To make', 'Delivered'])
  expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Customer', 'Item', 'Bought', 'Due', ''])
  expect(screen.getByRole('link', { name: 'Sarah K.' })).toHaveAttribute('href', '/orders/o1')
  const row = rowOf('Sarah K.')
  expect(within(row).getByText('4 × Mateo chair')).toBeInTheDocument()
  expect(within(row).getByText('Dec 5')).toBeInTheDocument()
  expect(within(row).getByText('Jan 4, 2027')).toBeInTheDocument()
  expect(within(row).queryByText('From stock')).toBeNull()
  expect(within(rowOf('Ana R.')).getByText('Chuck')).toBeInTheDocument()
  expect(within(rowOf('Tom B.')).getByLabelText('State of Green, order 23')).toHaveValue('delivered')
})

test('a line from stock wears a quiet From stock pill, and is only ever ready or delivered', () => {
  render(schedule([scheduled({ fromStock: true, state: 'ready' })]))
  const row = rowOf('Sarah K.')
  expect(within(row).getByText('From stock')).toBeInTheDocument()
  expect(within(within(row).getByLabelText('State of 4 × Mateo chair, order 23')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Ready', 'Delivered'])
})

test('a line of an order Stripe refunded in full stays on the schedule, with a Refunded pill; its state still sets', () => {
  render(schedule([scheduled({ refunded: true }), scheduled({ itemId: 'i2', orderId: 'o2', orderNumber: 24, customerName: 'Ana R.' })]))
  expect(within(rowOf('Sarah K.')).getByText('Refunded')).toBeInTheDocument()
  expect(within(rowOf('Sarah K.')).getByLabelText('State of 4 × Mateo chair, order 23')).toBeEnabled()
  expect(within(rowOf('Ana R.')).queryByText('Refunded')).toBeNull()
})

test('the due day is in the overdue colour only when it is past and the line is not ready yet', () => {
  render(schedule([
    scheduled({ customerName: 'Late', dueDay: '2026-12-01' }),
    scheduled({ itemId: 'i2', customerName: 'Late but ready', dueDay: '2026-12-02', state: 'ready' }),
    scheduled({ itemId: 'i3', customerName: 'Due today', dueDay: TODAY, state: 'building' }),
  ]))
  expect(within(rowOf('Late')).getByText('Dec 1').className).toContain('text-squarage-red')
  expect(within(rowOf('Late but ready')).getByText('Dec 2').className).not.toContain('text-squarage-red')
  expect(within(rowOf('Due today')).getByText('Today').className).not.toContain('text-squarage-red')
})

test('the state is a select in the row that saves as it is picked, and shows the pick at once', async () => {
  let answer: (result: { ok: true; data: undefined }) => void = () => {}
  vi.mocked(setItemState).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  render(schedule([scheduled()]))
  const select = screen.getByLabelText('State of 4 × Mateo chair, order 23')
  expect(select).toHaveValue('to_build')
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['To build', 'Building', 'Ready', 'Delivered'])
  await userEvent.selectOptions(select, 'Ready')
  expect(setItemState).toHaveBeenCalledWith({ id: 'i1', state: 'ready' })
  expect(select).toHaveValue('ready')
  answer({ ok: true, data: undefined })
  // it stays as picked until the page's rows come back
  await waitFor(() => expect(select).toHaveValue('ready'))
})

test('once the rows come back, the row shows what is stored, not what was picked', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: true, data: undefined })
  const { rerender } = render(schedule([scheduled()]))
  await userEvent.selectOptions(screen.getByLabelText('State of 4 × Mateo chair, order 23'), 'Ready')
  // the write landed, and someone else has since set it building: the fresh rows say so
  rerender(schedule([scheduled({ state: 'building' })]))
  await waitFor(() => expect(screen.getByLabelText('State of 4 × Mateo chair, order 23')).toHaveValue('building'))
})

test('a refused state goes back to what it was, and says why', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  render(schedule([scheduled()]))
  const select = screen.getByLabelText('State of 4 × Mateo chair, order 23')
  await userEvent.selectOptions(select, 'Building')
  expect(await screen.findByText('This order is cancelled.')).toBeInTheDocument()
  expect(select).toHaveValue('to_build')
})

// Two saves of one row in flight: the row shows the later pick until that one answers, whatever the earlier one says
test.each([
  ['saved', { ok: true, data: undefined } as const, null],
  ['refused', { ok: false, message: 'That did not save. Try again.' } as const, 'That did not save. Try again.'],
])('picked twice quickly, the row keeps the second pick when the first is %s', async (_, first, said) => {
  const answers: ((result: { ok: true; data: undefined } | { ok: false; message: string }) => void)[] = []
  vi.mocked(setItemState).mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
  render(schedule([scheduled()]))
  const select = screen.getByLabelText('State of 4 × Mateo chair, order 23')
  await userEvent.selectOptions(select, 'Building')
  await userEvent.selectOptions(select, 'Ready')
  expect(select).toHaveValue('ready')
  await act(async () => answers[0](first))
  if (said) expect(await screen.findByText(said)).toBeInTheDocument()
  expect(select).toHaveValue('ready')
  await act(async () => answers[1]({ ok: true, data: undefined }))
  expect(select).toHaveValue('ready')
})

test('the same item on two orders: each state select is named for its own order', () => {
  render(schedule([scheduled({ title: 'Chuck', quantity: 1 }), scheduled({ itemId: 'i2', orderId: 'o2', orderNumber: 24, customerName: 'Ana R.', title: 'Chuck', quantity: 1, state: 'building' })]))
  expect(screen.getByLabelText('State of Chuck, order 23')).toHaveValue('to_build')
  expect(screen.getByLabelText('State of Chuck, order 24')).toHaveValue('building')
})

test('an empty schedule says so', () => {
  render(schedule([]))
  expect(screen.getByText('Nothing to make.')).toBeInTheDocument()
})
