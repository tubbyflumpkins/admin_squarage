import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import OrderShippingCard from './OrderShippingCard'
import { addTrackingByHand, buyShippingLabel, changeShipTo, checkLabelPurchase, getLabelPrices, markHandedOff, markShipmentDelivered, refreshTracking, releaseLabelAttempt, removeShipment, sendShippedNow, voidLabel } from './shipActions'
import type { OrderShippingView, ShipmentView } from './shipView'

vi.mock('./shipActions', () => ({
  addTrackingByHand: vi.fn(),
  buyShippingLabel: vi.fn(),
  changeShipTo: vi.fn(),
  checkLabelPurchase: vi.fn(),
  getLabelPrices: vi.fn(),
  markHandedOff: vi.fn(),
  markShipmentDelivered: vi.fn(),
  refreshTracking: vi.fn(),
  releaseLabelAttempt: vi.fn(),
  removeShipment: vi.fn(),
  sendShippedNow: vi.fn(),
  voidLabel: vi.fn(),
}))

beforeEach(() => vi.clearAllMocks())

const TODAY = '2026-12-16'
const shipTo = { name: 'Pat Q. Customer', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const view = (over: Partial<OrderShippingView> = {}): OrderShippingView => ({
  orderId: 'o1', delivery: 'shipping', paid: true, cancelled: false, refunded: false, liveCount: (over.shipments ?? []).filter((one) => one.status !== 'voided').length, service: 'UPS Ground', shippingCents: 1500,
  chosen: { label: 'UPS Ground', carrier: 'UPS', serviceToken: 'ups_ground' }, shipTo, addressText: '2 Test Ave\nAustin, TX 78701', customerName: 'Pat Q. Customer',
  hasEmail: true, shipFromSet: true, boxes: [{ length: '40', width: '20', height: '8', weight: '35' }], boxesNote: null, unsettled: null, shipments: [], ...over,
})
const shipment = (over: Partial<ShipmentView> = {}): ShipmentView => ({
  id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: '1ZTRACK', trackingUrl: 'https://carrier.test/1ZTRACK', labelUrls: ['https://shippo.test/l.pdf'], status: 'shipped', costCents: 1210,
  shippedDay: '2026-12-16', deliveredDay: null, throughShippo: true, labelNotice: null, createdMs: Date.now(), removable: null, email: { state: 'none', words: 'Email not sent', action: 'Send now' }, ...over,
})
const rates = [
  { rateId: 'r-ground', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, estimatedDays: 5 },
  { rateId: 'r-usps', carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 2655, estimatedDays: 3 },
]
const draw = (v: OrderShippingView) => render(<ToastProvider><OrderShippingCard view={v} today={TODAY} /></ToastProvider>)

describe('before buying', () => {
  test('what the customer chose and paid, the address as paid, the boxes the lines make; nothing is bought and no Buy button yet', () => {
    draw(view())
    expect(screen.getByText('UPS Ground')).toBeInTheDocument()
    expect(screen.getByText('$15.00')).toBeInTheDocument()
    expect(screen.getByText(/2 Test Ave/)).toBeInTheDocument()
    expect(screen.getByLabelText('Length, inches')).toHaveValue('40')
    expect(screen.getByLabelText('Weight, pounds')).toHaveValue('35')
    expect(screen.getByRole('button', { name: 'Get label prices' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Buy label/ })).toBeNull()
    expect(getLabelPrices).not.toHaveBeenCalled()
    expect(buyShippingLabel).not.toHaveBeenCalled()
  })

  test('Get label prices sends the boxes as typed (edited for this shipment), then the customer\'s service is the one on the Buy button, with today\'s price and what was paid', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates, defaultRateId: 'r-ground', notice: null } })
    draw(view())
    await userEvent.clear(screen.getByLabelText('Weight, pounds'))
    await userEvent.type(screen.getByLabelText('Weight, pounds'), '41')
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(getLabelPrices).toHaveBeenCalledWith({ orderId: 'o1', boxes: [{ length: '40', width: '20', height: '8', weight: '41' }] })
    expect(await screen.findByRole('button', { name: 'Buy label · $12.10' })).toBeInTheDocument()
    expect(screen.getByText("Today's price to the studio")).toBeInTheDocument()
    expect(screen.getAllByText('$12.10').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Customer paid for shipping').length).toBeGreaterThan(0)
    expect(buyShippingLabel).not.toHaveBeenCalled()
  })

  test('a quote without the customer\'s service shows the others, says so, and picks none for the person', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates: [rates[1]], defaultRateId: null, notice: 'The service the customer chose (UPS Ground) is not offered today. Pick another.' } })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(await screen.findByText(/is not offered today/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Buy label' })).toBeDisabled()
    await userEvent.selectOptions(screen.getByLabelText('Service'), 'r-usps')
    expect(screen.getByRole('button', { name: 'Buy label · $26.55' })).toBeEnabled()
  })

  test('Buy sends the rate and the price shown, the box count, and the email box as ticked (ticked at first)', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates, defaultRateId: 'r-ground', notice: null } })
    vi.mocked(buyShippingLabel).mockResolvedValue({ ok: true, data: { message: 'Label bought.' } })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    const email = await screen.findByRole('switch', { name: 'Email the customer the tracking' })
    expect(email).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Buy label · $12.10' }))
    expect(buyShippingLabel).toHaveBeenCalledWith({ orderId: 'o1', rateId: 'r-ground', expectedCents: 1210, boxes: [{ length: '40', width: '20', height: '8', weight: '35' }], known: 0, emailCustomer: true })
    // after a buy the prices are gone: a second press needs new prices
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Buy label/ })).toBeNull())
  })

  test('unticked, the email is not asked for', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates, defaultRateId: 'r-ground', notice: null } })
    vi.mocked(buyShippingLabel).mockResolvedValue({ ok: true, data: { message: 'Label bought.' } })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await userEvent.click(await screen.findByRole('switch', { name: 'Email the customer the tracking' }))
    await userEvent.click(screen.getByRole('button', { name: 'Buy label · $12.10' }))
    expect(buyShippingLabel).toHaveBeenCalledWith(expect.objectContaining({ emailCustomer: false }))
  })

  test('boxes edited after the prices were asked for take the prices away: the price on the button is always for the boxes shown', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates, defaultRateId: 'r-ground', notice: null } })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await screen.findByRole('button', { name: 'Buy label · $12.10' })
    await userEvent.type(screen.getByLabelText('Weight, pounds'), '9')
    expect(screen.queryByRole('button', { name: /^Buy label/ })).toBeNull()
  })

  test('a box with nothing typed is marked and asks nothing of Shippo', async () => {
    draw(view({ boxes: [] }))
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(getLabelPrices).not.toHaveBeenCalled()
    expect(screen.getByText('Enter the length.')).toBeInTheDocument()
  })

  test('a refusal from the server is shown in words', async () => {
    vi.mocked(getLabelPrices).mockResolvedValue({ ok: false, message: 'Shippo could not be reached. Nothing changed. Try again.' })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(await screen.findByText('Shippo could not be reached. Nothing changed. Try again.')).toBeInTheDocument()
  })

  test('with no ship-from set, the first press says where to set it', () => {
    draw(view({ shipFromSet: false }))
    expect(screen.getByRole('button', { name: 'Get label prices' })).toBeDisabled()
    expect(screen.getByText('Set the ship-from address in Settings first.')).toBeInTheDocument()
  })
})

describe('what an order may do', () => {
  test('a local delivery has one button and no label; a pickup says picked up; once marked there is no button', async () => {
    vi.mocked(markHandedOff).mockResolvedValue({ ok: true, data: undefined })
    const { unmount } = draw(view({ delivery: 'local_delivery', service: 'Local delivery' }))
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add tracking by hand' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Mark delivered' }))
    expect(markHandedOff).toHaveBeenCalledWith({ orderId: 'o1' })
    unmount()
    draw(view({ delivery: 'pickup', service: null }))
    expect(screen.getByRole('button', { name: 'Mark picked up' })).toBeInTheDocument()
    expect(screen.queryByText('Address as paid')).toBeNull()
  })

  test('an order edited to a local delivery or a pickup no longer offers a label, and the old carrier service is not shown as current', () => {
    draw(view({ delivery: 'local_delivery', service: null }))
    expect(screen.queryByText('UPS Ground')).toBeNull()
    expect(screen.getByText('Local delivery')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
  })

  test('a cancelled order, or one not paid, buys nothing', () => {
    const { unmount } = draw(view({ cancelled: true }))
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
    expect(screen.getByText('This order is cancelled. No label can be bought.')).toBeInTheDocument()
    unmount()
    draw(view({ paid: false }))
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
  })

  test('the address changed after payment is marked, and Change address sends the structured fields', async () => {
    vi.mocked(changeShipTo).mockResolvedValue({ ok: true, data: undefined })
    draw(view({ shipTo: { ...shipTo, changedAt: '2026-12-16T09:00:00.000Z' } }))
    expect(screen.getByText('Changed after payment')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change address' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.clear(within(dialog).getByLabelText('Street'))
    await userEvent.type(within(dialog).getByLabelText('Street'), '9 New St')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(changeShipTo).toHaveBeenCalledWith({ orderId: 'o1', name: 'Pat Q. Customer', line1: '9 New St', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })
  })

  test('tracking by hand sends the carrier, number and address and the email box', async () => {
    vi.mocked(addTrackingByHand).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { trackingUrl: 'The tracking address must start with https://.' } })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Add tracking by hand' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Carrier'), 'Freight Co')
    await userEvent.type(within(dialog).getByLabelText('Tracking number'), 'F123')
    await userEvent.type(within(dialog).getByLabelText('Tracking address (optional)'), 'http://x.test/F123')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add tracking' }))
    expect(addTrackingByHand).toHaveBeenCalledWith({ orderId: 'o1', carrier: 'Freight Co', trackingNumber: 'F123', trackingUrl: 'http://x.test/F123', emailCustomer: true })
    expect(await within(dialog).findByText('The tracking address must start with https://.')).toBeInTheDocument()
  })
})

describe('a purchase not confirmed', () => {
  test('says so, offers Check again, and hides the buying controls while it stands', async () => {
    vi.mocked(checkLabelPurchase).mockResolvedValue({ ok: false, message: 'Shippo has no record of it yet. Wait a minute, then check again.' })
    draw(view({ unsettled: shipment({ id: 'b1', status: 'buying', trackingNumber: null, labelUrls: [], throughShippo: false, email: { state: 'none', words: '', action: null } }) }))
    expect(screen.getAllByText('We could not confirm this label. Check again.').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(checkLabelPurchase).toHaveBeenCalledWith({ shipmentId: 'b1' })
    expect(await screen.findByText('Shippo has no record of it yet. Wait a minute, then check again.')).toBeInTheDocument()
  })
})

describe('what the card holds back and says (I1, I2, I3, I4, I5, M1, C1)', () => {
  const quoteOk = () => vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates, defaultRateId: 'r-ground', notice: null } })

  test('a refunded order says so and offers no label, no prices and no tracking by hand', () => {
    draw(view({ refunded: true }))
    expect(screen.getByText('This order was refunded. No label can be bought.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add tracking by hand' })).toBeNull()
  })

  test('an order that already has a label says so, and the button reads Buy another label; the live shipments shown are sent with the press', async () => {
    quoteOk()
    vi.mocked(buyShippingLabel).mockResolvedValue({ ok: true, data: { message: 'Label bought.' } })
    draw(view({ shipments: [shipment()] }))
    expect(screen.getByText('This order already has a label. A second one is bought only on purpose.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Buy another label · $12.10' }))
    expect(buyShippingLabel).toHaveBeenCalledWith(expect.objectContaining({ known: 1 }))
  })

  test('prices asked for one address are gone when the order\'s address has changed under the card', async () => {
    quoteOk()
    const { rerender } = draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await screen.findByRole('button', { name: 'Buy label · $12.10' })
    rerender(<ToastProvider><OrderShippingCard view={view({ shipTo: { ...shipTo, address: { ...shipTo.address, line1: '9 Moved Road' } } })} today={TODAY} /></ToastProvider>)
    expect(screen.queryByRole('button', { name: /^Buy label/ })).toBeNull()
  })

  test('an unconfirmed label less than 30 minutes old can be checked and says when it can be released; there is no release yet', () => {
    draw(view({ unsettled: shipment({ id: 'b1', status: 'buying', throughShippo: false, labelUrls: [], createdMs: Date.now() - 5 * 60_000 }) }))
    expect(screen.getByText(/It can be released from /)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Release it/ })).toBeNull()
  })

  test('30 minutes on, the owner\'s Release is offered with its warning, and takes two presses', async () => {
    vi.mocked(releaseLabelAttempt).mockResolvedValue({ ok: true, data: { message: 'Released. You can get label prices again.' } })
    draw(view({ unsettled: shipment({ id: 'b1', status: 'buying', throughShippo: false, labelUrls: [], createdMs: Date.now() - 31 * 60_000 }) }))
    expect(screen.getByText('Only do this if no label arrived. If one shows up later in Shippo, void it there.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Shippo has no record of this label. Release it' }))
    expect(releaseLabelAttempt).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Release it for good?' }))
    expect(releaseLabelAttempt).toHaveBeenCalledWith({ shipmentId: 'b1' })
  })

  test('fewer labels than boxes, and a partial refund, are said on the shipment', () => {
    draw(view({ shipments: [shipment({ labelNotice: '2 of 3 labels were made. Check Shippo.' }), shipment({ id: 's2', labelNotice: '1 of 3 labels refunded. Void again to finish.' })] }))
    expect(screen.getByText('2 of 3 labels were made. Check Shippo.')).toBeInTheDocument()
    expect(screen.getByText('1 of 3 labels refunded. Void again to finish.')).toBeInTheDocument()
  })

  test('a shipment with no Shippo label has Remove tracking or Undo delivered (two presses), never the word void', async () => {
    vi.mocked(removeShipment).mockResolvedValue({ ok: true, data: undefined })
    draw(view({ shipments: [shipment({ throughShippo: false, labelUrls: [], removable: 'Remove tracking' })] }))
    expect(screen.queryByRole('button', { name: /void/i })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Remove tracking' }))
    expect(removeShipment).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove it?' }))
    expect(removeShipment).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('a label bought through Shippo has no Remove, only Void', () => {
    draw(view({ shipments: [shipment()] }))
    expect(screen.queryByRole('button', { name: /^Remove tracking|^Undo delivered/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Void label' })).toBeInTheDocument()
  })
})

describe('a shipment', () => {
  test('carrier, service, tracking link, status, cost, the label, and the email line with Send now', async () => {
    vi.mocked(sendShippedNow).mockResolvedValue({ ok: true, data: { message: 'Sent.' } })
    draw(view({ shipments: [shipment()] }))
    const block = screen.getByRole('group', { name: 'UPS Ground' })
    // the status pill, and the day it shipped
    expect(within(block).getAllByText('Shipped')).toHaveLength(2)
    expect(within(block).getByText('Today')).toBeInTheDocument()
    expect(within(block).getByText('Label $12.10')).toBeInTheDocument()
    expect(within(block).getByRole('link', { name: /1ZTRACK/ })).toHaveAttribute('href', 'https://carrier.test/1ZTRACK')
    expect(within(block).getByRole('link', { name: /Print label/ })).toHaveAttribute('href', 'https://shippo.test/l.pdf')
    expect(within(block).getByText('Email not sent')).toBeInTheDocument()
    await userEvent.click(within(block).getByRole('button', { name: 'Send now' }))
    expect(sendShippedNow).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('refresh, mark delivered and void (asked twice) call their actions with the shipment', async () => {
    vi.mocked(refreshTracking).mockResolvedValue({ ok: true, data: { message: 'On its way.' } })
    vi.mocked(markShipmentDelivered).mockResolvedValue({ ok: true, data: undefined })
    vi.mocked(voidLabel).mockResolvedValue({ ok: true, data: undefined })
    draw(view({ shipments: [shipment({ email: { state: 'sent', words: 'Emailed', action: null } })] }))
    await userEvent.click(screen.getByRole('button', { name: 'Refresh tracking' }))
    expect(refreshTracking).toHaveBeenCalledWith({ shipmentId: 's1' })
    await userEvent.click(screen.getByRole('button', { name: 'Mark delivered' }))
    expect(markShipmentDelivered).toHaveBeenCalledWith({ shipmentId: 's1' })
    await userEvent.click(screen.getByRole('button', { name: 'Void label' }))
    expect(voidLabel).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Give the label back?' }))
    expect(voidLabel).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('a voided shipment shows no tracking link, no label, no void and no email action; the order can buy again', () => {
    draw(view({ shipments: [shipment({ status: 'voided', email: { state: 'none', words: '', action: null } })] }))
    expect(screen.getByText('Voided')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /1ZTRACK/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /Print label/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Void label' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh tracking' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Get label prices' })).toBeInTheDocument()
  })

  test('a shipment added by hand cannot be refreshed or voided here, only marked delivered', () => {
    draw(view({ shipments: [shipment({ throughShippo: false, labelUrls: [], costCents: null })] }))
    expect(screen.queryByRole('button', { name: 'Refresh tracking' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Void label' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Mark delivered' })).toBeInTheDocument()
  })

  test('several labels each have a Print link', () => {
    draw(view({ shipments: [shipment({ labelUrls: ['https://shippo.test/1.pdf', 'https://shippo.test/2.pdf'] })] }))
    expect(screen.getByRole('link', { name: /Print label 1/ })).toHaveAttribute('href', 'https://shippo.test/1.pdf')
    expect(screen.getByRole('link', { name: /Print label 2/ })).toHaveAttribute('href', 'https://shippo.test/2.pdf')
  })
})
