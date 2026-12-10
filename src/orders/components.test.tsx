import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addOrderItem, deleteOrder, saveOrderDetails, updateOrderItem } from './actions'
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

test('the money card adds the lines, shipping and tax', () => {
  render(<MoneyCard order={{ id: 'o1', items: [item(), item({ id: 'i2', quantity: 1, unitCents: 6_050 })], shippingCents: 8_000, taxCents: 0 }} />)
  expect(screen.getByText('$960.50')).toBeInTheDocument()
  expect(screen.getByText('$80.00')).toBeInTheDocument()
  expect(screen.getByText('$1,040.50')).toBeInTheDocument()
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

test('an unpaid order can be deleted from its menu, after a second press; a paid one has no menu', async () => {
  vi.mocked(deleteOrder).mockResolvedValue({ ok: true, data: undefined })
  const { rerender } = render(<OrderActions orderId="o1" paid={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'Order actions' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete order' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete this order?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  expect(deleteOrder).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good?' }))
  expect(deleteOrder).toHaveBeenCalledWith({ id: 'o1' })
  expect(router.replace).toHaveBeenCalledWith('/orders')
  rerender(<OrderActions orderId="o1" paid />)
  expect(screen.queryByRole('button', { name: 'Order actions' })).toBeNull()
})
