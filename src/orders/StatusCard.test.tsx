import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { ToastProvider } from '@/kit/Toast'
import { addTrackingByHand } from '@/shipping/shipActions'
import { setOrderDueDay, setOrderStep } from './actions'
import { emailOrder } from './emailActions'
import StatusCard, { type StepMail } from './StatusCard'
import { hydrationProblems } from '@/lib/hydrates'

vi.mock('./actions', () => ({ setOrderStep: vi.fn(), setOrderDueDay: vi.fn() }))
vi.mock('./emailActions', () => ({ emailOrder: vi.fn() }))
vi.mock('@/shipping/shipActions', () => ({ addTrackingByHand: vi.fn() }))
afterEach(() => vi.clearAllMocks())

const TODAY = '2026-12-10'
type StatusOrder = ComponentProps<typeof StatusCard>['order']
const order = (over: Partial<StatusOrder> = {}): StatusOrder => ({
  id: 'o1', number: 23, delivery: 'shipping', step: 'in_production', stepDays: { in_production: '2026-12-08' }, placedDay: '2026-12-05', paidDay: '2026-12-05', dueDay: '2026-12-19', hasEmail: true, ...over,
})
const card = (of: StatusOrder, mail: StepMail | null = null) => (
  <ToastProvider>
    <StatusCard order={of} today={TODAY} mail={mail} />
  </ToastProvider>
)
const steps = () => within(screen.getByRole('list', { name: 'Status of the order' })).getAllByRole('listitem')
const current = () => screen.getAllByRole('button').find((button) => button.getAttribute('aria-current') === 'step')?.textContent

test('the row is the delivery\'s own steps, each reached one with its day, the order\'s step said as current', () => {
  const shipping = render(card(order()))
  expect(steps().map((step) => step.textContent)).toEqual(['PlacedDec 5', 'In productionDec 8', 'Built', 'Shipped', 'Delivered'])
  expect(current()).toBe('In production')
  shipping.unmount()
  const pickup = render(card(order({ delivery: 'pickup', step: 'ready_for_pickup', stepDays: { ready_for_pickup: '2026-12-09' } })))
  // A step whose day is not known says none
  expect(steps().map((step) => step.textContent)).toEqual(['PlacedDec 5', 'In production', 'Built', 'Ready for pickupDec 9', 'Picked up'])
  pickup.unmount()
  render(card(order({ delivery: 'local_delivery', step: 'placed', stepDays: {} })))
  expect(steps().map((step) => step.textContent)).toEqual(['PlacedDec 5', 'In production', 'Built', 'Delivered'])
})

test('a step pressed is saved at once, forward or back, and shows at once', async () => {
  let done: (result: { ok: true; data: undefined }) => void = () => {}
  vi.mocked(setOrderStep).mockReturnValue(new Promise((resolve) => (done = resolve)))
  render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Built' }))
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'built' })
  expect(current()).toBe('Built')
  // While it saves, nothing else can be pressed
  expect(screen.getByRole('button', { name: 'Placed' })).toHaveAttribute('aria-disabled', 'true')
  done({ ok: true, data: undefined })
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Placed' })).not.toHaveAttribute('aria-disabled'))
  await userEvent.click(screen.getByRole('button', { name: 'Placed' }))
  expect(setOrderStep).toHaveBeenLastCalledWith({ id: 'o1', step: 'placed' })
})

test('the step it stands at pressed again does nothing', async () => {
  render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'In production' }))
  expect(setOrderStep).not.toHaveBeenCalled()
})

test('once the page\'s order comes back, the row shows what is stored, not what was pressed', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  const { rerender } = render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Built' }))
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Placed' })).toBeEnabled())
  expect(current()).toBe('Built')
  // The build to-dos said otherwise in the meantime: the stored step wins
  rerender(card(order({ step: 'in_production', stepDays: { in_production: '2026-12-08' } })))
  expect(current()).toBe('In production')
})

test('a refused step goes back to what it was, and says why', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: false, message: 'This order is cancelled.' })
  render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Delivered' }))
  expect(await screen.findByText('This order is cancelled.')).toBeInTheDocument()
  expect(current()).toBe('In production')
})

test('one button sets the usual next step, named for it; the last step has none', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  const { unmount } = render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Mark built' }))
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'built' })
  unmount()
  const next = (over: Partial<StatusOrder>) => {
    const view = render(card(order(over)))
    const names = screen.getAllByRole('button').map((button) => button.textContent).filter((name) => name?.startsWith('Mark '))
    view.unmount()
    return names
  }
  expect(next({ step: 'placed' })).toEqual(['Mark in production'])
  expect(next({ step: 'built' })).toEqual(['Mark shipped...'])
  expect(next({ step: 'shipped' })).toEqual(['Mark delivered'])
  expect(next({ step: 'delivered' })).toEqual([])
  expect(next({ delivery: 'pickup', step: 'built' })).toEqual(['Mark ready for pickup...'])
  // with no email address there is nothing to ask
  expect(next({ delivery: 'pickup', step: 'built', hasEmail: false })).toEqual(['Mark ready for pickup'])
  expect(next({ delivery: 'pickup', step: 'ready_for_pickup' })).toEqual(['Mark picked up'])
  expect(next({ delivery: 'local_delivery', step: 'built' })).toEqual(['Mark delivered'])
})

test('the next step is the one green button of a paid order; on an order not paid it is quiet, so Mark paid is the one', () => {
  const { unmount } = render(card(order()))
  expect(screen.getByRole('button', { name: 'Mark built' })).toHaveClass('bg-squarage-green')
  unmount()
  render(card(order({ paidDay: null, dueDay: null })))
  expect(screen.getByRole('button', { name: 'Mark built' })).not.toHaveClass('bg-squarage-green')
})

test('moving forward to Shipped asks for the tracking first; No tracking sets the step alone', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  render(card(order({ step: 'built' })))
  await userEvent.click(screen.getByRole('button', { name: 'Shipped' }))
  const dialog = screen.getByRole('dialog', { name: 'Order #0023 shipped' })
  expect(setOrderStep).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'No tracking' }))
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'shipped' })
  expect(addTrackingByHand).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('the next-step button asks the same; with the tracking, one call adds the shipment, which ships the order itself', async () => {
  vi.mocked(addTrackingByHand).mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  render(card(order({ step: 'built' })))
  await userEvent.click(screen.getByRole('button', { name: 'Mark shipped...' }))
  const dialog = screen.getByRole('dialog', { name: 'Order #0023 shipped' })
  await userEvent.type(within(dialog).getByLabelText('Carrier'), 'UPS')
  await userEvent.type(within(dialog).getByLabelText('Tracking number'), '1Z999')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add tracking' }))
  expect(addTrackingByHand).toHaveBeenCalledExactlyOnceWith({ orderId: 'o1', carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: '', emailCustomer: true })
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(setOrderStep).not.toHaveBeenCalled()
})

test('set back to Shipped from Delivered, nothing is asked', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  render(card(order({ step: 'delivered', stepDays: { shipped: '2026-12-08', delivered: '2026-12-09' } })))
  await userEvent.click(screen.getByRole('button', { name: 'Shipped' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'shipped' })
})

test('a paid order still being built says the day to build it by, in the overdue colour once it is past', () => {
  const { unmount } = render(card(order()))
  expect(screen.getByText('Build by Dec 19')).not.toHaveClass('text-squarage-red')
  unmount()
  render(card(order({ dueDay: '2026-12-08' })))
  expect(screen.getByText('Build by Dec 8')).toHaveClass('text-squarage-red')
})

test('built, or not paid, there is no build-by day', () => {
  const { unmount } = render(card(order({ step: 'built' })))
  expect(screen.queryByText(/^Build by/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
  unmount()
  render(card(order({ paidDay: null, dueDay: null })))
  expect(screen.queryByText(/^Build by/)).toBeNull()
})

test('the build-by day is changed in place: a date field with its own Save', async () => {
  vi.mocked(setOrderDueDay).mockResolvedValue({ ok: true, data: undefined })
  render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Change' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  const field = screen.getByLabelText('Build by')
  expect(field).toHaveValue('2026-12-19')
  await userEvent.clear(field)
  await userEvent.type(field, '2027-01-20')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(setOrderDueDay).toHaveBeenCalledWith({ id: 'o1', dueDay: '2027-01-20' })
  expect(await screen.findByRole('button', { name: 'Change' })).toBeInTheDocument()
})

test('a refused build-by day says why beside the field, which stays; unchanged, Save just closes it', async () => {
  vi.mocked(setOrderDueDay).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { dueDay: 'The due day cannot be before the day it was paid.' } })
  render(card(order()))
  await userEvent.click(screen.getByRole('button', { name: 'Change' }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(setOrderDueDay).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Change' }))
  await userEvent.clear(screen.getByLabelText('Build by'))
  await userEvent.type(screen.getByLabelText('Build by'), '2026-12-01')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('The due day cannot be before the day it was paid.')).toBeInTheDocument()
  expect(screen.getByLabelText('Build by')).toBeInTheDocument()
})

test('moving a pickup forward to Ready for pickup asks whether to email first; ticked, the step is saved and then the email sent', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
  render(card(order({ delivery: 'pickup', step: 'built' })))
  await userEvent.click(screen.getByRole('button', { name: 'Mark ready for pickup...' }))
  const dialog = screen.getByRole('dialog', { name: 'Order #0023 ready for pickup' })
  expect(setOrderStep).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Mark ready' }))
  await vi.waitFor(() => expect(emailOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', kind: 'ready_for_pickup' }))
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'ready_for_pickup' })
})

test('a pickup with no email address is marked ready at once; set back to ready from picked up, nothing is asked', async () => {
  vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
  const first = render(card(order({ delivery: 'pickup', step: 'built', hasEmail: false })))
  await userEvent.click(screen.getByRole('button', { name: 'Ready for pickup' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'ready_for_pickup' })
  first.unmount()
  vi.mocked(setOrderStep).mockClear()
  render(card(order({ delivery: 'pickup', step: 'picked_up' })))
  await userEvent.click(screen.getByRole('button', { name: 'Ready for pickup' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(setOrderStep).toHaveBeenCalledWith({ id: 'o1', step: 'ready_for_pickup' })
  expect(emailOrder).not.toHaveBeenCalled()
})

describe('the email about the step the order is at', () => {
  const offer = (over: Partial<StepMail> = {}): StepMail => ({ kind: 'in_production', line: null, again: true, ...over })

  test('no step mails by itself: pressing a step or the next-step button sends nothing', async () => {
    vi.mocked(setOrderStep).mockResolvedValue({ ok: true, data: undefined })
    render(card(order({ step: 'placed' }), null))
    await userEvent.click(screen.getByRole('button', { name: 'Mark in production' }))
    await userEvent.click(screen.getByRole('button', { name: 'Built' }))
    expect(setOrderStep).toHaveBeenCalledTimes(2)
    expect(emailOrder).not.toHaveBeenCalled()
  })

  test('offered quietly, with what it says; it asks before it sends, and one more press sends it', async () => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
    render(card(order(), offer()))
    expect(screen.getByText('Tells them the order is in production.')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Email the customer' })
    expect(button).not.toHaveClass('bg-squarage-green')
    await userEvent.click(button)
    expect(emailOrder).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
    expect(emailOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', kind: 'in_production' })
    expect(await screen.findByText('Email sent.')).toBeInTheDocument()
  })

  test.each([
    ['built', 'Tells them the order is built.'],
    ['ready_for_pickup', 'Tells them the order is ready and asks them to pick a time.'],
  ] as const)('at %s it offers that email', async (kind, says) => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
    render(card(order({ delivery: 'pickup', step: kind }), offer({ kind })))
    expect(screen.getByText(says)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Email the customer' }))
    await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
    expect(emailOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', kind })
  })

  test('once sent, the line says so and leads to the Emails tab, and there is nothing to press', () => {
    render(card(order(), offer({ line: 'Customer email sent 12/9', again: false })))
    expect(screen.getByRole('link', { name: 'Customer email sent 12/9' })).toHaveAttribute('href', '/emails')
    expect(screen.queryByRole('button', { name: /Email the customer|Send it now/ })).toBeNull()
  })

  test('one that waits or failed says so and can be sent now', async () => {
    vi.mocked(emailOrder).mockResolvedValue({ ok: false, message: 'Email is not set up on this machine.' })
    render(card(order(), offer({ line: 'Customer email waiting', again: true })))
    expect(screen.getByRole('link', { name: 'Customer email waiting' })).toHaveAttribute('href', '/emails')
    await userEvent.click(screen.getByRole('button', { name: 'Send it now' }))
    await userEvent.click(screen.getByRole('button', { name: 'Send it?' }))
    expect(await screen.findByText('Email is not set up on this machine.')).toBeInTheDocument()
  })

  test('nothing is offered with no email address, at a step with no email, for another step\'s email, or when the page could not read it', () => {
    const none = (of: StatusOrder, mail: StepMail | null) => {
      const view = render(card(of, mail))
      expect(screen.queryByRole('button', { name: 'Email the customer' })).toBeNull()
      view.unmount()
    }
    none(order({ hasEmail: false }), offer())
    none(order({ step: 'placed' }), offer())
    none(order({ step: 'shipped' }), offer())
    none(order({ step: 'built' }), offer({ kind: 'in_production' }))
    none(order(), null)
  })
})

test('drawn by the server on one day and zone and by the browser on another: the same page, no hydration error, the days as the server said them', async () => {
  const { words, problems } = await hydrationProblems(() => card(order({ step: 'in_production', stepDays: { in_production: '2026-12-08' }, dueDay: '2026-12-19' })))
  expect(problems).toEqual([])
  expect(words).toContain('Dec 8')
  expect(words).toContain('Dec 19')
})
