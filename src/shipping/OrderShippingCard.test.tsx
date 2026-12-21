import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import OrderShippingCard from './OrderShippingCard'
import { addTrackingByHand, buyShippingLabel, changeShipTo, checkLabelPurchase, getLabelPrices, markHandedOff, markShipmentDelivered, readShipmentLabels, refreshTracking, releaseLabelAttempt, removeShipment, sendShippedNow, undoShipmentDelivered, voidLabel } from './shipActions'
import type { OrderShippingView, ShipmentView } from './shipView'

vi.mock('./shipActions', () => ({
  addTrackingByHand: vi.fn(),
  buyShippingLabel: vi.fn(),
  changeShipTo: vi.fn(),
  checkLabelPurchase: vi.fn(),
  getLabelPrices: vi.fn(),
  markHandedOff: vi.fn(),
  markShipmentDelivered: vi.fn(),
  readShipmentLabels: vi.fn(),
  refreshTracking: vi.fn(),
  releaseLabelAttempt: vi.fn(),
  removeShipment: vi.fn(),
  sendShippedNow: vi.fn(),
  undoShipmentDelivered: vi.fn(),
  voidLabel: vi.fn(),
}))

beforeEach(() => vi.clearAllMocks())

const TODAY = '2026-12-16'
/** A moment on the card's own today (midday in the studio). Days in these tests are built from it, never from the real clock: the card is drawn with `today={TODAY}`. */
const TODAY_MIDDAY = `${TODAY}T20:00:00Z`
const shipTo = { name: 'Pat Q. Customer', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const view = (over: Partial<OrderShippingView> = {}): OrderShippingView => ({
  orderId: 'o1', delivery: 'shipping', paid: true, cancelled: false, refunded: false, state: (over.shipments ?? []).some((one) => one.status !== 'voided') ? 'shipped' : null, labelBeforeChange: false, trackingBeforeChange: false, labelTo: 'Pat Q. Customer', addressProblem: null, liveCount: (over.shipments ?? []).filter((one) => one.status !== 'voided').length, service: 'UPS Ground', shippingCents: 1500,
  chosen: { label: 'UPS Ground', carrier: 'UPS', serviceToken: 'ups_ground' }, shipTo, addressText: '2 Test Ave\nAustin, TX 78701', customerName: 'Pat Q. Customer',
  hasEmail: true, shipFromSet: true, boxes: [{ length: '40', width: '20', height: '8', weight: '35' }], boxesNote: null, unsettled: null, shipments: [], ...over,
})
const shipment = (over: Partial<ShipmentView> = {}): ShipmentView => ({
  id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: '1ZTRACK', trackingUrl: 'https://carrier.test/1ZTRACK', labelUrls: ['https://shippo.test/l.pdf'], status: 'shipped', costCents: 1210,
  shippedDay: '2026-12-16', deliveredDay: null, throughShippo: true, labelNotice: null, short: null, createdMs: Date.now(), refund: null, released: null, releasedFound: false, removed: false, removable: null, undoDelivered: false, email: { state: 'none', words: 'Email not sent', action: 'Send now' }, ...over,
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

describe('prices that need care (F2, F3, F5)', () => {
  const priced = (rows: object[], over: object = {}) => vi.mocked(getLabelPrices).mockResolvedValue({ ok: true, data: { rates: rows as never, defaultRateId: 'r-ground', notice: null, ...over } })
  const usps = { rateId: 'r-usps', carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 2655, estimatedDays: 3, needsEmail: true }

  test('a USPS service with no studio email is listed with a note and a link to Settings, and Buy is disabled when it is picked', async () => {
    priced([rates[0], usps])
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await screen.findByRole('button', { name: 'Buy label · $12.10' })
    expect(screen.getByText(/USPS needs the studio's email\. Add it in/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings, Ships from' })).toHaveAttribute('href', '/settings')
    expect(screen.getByRole('option', { name: /USPS Priority Mail.*needs the studio email/ })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Service'), 'r-usps')
    expect(screen.getByRole('button', { name: 'Buy label · $26.55' })).toBeDisabled()
  })

  test('today\'s price against what the customer paid: more is a warning, less is quiet, equal says nothing', async () => {
    priced([{ ...rates[0], amountCents: 1810 }])
    const { unmount } = draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(await screen.findByText('$3.10 more than the customer paid.')).toBeInTheDocument()
    unmount()
    priced([rates[0]])
    const second = draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    expect(await screen.findByText('$2.90 less than the customer paid.')).toBeInTheDocument()
    second.unmount()
    priced([{ ...rates[0], amountCents: 1500 }])
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await screen.findByRole('button', { name: 'Buy label · $15.00' })
    expect(screen.queryByText(/than the customer paid/)).toBeNull()
  })

  test('a refusal stays on the card when the prices it was said about are gone (the address changed in another tab), until prices are asked again (review 2, m4)', async () => {
    priced([rates[0]])
    vi.mocked(buyShippingLabel).mockResolvedValue({ ok: false, message: 'The address changed. Get label prices again.' })
    const { rerender } = draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Buy label · $12.10' }))
    expect(await screen.findByText('The address changed. Get label prices again.')).toBeInTheDocument()
    // the page comes back with the new address: the prices go, the reason stays
    rerender(<ToastProvider><OrderShippingCard view={view({ shipTo: { ...shipTo, address: { ...shipTo.address, line1: '9 Moved Road' } } })} today={TODAY} /></ToastProvider>)
    expect(screen.queryByRole('button', { name: /^Buy label/ })).toBeNull()
    expect(screen.getByText('The address changed. Get label prices again.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await screen.findByRole('button', { name: 'Buy label · $12.10' })
    expect(screen.queryByText('The address changed. Get label prices again.')).toBeNull()
  })

  test('a carrier that is not switched on shows the studio\'s line first and Shippo\'s sentence under it', async () => {
    priced([rates[0]])
    vi.mocked(buyShippingLabel).mockResolvedValue({ ok: false, message: "UPS is not switched on in Shippo yet. Switch it on in Shippo's carrier settings, or pick another service.\nThe UPS account is not yet registered." })
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Get label prices' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Buy label · $12.10' }))
    const first = await screen.findByText(/^UPS is not switched on in Shippo yet\./)
    expect(first.nextElementSibling?.textContent).toBe('The UPS account is not yet registered.')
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
    // the shipment is on top and buying is behind a button
    expect(screen.queryByRole('button', { name: 'Get label prices' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Buy another label' }))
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
    await userEvent.click(screen.getByRole('button', { name: 'Release this attempt' }))
    expect(releaseLabelAttempt).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Release it for good?' }))
    expect(releaseLabelAttempt).toHaveBeenCalledWith({ shipmentId: 'b1' })
  })

  test('a partial refund is said on the shipment', () => {
    draw(view({ shipments: [shipment({ labelNotice: '1 of 3 labels refunded. Void again to finish.' })] }))
    expect(screen.getByText('1 of 3 labels refunded. Void again to finish.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Read labels again' })).toBeNull()
  })

  test('fewer labels than boxes: the card says 1 of 2 and that the rest were paid for, with a button that reads them again; a whole list has neither (review 2, I2)', async () => {
    vi.mocked(readShipmentLabels).mockResolvedValue({ ok: false, message: 'Shippo lists 1 of 2 labels. Try again in a minute, or look in Shippo.' })
    draw(view({ shipments: [shipment({ short: { read: 1, boxes: 2, failed: 0, missing: 1 } })] }))
    expect(screen.getByText('1 of 2 labels read. The rest were paid for too. Read them again.')).toBeInTheDocument()
    // the one label on record can still be printed and voided meanwhile
    expect(screen.getByRole('link', { name: /Print label/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Void label' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Read labels again' }))
    expect(readShipmentLabels).toHaveBeenCalledWith({ shipmentId: 's1' })
    expect(await screen.findByText('Shippo lists 1 of 2 labels. Try again in a minute, or look in Shippo.')).toBeInTheDocument()
  })

  test('the other label failed at Shippo: the card says that box has no label, never that it was paid for; a voided one says it quietly and has no Check refund once refunded (re-review R5)', () => {
    const { unmount } = draw(view({ shipments: [shipment({ short: { read: 1, boxes: 2, failed: 1, missing: 0 } })] }))
    expect(screen.getByText('Shippo made 1 of 2 labels. It lists the other as failed. That box has no label. Look at it in Shippo.')).toBeInTheDocument()
    expect(screen.queryByText(/were paid for/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Read labels again' })).toBeInTheDocument()
    unmount()
    const three = draw(view({ shipments: [shipment({ short: { read: 1, boxes: 3, failed: 1, missing: 1 } })] }))
    expect(screen.getByText('1 of 3 labels read. Shippo lists 1 as failed. The rest were paid for too. Read them again.')).toBeInTheDocument()
    three.unmount()
    draw(view({ shipments: [shipment({ status: 'voided', short: { read: 1, boxes: 2, failed: 1, missing: 0 }, refund: { kind: 'refunded', day: null, word: null } })] }))
    expect(screen.getByText('Shippo made 1 of 2 labels. It lists the other as failed.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check refund' })).toBeNull()
  })

  test('a voided shipment whose list was never whole says so loudly, and Check refund stays, also once the refund is final: it reads Shippo\'s list again (re-review R2)', async () => {
    vi.mocked(refreshTracking).mockResolvedValue({ ok: true, data: { message: 'The refund is final. Shippo still lists 1 of 2 labels.' } })
    const words = "Shippo listed 1 of 2 labels for this shipment. No refund was asked for the rest. Check refund reads Shippo's list again."
    const { unmount } = draw(view({ shipments: [shipment({ status: 'voided', short: { read: 1, boxes: 2, failed: 0, missing: 1 }, refund: { kind: 'asked', day: null, word: null } })] }))
    expect(screen.getByText(words).closest('[role="alert"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Read labels again' })).toBeNull()
    unmount()
    draw(view({ shipments: [shipment({ status: 'voided', short: { read: 1, boxes: 2, failed: 0, missing: 1 }, refund: { kind: 'refunded', day: null, word: null } })] }))
    expect(screen.getByText(words)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Check refund' }))
    expect(refreshTracking).toHaveBeenCalledWith({ shipmentId: 's1' })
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

describe('what the card tells the office (screens review)', () => {
  test('a voided shipment whose email was sent says the customer holds that tracking, and that the refund is only asked; its day and live number are not shown', () => {
    draw(view({ shipments: [shipment({ status: 'voided', refund: { kind: 'asked', day: TODAY_MIDDAY, word: null }, email: { state: 'sent', words: 'Emailed', action: null } })] }))
    expect(screen.getByText('The customer was emailed this tracking before the label was voided. Tell them.')).toBeInTheDocument()
    expect(screen.getByText(/refund asked/)).toBeInTheDocument()
    expect(screen.queryByText('Shipped')).toBeNull()
    expect(screen.queryByRole('link', { name: /1ZTRACK/ })).toBeNull()
    expect(screen.getByText('1ZTRACK')).toBeInTheDocument()
  })

  test('a voided shipment whose email never went says nothing of it; once Shippo says the refund is final it reads refunded', () => {
    draw(view({ shipments: [shipment({ status: 'voided', refund: { kind: 'refunded', day: null, word: null } })] }))
    expect(screen.queryByText(/was emailed this tracking/)).toBeNull()
    expect(screen.getByText(/, refunded/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check refund' })).toBeNull()
  })

  test('Check refund is offered while the refund is only asked', async () => {
    vi.mocked(refreshTracking).mockResolvedValue({ ok: true, data: { message: 'The refund is final.' } })
    draw(view({ shipments: [shipment({ status: 'voided', refund: { kind: 'asked', day: null, word: null } })] }))
    await userEvent.click(screen.getByRole('button', { name: 'Check refund' }))
    expect(refreshTracking).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('a label bought before the address was changed says so, in words', () => {
    draw(view({ labelBeforeChange: true, shipments: [shipment()] }))
    expect(screen.getByText('A label was bought for the old address. Void it and buy again.')).toBeInTheDocument()
  })

  test('the dialog says the next label goes to the new address and a bought one does not change', async () => {
    draw(view())
    await userEvent.click(screen.getByRole('button', { name: 'Change address' }))
    expect(await screen.findByText(/The next label goes to the new address\. A label already bought is not changed\./)).toBeInTheDocument()
  })

  test('the header reads the order\'s state, not the first shipment\'s', () => {
    // the first shipment says delivered, the order says shipped: the pill must say Shipped (the block's own pill says Delivered, and its day rows are left out)
    draw(view({ state: 'shipped', shipments: [shipment({ status: 'delivered', shippedDay: null, deliveredDay: null }), shipment({ id: 's2', status: 'in_transit', shippedDay: null })] }))
    expect(screen.getAllByText('Shipped')).toHaveLength(1)
    expect(screen.queryByText('Arrived')).toBeNull()
  })

  test('a delivered order\'s pill says Arrived, the word the order page and the list use', () => {
    draw(view({ state: 'delivered', shipments: [shipment({ status: 'delivered', shippedDay: null })] }))
    expect(screen.getByText('Arrived')).toBeInTheDocument()
  })

  test('a tracking added by hand before the address changed says so in its own words, with no void talk', () => {
    draw(view({ trackingBeforeChange: true, shipments: [shipment({ throughShippo: false, labelUrls: [] })] }))
    expect(screen.getByText('This tracking was added before the address changed.')).toBeInTheDocument()
    expect(screen.queryByText(/Void it and buy again/)).toBeNull()
  })

  test('an order with no address data says so up front and cannot ask for prices', () => {
    draw(view({ shipTo: null, addressProblem: 'This order has no address as data. Use Change address, then try again.' }))
    expect(screen.getByText('This order has no address as data. Use Change address, then try again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Get label prices' })).toBeDisabled()
  })

  test('the name the label goes to is shown with the address', () => {
    draw(view({ labelTo: 'Pat on the label' }))
    expect(screen.getByText('Label to: Pat on the label')).toBeInTheDocument()
  })

  test('the shipments come before the buy controls once there is a label', () => {
    draw(view({ shipments: [shipment()] }))
    const group = screen.getByRole('group', { name: 'UPS Ground' })
    const buy = screen.getByRole('button', { name: 'Buy another label' })
    expect(group.compareDocumentPosition(buy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('a voided label\'s refund, by Shippo\'s words (S-N1)', () => {
  const voidedWith = (refund: ShipmentView['refund']) => draw(view({ shipments: [shipment({ status: 'voided', refund })] }))
  // Counted back from the card's own "today" (TODAY, midday in the studio), never from the real clock: counted from the clock, a run three or four days
  // after TODAY put "3 days ago" on TODAY or the day after, the card wrote "today" or "tomorrow", and the test of the written day failed on those days alone
  const ago = (days: number) => new Date(Date.parse(TODAY_MIDDAY) - days * 86_400_000).toISOString()

  test('a label Shippo shows as still good (the refund never registered) is a warning, never a "word for the refund", and Void label asks again (review 2, m11)', async () => {
    vi.mocked(voidLabel).mockResolvedValue({ ok: true, data: undefined })
    voidedWith({ kind: 'standing', day: ago(2), word: 'SUCCESS' })
    expect(screen.getByText('Shippo shows this label as still good. The refund did not register. Void it again, or look at it in Shippo.')).toBeInTheDocument()
    expect(screen.queryByText(/word for the refund/)).toBeNull()
    expect(screen.queryByText(/refund asked|, refunded/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Check refund' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Void label' }))
    expect(voidLabel).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Void this label?' }))
    expect(voidLabel).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('several labels whose refunds differ: each one\'s state is on the card, with the warning and Void label for the one still good (re-review R6)', () => {
    voidedWith({ kind: 'standing', day: ago(2), word: 'SUCCESS', each: 'Label 1: not refunded. Label 2: still good.' })
    expect(screen.getByText('Label 1: not refunded. Label 2: still good.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Void label' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check refund' })).toBeInTheDocument()
  })

  test('REFUNDED: refunded, and no Check refund', () => {
    voidedWith({ kind: 'refunded', day: ago(2), word: null })
    expect(screen.getByText(/Label \$12\.10, refunded/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check refund' })).toBeNull()
  })

  test('pending or queued: refund asked, with the day, and Check refund', () => {
    voidedWith({ kind: 'asked', day: ago(3), word: null })
    expect(screen.getByText(/refund asked [A-Z][a-z]{2} \d+/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check refund' })).toBeInTheDocument()
  })

  test('asked today reads "refund asked today"', () => {
    voidedWith({ kind: 'asked', day: TODAY_MIDDAY, word: null })
    expect(screen.getByText(/refund asked today/)).toBeInTheDocument()
  })

  test('asked more than 14 days ago and not refunded: Ask Shippo', () => {
    voidedWith({ kind: 'overdue', day: ago(20), word: null })
    // a warning Notice, like a rejection, not muted words on the cost line
    expect(screen.getByRole('alert')).toHaveTextContent('Not refunded after 14 days. Ask Shippo.')
  })

  test('rejected: a warning, and the cost line never says refunded or asked', () => {
    voidedWith({ kind: 'rejected', day: ago(1), word: 'REFUNDREJECTED' })
    expect(screen.getByText('Shippo did not refund this label. Look at it in Shippo.')).toBeInTheDocument()
    expect(screen.queryByText(/refunded|refund asked/)).toBeNull()
    expect(screen.getByText('Label $12.10')).toBeInTheDocument()
  })

  test('any other word is shown as Shippo\'s word, never as success', () => {
    voidedWith({ kind: 'other', day: null, word: 'SOMETHINGNEW' })
    expect(screen.getByText(/Shippo's word for the refund: SOMETHINGNEW/)).toBeInTheDocument()
    expect(screen.queryByText(/, refunded/)).toBeNull()
  })
})

describe('a kept record: a released attempt, and a removed tracking (N2, N3)', () => {
  const released = (over: Partial<ShipmentView> = {}) => shipment({ status: 'voided', throughShippo: false, labelUrls: [], trackingNumber: null, costCents: null, released: { day: '2026-12-16', word: null }, email: { state: 'none', words: '', action: null }, ...over })

  test('a released attempt is listed under the shipments with its day and the line to void a label there; the order can buy again', () => {
    draw(view({ shipments: [released()] }))
    expect(screen.getByRole('group', { name: 'Released attempt' })).toBeInTheDocument()
    expect(screen.getByText(/Released attempt, Today\. If a label turns up in Shippo for this order, void it there\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Get label prices' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Void label' })).toBeNull()
  })

  test('Shippo\'s word is shown when a transaction was kept', () => {
    draw(view({ shipments: [released({ released: { day: '2026-12-16', word: 'REFUNDERROR' } })] }))
    expect(screen.getByText(/Shippo's word: REFUNDERROR\./)).toBeInTheDocument()
  })

  test('Check again on it asks; a label that turned up is said loudly and Void label is offered, with two presses', async () => {
    vi.mocked(checkLabelPurchase).mockResolvedValue({ ok: true, data: { message: 'Shippo now shows a label for this attempt. Void it to get it refunded.' } })
    vi.mocked(voidLabel).mockResolvedValue({ ok: true, data: undefined })
    draw(view({ shipments: [released({ releasedFound: true })] }))
    expect(screen.getByText('Shippo now shows a label for this attempt. Void it to get it refunded.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(checkLabelPurchase).toHaveBeenCalledWith({ shipmentId: 's1' })
    await userEvent.click(screen.getByRole('button', { name: 'Void label' }))
    expect(voidLabel).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Void this label?' }))
    expect(voidLabel).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('a removed tracking whose email was sent says the customer holds it, in the words for a removal', () => {
    draw(view({ shipments: [shipment({ status: 'voided', throughShippo: false, labelUrls: [], removed: true, email: { state: 'sent', words: 'Emailed', action: null } })] }))
    expect(screen.getByText('The customer was emailed this tracking before it was removed. Tell them.')).toBeInTheDocument()
    expect(screen.getByText('Removed')).toBeInTheDocument()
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
    expect(within(block).getByRole('link', { name: /Print label/ })).toHaveAttribute('target', '_blank')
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
    await userEvent.click(screen.getByRole('button', { name: 'Void this label?' }))
    expect(voidLabel).toHaveBeenCalledWith({ shipmentId: 's1' })
  })

  test('tracking added by hand and marked delivered has Undo delivered (the mark taken back) beside Remove tracking (the tracking taken off) (re-review R8)', async () => {
    vi.mocked(undoShipmentDelivered).mockResolvedValue({ ok: true, data: undefined })
    draw(view({ state: 'delivered', shipments: [shipment({ status: 'delivered', deliveredDay: '2026-12-16', throughShippo: false, labelUrls: [], removable: 'Remove tracking', undoDelivered: true })] }))
    expect(screen.getByRole('button', { name: 'Remove tracking' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Undo delivered' }))
    await userEvent.click(screen.getByRole('button', { name: 'Undo it?' }))
    expect(undoShipmentDelivered).toHaveBeenCalledWith({ shipmentId: 's1' })
    expect(removeShipment).not.toHaveBeenCalled()
  })

  test('a Shippo label marked delivered has Undo delivered (two presses) and no Void label or Mark delivered; one not delivered has no Undo (review 2, I3)', async () => {
    vi.mocked(undoShipmentDelivered).mockResolvedValue({ ok: true, data: undefined })
    const { unmount } = draw(view({ shipments: [shipment({ status: 'delivered', deliveredDay: '2026-12-16', undoDelivered: true })] }))
    expect(screen.queryByRole('button', { name: 'Void label' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark delivered' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Undo delivered' }))
    expect(undoShipmentDelivered).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Undo it?' }))
    expect(undoShipmentDelivered).toHaveBeenCalledWith({ shipmentId: 's1' })
    unmount()
    // after the undo the row is shipped again: Void label is back, and there is nothing to undo
    draw(view({ shipments: [shipment()] }))
    expect(screen.getByRole('button', { name: 'Void label' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo delivered' })).toBeNull()
  })

  test('a voided shipment shows no tracking link, no label, no void and no email action; the order can buy again', () => {
    draw(view({ shipments: [shipment({ status: 'voided', email: { state: 'none', words: '', action: null } })] }))
    expect(screen.getByText('Voided')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /1ZTRACK/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /Print label/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Void label' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh tracking' })).toBeNull()
    // the order can buy again: behind Buy another label only while another live shipment is there; none here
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
