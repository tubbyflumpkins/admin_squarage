import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { cancelOrder, deleteOrder, markOrderUnpaid, setItemState } from './actions'
import OrderActions from './OrderActions'
import type { ScheduleRow } from './queries'
import ScheduleList from './ScheduleList'

vi.mock('./actions', () => ({ deleteOrder: vi.fn(), markOrderUnpaid: vi.fn(), cancelOrder: vi.fn(), setItemState: vi.fn() }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

afterEach(() => vi.clearAllMocks())

const TODAY = '2026-12-10'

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

test('an order cancelled with a label: the answer is said in a dialog that stays until it is closed, also once the page has drawn the order as cancelled and the menu is gone', async () => {
  vi.mocked(cancelOrder).mockResolvedValue({ ok: true, data: { note: 'This order has a label. Void it if it will not ship.' } })
  const { rerender } = render(actions(true))
  await menuItems()
  await userEvent.click(screen.getByRole('menuitem', { name: 'Cancel order' }))
  const asking = screen.getByRole('dialog', { name: 'Cancel this order?' })
  await userEvent.click(within(asking).getByRole('button', { name: 'Cancel order' }))
  await userEvent.click(within(asking).getByRole('button', { name: 'Cancel for good?' }))
  const said = await screen.findByRole('dialog', { name: 'Order cancelled' })
  expect(within(said).getByText('This order has a label. Void it if it will not ship.')).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Cancel this order?' })).toBeNull()
  // The page comes back with the order cancelled: a paid cancelled order has no menu, and the words are still there
  rerender(<OrderActions orderId="o1" paid cancelled />)
  expect(screen.queryByRole('button', { name: 'Order actions' })).toBeNull()
  expect(within(screen.getByRole('dialog', { name: 'Order cancelled' })).getByText('This order has a label. Void it if it will not ship.')).toBeInTheDocument()
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Order cancelled' })).getByRole('button', { name: 'Close' }))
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
  expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Customer', 'Item', 'Bought', 'Build by', ''])
  expect(screen.getByRole('link', { name: 'Sarah K.' })).toHaveAttribute('href', '/orders/o1')
  const row = rowOf('Sarah K.')
  expect(within(row).getByText('4 × Mateo chair')).toBeInTheDocument()
  expect(within(row).getByText('Dec 5')).toBeInTheDocument()
  expect(within(row).getByText('Jan 4, 2027')).toBeInTheDocument()
  expect(within(row).queryByText('From stock')).toBeNull()
  expect(within(rowOf('Ana R.')).getByText('Chuck')).toBeInTheDocument()
  // delivered is the order's step, never picked here: the line says it in words
  expect(within(rowOf('Tom B.')).getByText('Delivered')).toBeInTheDocument()
  expect(within(rowOf('Tom B.')).queryByRole('combobox')).toBeNull()
})

test('a line from stock wears a quiet From stock pill and says Ready: there is nothing to build, so nothing to pick', () => {
  render(schedule([scheduled({ fromStock: true, state: 'ready' })]))
  const row = rowOf('Sarah K.')
  expect(within(row).getByText('From stock')).toBeInTheDocument()
  expect(within(row).getByText('Ready')).toBeInTheDocument()
  expect(within(row).queryByRole('combobox')).toBeNull()
})

test('a line of an order Stripe refunded in full stays on the schedule, with a Refunded pill; its state still sets', () => {
  render(schedule([scheduled({ refunded: true }), scheduled({ itemId: 'i2', orderId: 'o2', orderNumber: 24, customerName: 'Ana R.' })]))
  expect(within(rowOf('Sarah K.')).getByText('Refunded')).toBeInTheDocument()
  expect(within(rowOf('Sarah K.')).getByLabelText('State of 4 × Mateo chair, order #0023')).toBeEnabled()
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
  const select = screen.getByLabelText('State of 4 × Mateo chair, order #0023')
  expect(select).toHaveValue('to_build')
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['To build', 'Building', 'Built'])
  await userEvent.selectOptions(select, 'Built')
  expect(setItemState).toHaveBeenCalledWith({ id: 'i1', state: 'ready' })
  expect(select).toHaveValue('ready')
  answer({ ok: true, data: undefined })
  // it stays as picked until the page's rows come back
  await waitFor(() => expect(select).toHaveValue('ready'))
})

test('once the rows come back, the row shows what is stored, not what was picked', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: true, data: undefined })
  const { rerender } = render(schedule([scheduled()]))
  await userEvent.selectOptions(screen.getByLabelText('State of 4 × Mateo chair, order #0023'), 'Built')
  // the write landed, and someone else has since set it building: the fresh rows say so
  rerender(schedule([scheduled({ state: 'building' })]))
  await waitFor(() => expect(screen.getByLabelText('State of 4 × Mateo chair, order #0023')).toHaveValue('building'))
})

test('a refused state goes back to what it was, and says why', async () => {
  vi.mocked(setItemState).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  render(schedule([scheduled()]))
  const select = screen.getByLabelText('State of 4 × Mateo chair, order #0023')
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
  const select = screen.getByLabelText('State of 4 × Mateo chair, order #0023')
  await userEvent.selectOptions(select, 'Building')
  await userEvent.selectOptions(select, 'Built')
  expect(select).toHaveValue('ready')
  await act(async () => answers[0](first))
  if (said) expect(await screen.findByText(said)).toBeInTheDocument()
  expect(select).toHaveValue('ready')
  await act(async () => answers[1]({ ok: true, data: undefined }))
  expect(select).toHaveValue('ready')
})

test('the same item on two orders: each state select is named for its own order', () => {
  render(schedule([scheduled({ title: 'Chuck', quantity: 1 }), scheduled({ itemId: 'i2', orderId: 'o2', orderNumber: 24, customerName: 'Ana R.', title: 'Chuck', quantity: 1, state: 'building' })]))
  expect(screen.getByLabelText('State of Chuck, order #0023')).toHaveValue('to_build')
  expect(screen.getByLabelText('State of Chuck, order #0024')).toHaveValue('building')
})

test('an empty schedule says so', () => {
  render(schedule([]))
  expect(screen.getByText('Nothing to make.')).toBeInTheDocument()
})
