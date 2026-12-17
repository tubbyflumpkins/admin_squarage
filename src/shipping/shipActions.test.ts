import { requireSectionForAction, AccessError } from '@/auth/access'
import { sendRow } from '@/mail/orderMailLive'
import { database, ensureShippedEmail } from './shipLive'
import { getTransaction, refundLabel, quoteLabel, ShippoError, type Transaction } from './shippo'
import {
  addTrackingByHand, buyShippingLabel, changeShipTo, checkLabelPurchase, getLabelPrices, markHandedOff, markShipmentDelivered, refreshTracking, sendShippedNow, voidLabel,
} from './shipActions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/mail/orderMailLive', () => ({ sendRow: vi.fn() }))
vi.mock('@/settings/queries', () => ({ getShippingSettings: vi.fn(async () => ({ shipFrom: { name: 'Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }, localDelivery: null, handling: { cents: 0 } })) }))
const live = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[][], executed: [] as unknown[], batches: [] as unknown[] }))
vi.mock('./shipLive', () => ({
  // each query takes the next queued answer
  database: vi.fn(() => ({ execute: async (statement: unknown) => (live.executed.push(statement), { rows: live.rows.shift() ?? [] }) })),
  batch: vi.fn(async (statements: unknown) => (live.batches.push(statements), [])),
  ensureShippedEmail: vi.fn(),
  liveBuyDeps: vi.fn(() => {
    throw new Error('the buy rule must not run')
  }),
  sendAfterResponse: vi.fn(),
}))
vi.mock('./shippo', async (actual) => ({ ...(await actual<typeof import('./shippo')>()), quoteLabel: vi.fn(), getTransaction: vi.fn(), refundLabel: vi.fn() }))

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1', state: 'success', trackingNumber: 'T1', trackingUrl: null, labelUrl: null, mark: '', rateId: null, amountCents: null, carrier: null, service: null, trackingStatus: null, trackingDate: null, messages: [], ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireSectionForAction).mockResolvedValue({ id: 'u1', email: 'a@b.test', name: 'A', role: 'admin' })
  live.rows = []
  live.executed = []
  live.batches = []
})

const everyAction: [string, (input: unknown) => Promise<unknown>, unknown][] = [
  ['getLabelPrices', getLabelPrices, { orderId: 'o1', boxes: [{ length: '1', width: '1', height: '1', weight: '1' }] }],
  ['buyShippingLabel', buyShippingLabel, { orderId: 'o1', rateId: 'r', expectedCents: 1, boxCount: 1, emailCustomer: true }],
  ['checkLabelPurchase', checkLabelPurchase, { shipmentId: 's1' }],
  ['voidLabel', voidLabel, { shipmentId: 's1' }],
  ['refreshTracking', refreshTracking, { shipmentId: 's1' }],
  ['markShipmentDelivered', markShipmentDelivered, { shipmentId: 's1' }],
  ['addTrackingByHand', addTrackingByHand, { orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false }],
  ['markHandedOff', markHandedOff, { orderId: 'o1' }],
  ['sendShippedNow', sendShippedNow, { shipmentId: 's1' }],
  ['changeShipTo', changeShipTo, { orderId: 'o1', name: 'P', line1: '1 St', line2: '', city: 'LA', state: 'CA', postalCode: '90012' }],
]

test.each(everyAction)('%s is the Orders section\'s: without it, nothing is read, written, asked of Shippo or mailed', async (_name, action, input) => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  expect(await action(input)).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(live.executed).toEqual([])
  expect(live.batches).toEqual([])
  expect(database).not.toHaveBeenCalled()
  expect(quoteLabel).not.toHaveBeenCalled()
  expect(refundLabel).not.toHaveBeenCalled()
  expect(sendRow).not.toHaveBeenCalled()
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual([['orders']])
})

describe('by hand, and the deliveries with no label', () => {
  test('a tracking address that is not https is refused with its words, before anything is written', async () => {
    const result = await addTrackingByHand({ orderId: 'o1', carrier: 'Freight Co', trackingNumber: 'F1', trackingUrl: 'http://carrier.test/F1', emailCustomer: true })
    expect(result).toEqual({ ok: false, message: 'Check the marked fields.', fields: { trackingUrl: 'The tracking address must start with https://.' } })
    expect(live.executed).toEqual([])
  })

  test('by hand for an order that is not a paid carrier delivery writes nothing', async () => {
    live.rows = [[{ delivery: 'local_delivery', paid: true, cancelled: false, customer_name: 'P', ship_to: null, shipping_service: null, checkout_id: null }]]
    expect(await addTrackingByHand({ orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: 'https://x.test/1', emailCustomer: false })).toEqual({ ok: false, message: 'Tracking can be added to a paid order that ships by carrier.' })
    expect(live.executed).toHaveLength(1)
  })

  test('a carrier order has no hand-off button path: Mark delivered for a shipping order is refused, nothing written', async () => {
    live.rows = [[{ delivery: 'shipping', paid: true, cancelled: false, customer_name: 'P', ship_to: null, shipping_service: 'UPS Ground', checkout_id: null }]]
    expect(await markHandedOff({ orderId: 'o1' })).toEqual({ ok: false, message: 'Only a local delivery or a pickup is marked this way.' })
    expect(live.executed).toHaveLength(1)
  })

  test('a local delivery is marked with its own words; marked again, it says so', async () => {
    live.rows = [[{ delivery: 'local_delivery', paid: true, cancelled: false, customer_name: 'P', ship_to: null, shipping_service: 'Local delivery', checkout_id: null }], [{ id: 's9' }]]
    expect(await markHandedOff({ orderId: 'o1' })).toEqual({ ok: true, data: undefined })
    live.rows = [[{ delivery: 'local_delivery', paid: true, cancelled: false, customer_name: 'P', ship_to: null, shipping_service: 'Local delivery', checkout_id: null }], []]
    expect(await markHandedOff({ orderId: 'o1' })).toEqual({ ok: false, message: 'That is marked already.' })
  })
})

describe('label prices', () => {
  const order = (over: Record<string, unknown> = {}) => [{ delivery: 'shipping', paid: true, cancelled: false, customer_name: 'Pat', ship_to: JSON.stringify({ name: 'Pat', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701' } }), shipping_service: 'UPS Ground', checkout_id: null, ...over }]
  const box = { length: '40', width: '20', height: '8', weight: '35' }

  test('an order that is not a paid carrier delivery gets no prices and Shippo is not asked', async () => {
    for (const over of [{ delivery: 'pickup' }, { paid: false }, { cancelled: true }]) {
      live.rows = [order(over)]
      expect((await getLabelPrices({ orderId: 'o1', boxes: [box] })).ok).toBe(false)
    }
    expect(quoteLabel).not.toHaveBeenCalled()
  })

  test('boxes that are wrong are said, with the box named; Shippo is not asked', async () => {
    live.rows = [order()]
    expect(await getLabelPrices({ orderId: 'o1', boxes: [box, { ...box, weight: '' }] })).toEqual({ ok: false, message: 'Box 2: Enter the weight.' })
    expect(quoteLabel).not.toHaveBeenCalled()
  })

  test('the recipient\'s name and street address, and the studio\'s ship-from, are what Shippo is given; never an email or a phone', async () => {
    live.rows = [order()]
    vi.mocked(quoteLabel).mockResolvedValue({ rates: [{ rateId: 'r1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD', estimatedDays: 5 }] })
    const answer = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(answer.ok).toBe(true)
    const [shipment] = vi.mocked(quoteLabel).mock.calls[0]
    expect(shipment.to).toEqual({ name: 'Pat', street1: '2 Test Ave', city: 'Austin', state: 'TX', zip: '78701' })
    expect(shipment.from).toMatchObject({ name: 'Studio', zip: '90012' })
    expect(shipment.parcels).toEqual([{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }])
    expect(JSON.stringify(shipment)).not.toMatch(/@|email/)
  })

  test('a failure of Shippo is said in words, never with its text or the address', async () => {
    live.rows = [order()]
    vi.mocked(quoteLabel).mockRejectedValue(new ShippoError('timeout'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(answer).toEqual({ ok: false, message: 'Shippo could not be reached. Nothing changed. Try again.' })
    expect(logged.mock.calls.flat().join(' ')).toBe('Shipping: label prices: Shippo: timeout')
    expect(logged.mock.calls.flat().join(' ')).not.toMatch(/Austin|2 Test Ave|78701|Pat/)
    logged.mockRestore()
  })

  test('the customer\'s service is the default when today\'s rates have it; if not, none is picked and the notice says so', async () => {
    const rates = [
      { rateId: 'r1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD' as const, estimatedDays: 5 },
      { rateId: 'r2', carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 2655, currency: 'USD' as const, estimatedDays: 3 },
    ]
    const offers = JSON.stringify({ options: [{ id: 'a', label: 'UPS Ground', kind: 'carrier', amountCents: 1500, carrier: 'UPS', serviceToken: 'ups_ground' }], selectedId: 'a' })
    vi.mocked(quoteLabel).mockResolvedValue({ rates })
    live.rows = [order({ checkout_id: 'c1' }), [{ offers }]]
    const found = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(found).toMatchObject({ ok: true, data: { defaultRateId: 'r1', notice: null } })
    live.rows = [order({ checkout_id: 'c1' }), [{ offers }]]
    vi.mocked(quoteLabel).mockResolvedValue({ rates: [rates[1]] })
    const missing = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(missing).toMatchObject({ ok: true, data: { defaultRateId: null, notice: 'The service the customer chose (UPS Ground) is not offered today. Pick another.' } })
    if (missing.ok) expect(missing.data.rates.map((r) => r.rateId)).toEqual(['r2'])
  })

  test('the cheapest of each service, cheapest first', async () => {
    live.rows = [order()]
    const r = (rateId: string, token: string, amountCents: number) => ({ rateId, carrier: 'UPS', service: token, serviceToken: token, amountCents, currency: 'USD' as const, estimatedDays: null })
    vi.mocked(quoteLabel).mockResolvedValue({ rates: [r('a', 'x', 3000), r('b', 'y', 1000), r('c', 'x', 2000)] })
    const answer = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(answer.ok && answer.data.rates.map((rate) => rate.rateId)).toEqual(['b', 'c'])
  })
})

describe('giving a label back', () => {
  const shipmentRow = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null, ...over }]

  test('Shippo is asked, and only when it accepts is the shipment voided', async () => {
    live.rows = [shipmentRow()]
    vi.mocked(getTransaction).mockResolvedValue(tx())
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(refundLabel).toHaveBeenCalledWith('tx-1')
    expect(live.batches).toHaveLength(1)
  })

  test('a refund Shippo refuses (the label was used) voids nothing and shows its words', async () => {
    live.rows = [shipmentRow()]
    vi.mocked(getTransaction).mockResolvedValue(tx())
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: ['The label was scanned.'] })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'The label was scanned.' })
    expect(live.batches).toEqual([])
  })

  test('Shippo not answering voids nothing', async () => {
    live.rows = [shipmentRow()]
    vi.mocked(getTransaction).mockRejectedValue(new ShippoError('timeout'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await voidLabel({ shipmentId: 's1' })).ok).toBe(false)
    expect(live.batches).toEqual([])
    logged.mockRestore()
  })

  test('every label of a shipment of several boxes is given back, one already given back is not asked twice', async () => {
    live.rows = [shipmentRow({ label_url: JSON.stringify({ labels: ['https://l.test/1', 'https://l.test/2', 'https://l.test/3'], transactions: ['tx-1', 'tx-2', 'tx-3'] }) })]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: id === 'tx-2' ? 'refunded' : 'success' }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect((await voidLabel({ shipmentId: 's1' })).ok).toBe(true)
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-3'])
  })

  test('a voided shipment is voided already (fine); one still being bought is not voided: check it first; a shipment that is gone is said', async () => {
    live.rows = [shipmentRow({ status: 'voided' })]
    expect((await voidLabel({ shipmentId: 's1' })).ok).toBe(true)
    live.rows = [shipmentRow({ status: 'buying', shippo_transaction_id: null })]
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This label is not confirmed yet. Check it first.' })
    live.rows = [[]]
    expect(await voidLabel({ shipmentId: 'zzz' })).toEqual({ ok: false, message: 'That shipment is gone.' })
    expect(refundLabel).not.toHaveBeenCalled()
  })
})

describe('"Send now"', () => {
  const shipmentRow = (status: string) => [{ id: 's1', order_id: 'o1', status, shippo_transaction_id: null, label_url: null }]

  test('a voided shipment is refused: no email row is made and nothing is sent', async () => {
    live.rows = [shipmentRow('voided')]
    expect(await sendShippedNow({ shipmentId: 's1' })).toEqual({ ok: false, message: 'A voided label has no email to send.' })
    expect(ensureShippedEmail).not.toHaveBeenCalled()
    expect(sendRow).not.toHaveBeenCalled()
  })

  test('one not confirmed is refused too', async () => {
    live.rows = [shipmentRow('buying')]
    expect((await sendShippedNow({ shipmentId: 's1' })).ok).toBe(false)
    expect(sendRow).not.toHaveBeenCalled()
  })

  test('a live shipment gets its email row (made if it has none) and the one guarded sender sends it; its words are the answer', async () => {
    live.rows = [shipmentRow('shipped')]
    vi.mocked(ensureShippedEmail).mockResolvedValue('e1')
    vi.mocked(sendRow).mockResolvedValue({ kind: 'held' })
    expect(await sendShippedNow({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
    expect(sendRow).toHaveBeenCalledWith('e1')
  })

  test('an order with no email address has nothing to send', async () => {
    live.rows = [shipmentRow('shipped')]
    vi.mocked(ensureShippedEmail).mockResolvedValue(null)
    expect(await sendShippedNow({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This order has no email address.' })
  })
})

describe('tracking', () => {
  const row = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null, ...over }]

  test('the carrier\'s word moves the shipment; no news changes nothing; by hand there is nothing to ask', async () => {
    live.rows = [row(), []]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'TRANSIT' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'On its way.' } })
    expect(live.executed).toHaveLength(2)
    live.rows = [row()]
    live.executed = []
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet.' } })
    expect(live.executed).toHaveLength(1)
    live.rows = [row({ shippo_transaction_id: null })]
    expect((await refreshTracking({ shipmentId: 's1' })).ok).toBe(false)
  })

  test('delivered by hand: a voided shipment cannot be', async () => {
    live.rows = [[], row({ status: 'voided' })]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'A voided shipment cannot be marked delivered.' })
  })
})

test('the address change writes one statement: data and text together', async () => {
  live.rows = [[{ id: 'o1' }]]
  expect(await changeShipTo({ orderId: 'o1', name: 'Pat', line1: '9 New St', line2: '', city: 'Austin', state: 'tx', postalCode: '78701' })).toEqual({ ok: true, data: undefined })
  expect(live.executed).toHaveLength(1)
  expect(await changeShipTo({ orderId: 'o1', name: 'Pat', line1: '9 New St', line2: '', city: 'Austin', state: 'Texas', postalCode: '78701' })).toMatchObject({ ok: false, fields: { state: 'Write the two-letter state.' } })
  expect(live.executed).toHaveLength(1)
})
