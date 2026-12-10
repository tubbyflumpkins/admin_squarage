import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addOrderItem, cancelOrder, deleteOrder, markOrderPaid, markOrderUnpaid, saveOrderDetails, setOrderDueDay, updateOrderItem } from './actions'
import CustomerCard from './CustomerCard'
import ItemsCard from './ItemsCard'
import MoneyCard from './MoneyCard'
import OrderActions from './OrderActions'
import OrderList from './OrderList'
import type { OrderItem, OrderSummary } from './order'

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
}))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

afterEach(() => vi.clearAllMocks())

const summary = (over: Partial<OrderSummary>): OrderSummary => ({
  id: 'o1', number: 23, customerName: 'Sarah K.', status: 'unpaid', itemsLine: 'Chuck, Green', totalCents: 104_050,
  placedDay: '2026-12-08', paidDay: null, dueDay: null, ...over,
})
const item = (over: Partial<OrderItem> = {}): OrderItem => ({
  id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 2, unitCents: 45_000, fromStock: false, state: 'to_build', taskId: null, ...over,
})

test('the list groups orders, and a row opens its order, named by its number', () => {
  render(<OrderList rows={[summary({}), summary({ id: 'o2', number: 24, status: 'cancelled', itemsLine: '' })]} today="2026-12-10" />)
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Unpaid', 'Cancelled'])
  expect(screen.getByRole('link', { name: 'Order 23' })).toHaveAttribute('href', '/orders/o1')
  const row = screen.getByRole('link', { name: 'Order 23' }).closest('[role="row"]') as HTMLElement
  expect(within(row).getByText('$1,040.50')).toBeInTheDocument()
  expect(within(row).getByText('Chuck, Green')).toBeInTheDocument()
  expect(within(row).getByText('Dec 8')).toBeInTheDocument()
  expect(screen.getByText('No items yet')).toBeInTheDocument()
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
  paidDay: null, paidVia: null, dueDay: null, cancelled: false, ...over,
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

test('a line is added with its item and price, then the line clears', async () => {
  vi.mocked(addOrderItem).mockResolvedValue({ ok: true, data: { id: 'new' } })
  render(<ItemsCard orderId="o1" items={[]} />)
  await userEvent.type(screen.getByLabelText('Item'), 'Green')
  await userEvent.type(screen.getByLabelText('Price'), '60.50{Enter}')
  expect(addOrderItem).toHaveBeenCalledWith({ orderId: 'o1', title: 'Green', unitCents: 6_050 })
  expect(await screen.findByLabelText('Item')).toHaveValue('')
})

test('a line opens in its dialog, with quantity, price, collection and from stock to change', async () => {
  vi.mocked(updateOrderItem).mockResolvedValue({ ok: true, data: undefined })
  render(<ItemsCard orderId="o1" items={[item()]} />)
  expect(screen.getByText('$900')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  const dialog = screen.getByRole('dialog', { name: 'Chuck' })
  await userEvent.selectOptions(within(dialog).getByLabelText('Collection'), 'Warped')
  await userEvent.click(within(dialog).getByRole('switch', { name: 'From stock' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(updateOrderItem).toHaveBeenCalledWith({ id: 'i1', title: 'Chuck', collection: 'Warped', quantity: 2, unitCents: 45_000, fromStock: true })
})

const actions = (paid: boolean, cancelled = false) => (
  <ToastProvider>
    <OrderActions orderId="o1" paid={paid} cancelled={cancelled} />
  </ToastProvider>
)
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

test('a paid order offers Not paid after all and Cancel order, never Delete; a refusal shows as a toast', async () => {
  vi.mocked(markOrderUnpaid).mockResolvedValue({ ok: false, message: 'Work has started. Cancel the order instead.' })
  render(actions(true))
  expect(await menuItems()).toEqual(['Not paid after all', 'Cancel order'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Not paid after all' }))
  expect(markOrderUnpaid).toHaveBeenCalledWith({ id: 'o1' })
  expect(await screen.findByText('Work has started. Cancel the order instead.')).toBeInTheDocument()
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
  render(<ItemsCard orderId="o1" items={[item()]} />)
  await userEvent.click(screen.getByRole('button', { name: /Chuck/ }))
  expect(within(screen.getByRole('dialog', { name: 'Chuck' })).getByText('An item from stock needs no build task.')).toBeInTheDocument()
})
