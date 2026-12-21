import { requireSectionForAction, AccessError } from '@/auth/access'
import { sendRow } from '@/mail/orderMailLive'
import { database, ensureShippedEmail } from './shipLive'
import { getTransaction, listLabelsOf, refundLabel, quoteLabel, ShippoError, SHIPPO_TIMEOUT_MS, type Transaction } from './shippo'
import { checkPurchase, checkReleased, releaseUnconfirmed } from './buy'
import { decodeLabels, labelsShort, offersCheckRefund, refundViewOf } from './labels'
import {
  addTrackingByHand, buyShippingLabel, checkLabelPurchase, getLabelPrices, markShipmentDelivered, readShipmentLabels, refreshTracking, releaseLabelAttempt, removeShipment, sendShippedNow, undoShipmentDelivered, voidLabel,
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
const settingsFake = vi.hoisted(() => ({ email: undefined as string | undefined }))
vi.mock('@/settings/queries', () => ({ getShippingSettings: vi.fn(async () => ({ shipFrom: { name: 'Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100', ...(settingsFake.email === undefined ? {} : { email: settingsFake.email }) }, localDelivery: null, handling: { cents: 0 } })) }))
const live = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[][], executed: [] as unknown[], batches: [] as unknown[], batchAnswers: [] as { rows: Record<string, unknown>[] }[][] }))
vi.mock('./shipLive', () => ({
  // each query takes the next queued answer
  database: vi.fn(() => ({ execute: async (statement: unknown) => (live.executed.push(statement), { rows: live.rows.shift() ?? [] }) })),
  batch: vi.fn(async (statements: unknown) => (live.batches.push(statements), live.batchAnswers.shift() ?? [])),
  ensureShippedEmail: vi.fn(),
  liveBuyDeps: vi.fn(() => ({})),
  sendAfterResponse: vi.fn(),
}))
vi.mock('./shippo', async (actual) => ({ ...(await actual<typeof import('./shippo')>()), quoteLabel: vi.fn(), getTransaction: vi.fn(), refundLabel: vi.fn(), listLabelsOf: vi.fn() }))
const buyDeps = vi.hoisted(() => ({ calls: [] as unknown[] }))
vi.mock('./buy', async (actual) => ({ ...(await actual<typeof import('./buy')>()), buyLabel: vi.fn(async (input: unknown) => (buyDeps.calls.push(input), { ok: true, shipmentId: 's', emailId: null, outcome: 'saved' })), releaseUnconfirmed: vi.fn(async () => ({ ok: true, shipmentId: 's1', emailId: null, outcome: 'released' })), checkReleased: vi.fn(async () => ({ ok: true, shipmentId: 's1', emailId: null, outcome: 'found' })), checkPurchase: vi.fn(async () => ({ ok: true, shipmentId: 's1', emailId: null, outcome: 'saved' })) }))

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1', state: 'success', trackingNumber: 'T1', trackingUrl: null, labelUrl: null, mark: '', rateId: null, amountCents: null, carrier: null, service: null, trackingStatus: null, trackingDate: null, messages: [], word: 'SUCCESS', ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireSectionForAction).mockResolvedValue({ id: 'u1', email: 'a@b.test', name: 'A', role: 'admin' })
  live.rows = []
  live.executed = []
  live.batches = []
  live.batchAnswers = []
  settingsFake.email = undefined
  buyDeps.calls = []
  // Shippo's own list of a shipment's labels: the one label asked for, unless a test says more
  vi.mocked(listLabelsOf).mockImplementation(async (id) => [tx({ id })])
})

const everyAction: [string, (input: unknown) => Promise<unknown>, unknown][] = [
  ['getLabelPrices', getLabelPrices, { orderId: 'o1', boxes: [{ length: '1', width: '1', height: '1', weight: '1' }] }],
  ['buyShippingLabel', buyShippingLabel, { orderId: 'o1', rateId: 'r', expectedCents: 1, boxes: [{ length: '1', width: '1', height: '1', weight: '1' }], known: 0, emailCustomer: true }],
  ['releaseLabelAttempt', releaseLabelAttempt, { shipmentId: 's1' }],
  ['removeShipment', removeShipment, { shipmentId: 's1' }],
  ['checkLabelPurchase', checkLabelPurchase, { shipmentId: 's1' }],
  ['voidLabel', voidLabel, { shipmentId: 's1' }],
  ['refreshTracking', refreshTracking, { shipmentId: 's1' }],
  ['readShipmentLabels', readShipmentLabels, { shipmentId: 's1' }],
  ['markShipmentDelivered', markShipmentDelivered, { shipmentId: 's1' }],
  ['undoShipmentDelivered', undoShipmentDelivered, { shipmentId: 's1' }],
  ['addTrackingByHand', addTrackingByHand, { orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false }],
  ['sendShippedNow', sendShippedNow, { shipmentId: 's1' }],
]

test.each(everyAction)('%s is the Orders section\'s: without it, nothing is read, written, asked of Shippo or mailed', async (_name, action, input) => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  expect(await action(input)).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(live.executed).toEqual([])
  expect(live.batches).toEqual([])
  expect(database).not.toHaveBeenCalled()
  expect(quoteLabel).not.toHaveBeenCalled()
  expect(refundLabel).not.toHaveBeenCalled()
  expect(listLabelsOf).not.toHaveBeenCalled()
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
})

describe('label prices', () => {
  const order = (over: Record<string, unknown> = {}) => [{ delivery: 'shipping', paid: true, cancelled: false, customer_name: 'Pat', ship_to: JSON.stringify({ name: 'Pat', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701' } }), shipping_service: 'UPS Ground', checkout_id: null, ...over }]
  const box = { length: '40', width: '20', height: '8', weight: '35' }

  test('an order that is not a paid carrier delivery gets no prices and Shippo is not asked', async () => {
    for (const over of [{ delivery: 'pickup' }, { paid: false }, { cancelled: true }]) {
      live.rows = [order(over)]
      expect(await getLabelPrices({ orderId: 'o1', boxes: [box] })).toEqual({ ok: false, message: 'This order cannot get a label now. It must be paid, not cancelled, not refunded, and a carrier delivery.' })
    }
    expect(quoteLabel).not.toHaveBeenCalled()
  })

  test('boxes that are wrong are said, with the box named; Shippo is not asked', async () => {
    live.rows = [order()]
    expect(await getLabelPrices({ orderId: 'o1', boxes: [box, { ...box, weight: '' }] })).toEqual({ ok: false, message: 'Box 2: Enter the weight.' })
    expect(quoteLabel).not.toHaveBeenCalled()
  })

  test('more than 10 boxes can be priced, up to the 20 the card offers: each box is checked by the box rule, the count by the label\'s own limit (review 2, m5)', async () => {
    live.rows = [order()]
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [{ rateId: 'r1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, shipmentId: 'shp-1', currency: 'USD', estimatedDays: 5 }] })
    expect((await getLabelPrices({ orderId: 'o1', boxes: Array.from({ length: 11 }, () => box) })).ok).toBe(true)
    expect(vi.mocked(quoteLabel).mock.calls[0][0].parcels).toHaveLength(11)
    live.rows = [order()]
    expect((await getLabelPrices({ orderId: 'o1', boxes: Array.from({ length: 20 }, () => box) })).ok).toBe(true)
    // a wrong box among many is still named, and 21 is still refused, before Shippo is asked
    vi.mocked(quoteLabel).mockClear()
    live.rows = [order()]
    expect(await getLabelPrices({ orderId: 'o1', boxes: [...Array.from({ length: 11 }, () => box), { ...box, length: '200' }] })).toEqual({ ok: false, message: 'Box 12: Too big for UPS or FedEx. Use Freight, or enter the flat-packed boxes.' })
    expect(await getLabelPrices({ orderId: 'o1', boxes: Array.from({ length: 21 }, () => box) })).toMatchObject({ ok: false, message: 'Check the marked fields.' })
    expect(quoteLabel).not.toHaveBeenCalled()
  })

  test('the recipient\'s name and street address, and the studio\'s ship-from, are what Shippo is given; never an email or a phone', async () => {
    live.rows = [order()]
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [{ rateId: 'r1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, shipmentId: 'shp-1', currency: 'USD', estimatedDays: 5 }] })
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
      { rateId: 'r1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, shipmentId: 'shp-1', currency: 'USD' as const, estimatedDays: 5 },
      { rateId: 'r2', carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 2655, shipmentId: 'shp-1', currency: 'USD' as const, estimatedDays: 3 },
    ]
    const offers = JSON.stringify({ options: [{ id: 'a', label: 'UPS Ground', kind: 'carrier', amountCents: 1500, carrier: 'UPS', serviceToken: 'ups_ground' }], selectedId: 'a' })
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates })
    live.rows = [order({ checkout_id: 'c1' }), [{ offers }]]
    const found = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(found).toMatchObject({ ok: true, data: { defaultRateId: 'r1', notice: null } })
    live.rows = [order({ checkout_id: 'c1' }), [{ offers }]]
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [rates[1]] })
    const missing = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(missing).toMatchObject({ ok: true, data: { defaultRateId: null, notice: 'The service the customer chose (UPS Ground) is not offered today. Pick another.' } })
    if (missing.ok) expect(missing.data.rates.map((r) => r.rateId)).toEqual(['r2'])
  })

  test('the cheapest of each service, cheapest first', async () => {
    live.rows = [order()]
    const r = (rateId: string, token: string, amountCents: number) => ({ rateId, carrier: 'UPS', service: token, serviceToken: token, amountCents, shipmentId: 'shp-1', currency: 'USD' as const, estimatedDays: null })
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [r('a', 'x', 3000), r('b', 'y', 1000), r('c', 'x', 2000)] })
    const answer = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(answer.ok && answer.data.rates.map((rate) => rate.rateId)).toEqual(['b', 'c'])
  })
})

describe('USPS without the studio\'s email, an empty answer, and a carrier not switched on (F3, F4)', () => {
  const order = () => [{ delivery: 'shipping', paid: true, cancelled: false, refunded: false, customer_name: 'Pat', ship_to: JSON.stringify({ name: 'Pat', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701' } }), shipping_service: null, checkout_id: null }]
  const box = { length: '40', width: '20', height: '8', weight: '35' }
  const two = [
    { rateId: 'r1', shipmentId: 's', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD' as const, estimatedDays: 5 },
    { rateId: 'r2', shipmentId: 's', carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 2655, currency: 'USD' as const, estimatedDays: 3 },
  ]

  test('with no studio email a USPS service is listed and marked as needing it; with one it is not marked', async () => {
    live.rows = [order()]
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: two })
    const without = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(without.ok && without.data.rates.map((r) => [r.carrier, r.needsEmail])).toEqual([['UPS', false], ['USPS', true]])
    settingsFake.email = 'studio@example.test'
    live.rows = [order()]
    const withEmail = await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(withEmail.ok && withEmail.data.rates.every((r) => r.needsEmail === false)).toBe(true)
  })

  test('the buy is handed whether the studio has an email: the server decides', async () => {
    live.rows = [order()]
    await buyShippingLabel({ orderId: 'o1', rateId: 'r', expectedCents: 1, boxes: [box], known: 0, emailCustomer: false })
    expect((buyDeps.calls[0] as { studioEmail: boolean }).studioEmail).toBe(false)
    settingsFake.email = 'studio@example.test'
    live.rows = [order()]
    await buyShippingLabel({ orderId: 'o1', rateId: 'r', expectedCents: 1, boxes: [box], known: 0, emailCustomer: false })
    expect((buyDeps.calls[1] as { studioEmail: boolean }).studioEmail).toBe(true)
  })

  test('an answer with no rates and no reason is asked once more after a short wait; a second empty one says so in words', async () => {
    vi.useFakeTimers()
    try {
      live.rows = [order()]
      vi.mocked(quoteLabel).mockResolvedValueOnce({ messages: [], rates: [] }).mockResolvedValueOnce({ messages: [], rates: two })
      const pending = getLabelPrices({ orderId: 'o1', boxes: [box] })
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).ok).toBe(true)
      expect(quoteLabel).toHaveBeenCalledTimes(2)
      vi.mocked(quoteLabel).mockClear()
      live.rows = [order()]
      vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [] })
      const empty = getLabelPrices({ orderId: 'o1', boxes: [box] })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await empty).toEqual({ ok: false, message: 'Shippo sent no prices this time. Try again. If it keeps happening, check the address and the boxes.' })
      expect(quoteLabel).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([
    'UPS: The request timed out.',
    'The service is temporarily unavailable. Please try again later.',
    'Service unavailable for this destination.',
    'Unknown destination.',
  ])('an empty answer is asked once more whatever reason Shippo gave (%s): no list of words decides it, and the second answer\'s prices are shown (re-review R11)', async (reason) => {
    vi.useFakeTimers()
    try {
      live.rows = [order()]
      vi.mocked(quoteLabel).mockResolvedValueOnce({ messages: [reason], rates: [] }).mockResolvedValueOnce({ messages: [], rates: two })
      const pending = getLabelPrices({ orderId: 'o1', boxes: [box] })
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).ok).toBe(true)
      expect(quoteLabel).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each(['UPS: The request timed out.', 'Unknown destination.'])('still empty the second time: said once, in one wording that claims nothing of why, with Shippo\'s own words after it (%s)', async (reason) => {
    vi.useFakeTimers()
    try {
      live.rows = [order()]
      vi.mocked(quoteLabel).mockResolvedValue({ messages: [reason], rates: [] })
      const pending = getLabelPrices({ orderId: 'o1', boxes: [box] })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await pending).toEqual({ ok: false, message: `Shippo sent no prices for that address and those boxes. Shippo said: ${reason}` })
      expect(quoteLabel).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('refunded, and what a buy is sent with (I1, C1)', () => {
  const row = (over: Record<string, unknown> = {}) => [{ delivery: 'shipping', paid: true, cancelled: false, refunded: false, customer_name: 'Pat', ship_to: JSON.stringify({ name: 'Pat', address: { line1: '2 Test Ave', line2: 'Apt 4', city: 'Austin', state: 'tx', postal_code: '78701' } }), shipping_service: 'UPS Ground', checkout_id: null, ...over }]
  const box = { length: '40', width: '20', height: '8', weight: '35' }
  const press = { orderId: 'o1', rateId: 'r1', expectedCents: 1210, boxes: [box], known: 0, emailCustomer: true }

  test('a fully refunded order reaches Shippo for nothing: no prices, no purchase, no tracking by hand', async () => {
    live.rows = [row({ refunded: true })]
    expect(await getLabelPrices({ orderId: 'o1', boxes: [box] })).toEqual({ ok: false, message: 'This order was refunded. No label can be bought.' })
    live.rows = [row({ refunded: true })]
    expect(await buyShippingLabel(press)).toEqual({ ok: false, message: 'This order was refunded. No label can be bought.' })
    live.rows = [row({ refunded: true })]
    expect(await addTrackingByHand({ orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false })).toEqual({ ok: false, message: 'This order was refunded. Tracking cannot be added.' })
    expect(quoteLabel).not.toHaveBeenCalled()
    expect(buyDeps.calls).toEqual([])
  })

  test('the buy is handed the order\'s own address as it is now, the boxes typed and the shipments the page showed; Shippo\'s count of boxes, not the browser\'s', async () => {
    live.rows = [row()]
    await buyShippingLabel({ ...press, known: 1 })
    expect(buyDeps.calls).toEqual([
      {
        orderId: 'o1', rateId: 'r1', expectedCents: 1210, known: 1, emailCustomer: true, studioEmail: false,
        expected: { to: { name: 'Pat', street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701' }, parcels: [{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }] },
      },
    ])
    expect(Object.keys(buyDeps.calls[0] as object)).not.toContain('boxCount')
  })

  test('boxes that are wrong or an order with no usable address buy nothing', async () => {
    live.rows = [row()]
    expect(await buyShippingLabel({ ...press, boxes: [{ ...box, weight: '' }] })).toEqual({ ok: false, message: 'Box 1: Enter the weight.' })
    live.rows = [row({ ship_to: null })]
    expect(await buyShippingLabel(press)).toEqual({ ok: false, message: 'This order has no address as data. Use Edit on the Customer card, then try again.' })
    expect(buyDeps.calls).toEqual([])
  })

  test('the quote is marked with this order, so a rate can be tied to it', async () => {
    live.rows = [row()]
    vi.mocked(quoteLabel).mockResolvedValue({ messages: [], rates: [{ rateId: 'r1', shipmentId: 'shp-1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD', estimatedDays: 5 }] })
    await getLabelPrices({ orderId: 'o1', boxes: [box] })
    expect(vi.mocked(quoteLabel).mock.calls[0][0].mark).toBe('squarage-order:o1')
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
    // the day the refund was asked is kept in the stored labels, for "refund asked <day>" and the 14 days
    // ... in the SAME statement as the void, never a second one after it
    expect(JSON.stringify(live.batches[0])).toContain('askedAt')
    expect(live.executed).toHaveLength(1)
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
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo could not be reached. Nothing changed. Try again.' })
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

describe('a partial void, and a shipment with no label (I5, M1)', () => {
  const three = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: JSON.stringify({ labels: ['https://l.test/1', 'https://l.test/2', 'https://l.test/3'], transactions: ['tx-1', 'tx-2', 'tx-3'], boxes: 3 }), ...over }]

  test('three labels, the second refused: the first and third are given back, the shipment is NOT voided, and the words and the row say 2 of 3', async () => {
    live.rows = [three()]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockImplementation(async (id) => (id === 'tx-2' ? { kind: 'refused', messages: ['Used.'] } : { kind: 'accepted' }))
    const answer = await voidLabel({ shipmentId: 's1' })
    expect(answer).toEqual({ ok: false, message: '2 of 3 labels refunded. Void again to finish. Label 2: Used.' })
    expect(live.batches).toEqual([])
    // what is remembered, in the stored labels
    const saved = live.executed.at(-1) as { queryChunks: unknown[] }
    expect(JSON.stringify(saved)).toContain('refunded')
    expect(JSON.stringify(saved)).toContain('tx-1')
    expect(JSON.stringify(saved)).toContain('tx-3')
  })

  test('after a partial void only the labels that still stand can be printed: the refunded ones\' files leave the record (review 2, m7)', async () => {
    live.rows = [three()]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, labelUrl: `https://l.test/${id.slice(3)}` }))
    vi.mocked(refundLabel).mockImplementation(async (id) => (id === 'tx-2' ? { kind: 'refused', messages: ['Used.'] } : { kind: 'accepted' }))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: '2 of 3 labels refunded. Void again to finish. Label 2: Used.' })
    const saved = JSON.stringify(live.executed.at(-1))
    expect(saved).toContain('https://l.test/2')
    expect(saved).not.toContain('https://l.test/1')
    expect(saved).not.toContain('https://l.test/3')
    // the statement is the live-shipment one (review 2, m8)
    expect(saved).toContain("status not in ('buying', 'voided')")
  })

  test('a label whose state could not be read this press keeps every file on record (nothing is dropped on a guess)', async () => {
    live.rows = [three()]
    vi.mocked(getTransaction).mockImplementation(async (id) => {
      if (id === 'tx-2') throw new ShippoError('timeout')
      return tx({ id, labelUrl: `https://l.test/${id.slice(3)}` })
    })
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: '2 of 3 labels refunded. Void again to finish. Label 2: Shippo could not be reached. Nothing changed. Try again.' })
    const saved = JSON.stringify(live.executed.at(-1))
    for (const n of [1, 2, 3]) expect(saved).toContain(`https://l.test/${n}`)
    logged.mockRestore()
  })

  test('the retry asks only for the rest, and voids once every label is back', async () => {
    live.rows = [three({ label_url: JSON.stringify({ labels: ['a', 'b', 'c'], transactions: ['tx-1', 'tx-2', 'tx-3'], boxes: 3, refunded: ['tx-1', 'tx-3'] }) })]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-2'])
    expect(live.batches).toHaveLength(1)
  })

  test('Shippo not answering on one label is said for that label, and the others still go', async () => {
    live.rows = [three()]
    vi.mocked(getTransaction).mockImplementation(async (id) => {
      if (id === 'tx-2') throw new ShippoError('timeout')
      return tx({ id })
    })
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: '2 of 3 labels refunded. Void again to finish. Label 2: Shippo could not be reached. Nothing changed. Try again.' })
    logged.mockRestore()
  })

  test('a shipment with no Shippo label (by hand, a delivery done) is not voided: it has no Shippo call and the word is Remove', async () => {
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: null, label_url: null }]]
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This shipment has no label to void. Use Remove tracking.' })
    expect(refundLabel).not.toHaveBeenCalled()
    expect(live.batches).toEqual([])
  })

  test('Remove tracking / Undo delivered sets a shipment with no label to voided (one batch, nothing deleted), and refuses one that has one or is being bought', async () => {
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: null, label_url: null }]]
    expect(await removeShipment({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(live.batches).toHaveLength(1)
    expect(refundLabel).not.toHaveBeenCalled()
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null }]]
    expect(await removeShipment({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This one has a Shippo label. Void it instead.' })
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'buying', shippo_transaction_id: null, label_url: null }]]
    expect(await removeShipment({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This label is not confirmed yet. Check it first.' })
    expect(live.batches).toHaveLength(1)
  })
})

describe('several boxes saved with fewer labels than boxes: every act reads Shippo\'s own list first (review 2, I2)', () => {
  // exactly what a two-box purchase stores when its one read of the other label failed or came back short
  const SHORT = JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx-1'], boxes: 2 })
  const short = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: SHORT, ...over }]
  const both = () => [tx({ id: 'tx-1', labelUrl: 'https://l.test/1.pdf' }), tx({ id: 'tx-2', labelUrl: 'https://l.test/2.pdf' })]
  const text = (statement: unknown) => JSON.stringify(statement)

  test('Void asks a refund for EVERY label Shippo holds for the rate, not the one on record, and only then is the shipment voided, with both on record', async () => {
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(both())
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(listLabelsOf).toHaveBeenCalledWith('tx-1')
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-2'])
    // what was learned is saved at once, before any refund is asked (compare and set on what was read)
    expect(text(live.executed[1])).toContain('tx-2')
    expect(text(live.executed[1])).toContain('is not distinct from')
    // and the void's own statement holds both as refunded
    expect(live.batches).toHaveLength(1)
    const voided = text(live.batches[0])
    expect(voided).toMatch(/refunded[^\]]*tx-1[^\]]*tx-2/)
  })

  test('the list cannot be read: the void is refused with words that say why, no refund is asked, nothing is written or marked', async () => {
    live.rows = [short()]
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('server', 500))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: "Shippo could not list this shipment's labels. Nothing was voided. Try again." })
    expect(refundLabel).not.toHaveBeenCalled()
    expect(getTransaction).not.toHaveBeenCalled()
    expect(live.executed).toHaveLength(1)
    expect(live.batches).toEqual([])
    expect(logged.mock.calls.flat().join(' ')).toBe('Shipping: void list: Shippo: server (500)')
    logged.mockRestore()
  })

  test('a record that does not know it is short (one address, no number of boxes) is read from Shippo\'s list all the same: a void never trusts the record alone', async () => {
    live.rows = [short({ label_url: 'https://l.test/1.pdf' }), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(both())
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect((await voidLabel({ shipmentId: 's1' })).ok).toBe(true)
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-2'])
    // and an unreadable list refuses that one too
    live.rows = [short({ label_url: 'https://l.test/1.pdf' })]
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('timeout'))
    vi.mocked(refundLabel).mockClear()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: "Shippo could not list this shipment's labels. Nothing was voided. Try again." })
    expect(refundLabel).not.toHaveBeenCalled()
    logged.mockRestore()
  })

  test('Shippo\'s whole list holds fewer labels than boxes and none is being made: each listed one is asked, the shipment IS voided, and the record still says 1 of 2 (re-review R10)', async () => {
    live.rows = [short()]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', labelUrl: 'https://l.test/1.pdf' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1'])
    // nothing was learned, so nothing is written before the void's own batch
    expect(live.executed).toHaveLength(1)
    expect(live.batches).toHaveLength(1)
    const stored = /\{\\"labels[^}]*\}/.exec(text(live.batches[0]))?.[0].replace(/\\"/g, '"')
    expect(JSON.parse(stored!)).toMatchObject({ transactions: ['tx-1'], boxes: 2, refunded: ['tx-1'], askedAt: expect.any(String) })
  })

  test('Check refund on a shipment voided short keeps reading Shippo\'s list, also once the one refund is final: a label listed late is found (re-review R2)', async () => {
    const settled = JSON.stringify({ labels: [], transactions: ['tx-1'], boxes: 2, refunded: ['tx-1'], settled: true, askedAt: '2026-12-15T10:00:00.000Z' })
    const row = [{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: settled }]
    // still one in the list: final for it, and the words say the list is still short
    live.rows = [row]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refunded', word: 'REFUNDED' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'The refund is final. Shippo still lists 1 of 2 labels.' } })
    expect(listLabelsOf).toHaveBeenCalledWith('tx-1')
    // three boxes, one failed at Shippo, one label not listed: the count is of the labels that can exist, so "1 of 2", never "1 of 3" (re-review 2, S5)
    live.rows = [[{ ...row[0], label_url: JSON.stringify({ labels: [], transactions: ['tx-1'], boxes: 3, refunded: ['tx-1'], settled: true, failed: 1, askedAt: '2026-12-15T10:00:00.000Z' }) }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-9', state: 'failed', word: 'ERROR' })])
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'The refund is final. Shippo still lists 1 of 2 labels.' } })
    // the second label is listed now, and stands: on record, no longer "final", and said
    live.rows = [row, [{ id: 's1' }], [{ id: 's1' }]]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refunded', word: 'REFUNDED' }) : tx({ id })))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Label 1: refunded. Label 2: still good. Void it again, or look at it in Shippo.' } })
    const saved = text(live.executed.at(-1))
    expect(saved).toContain('tx-2')
    expect(saved).toContain('SUCCESS')
    expect(saved).not.toContain('settled')
    // a whole record whose refund is final is not read again
    vi.mocked(listLabelsOf).mockClear()
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], settled: true }) }]]
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'The refund is final.' } })
    expect(listLabelsOf).not.toHaveBeenCalled()
  })

  test('a listed label that carries ANOTHER shipment\'s mark is not this one\'s: never put on its record, never given back from it; one with no mark (as Shippo\'s other pieces have) is taken (re-review R3)', async () => {
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', mark: 'squarage-shipment:s1' }), tx({ id: 'tx-9', mark: 'squarage-shipment:another-row' }), tx({ id: 'tx-2', mark: '' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-2'])
    expect(text(live.executed[1])).not.toContain('tx-9')
    expect(text(live.batches[0])).not.toContain('tx-9')
    // nor does one of another row still being made hold this void back
    live.rows = [short(), [{ id: 's1' }]]
    live.batches = []
    vi.mocked(refundLabel).mockClear()
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1' }), tx({ id: 'tx-9', state: 'waiting', word: 'WAITING', mark: 'squarage-shipment:another-row' }), tx({ id: 'tx-2' })])
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(live.batches).toHaveLength(1)
    // the shipment's own first transaction is its own whatever it is marked (it is read by the id the row holds)
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(refundLabel).mockClear()
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', mark: 'squarage-shipment:an-older-id' }), tx({ id: 'tx-2' })])
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-2'])
  })

  test('a label of the shipment still being made: the made one is asked, the shipment is NOT voided, and the words say why', async () => {
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1' }), tx({ id: 'tx-2', state: 'waiting', word: 'WAITING' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: '1 of 2 labels refunded. Void again to finish. Shippo has not finished making a label of this shipment. Void again in a minute.' })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1'])
    expect(live.batches).toEqual([])
    // the refund that was asked is remembered
    expect(text(live.executed.at(-1))).toMatch(/refunded[^\]]*tx-1/)
  })

  test('the second label refused: the shipment is not voided and the words count Shippo\'s labels, 1 of 2', async () => {
    live.rows = [short(), [{ id: 's1' }], [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(both())
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockImplementation(async (id) => (id === 'tx-2' ? { kind: 'refused', messages: ['Used.'] } : { kind: 'accepted' }))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: '1 of 2 labels refunded. Void again to finish. Label 2: Used.' })
    expect(live.batches).toEqual([])
  })

  test('Refresh tracking reads the list first and saves the other label, then the tracking; the words say every label is here', async () => {
    live.rows = [short(), [{ id: 's1' }], [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(both())
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'TRANSIT' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'On its way. All 2 labels are here now.' } })
    expect(text(live.executed[1])).toContain('https://l.test/2.pdf')
    expect(text(live.executed[1])).toContain('tx-2')
  })

  test('Refresh tracking when the list cannot be read: the tracking still moves, and the words say the labels are still short', async () => {
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('server', 500))
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet. Still 1 of 2 labels. Shippo could not list them.' } })
    expect(live.executed).toHaveLength(1)
    logged.mockRestore()
  })

  test('a whole record is not read again by Refresh tracking', async () => {
    live.rows = [short({ label_url: JSON.stringify({ labels: ['a', 'b'], transactions: ['tx-1', 'tx-2'], boxes: 2 }) })]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet.' } })
    expect(listLabelsOf).not.toHaveBeenCalled()
  })

  test('the rest of the labels failed at Shippo (no label was made): said as that, never "paid for", remembered, and not read again at every Refresh tracking (re-review R5)', async () => {
    const failedList = [tx({ id: 'tx-1' }), tx({ id: 'tx-2', state: 'failed', word: 'ERROR' })]
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(failedList)
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo made 1 of 2 labels. It lists the other as failed. That box has no label. To ship it, buy another label for that box alone.' })
    expect(text(live.executed[1])).toMatch(/failed[^,}]*1/)
    // Refresh tracking on a record that knows it: the tracking goes on, and the list is not asked for again
    const known = JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx-1'], boxes: 2, failed: 1 })
    live.rows = [short({ label_url: known })]
    vi.mocked(listLabelsOf).mockClear()
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet.' } })
    expect(listLabelsOf).not.toHaveBeenCalled()
    // on a record that does not know it yet, Refresh tracking learns it and says it
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(failedList)
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet. Shippo made 1 of 2 labels. It lists the other as failed.' } })
    // a void of it is whole: the one made label is given back and the shipment is voided; a voided one whose refund is final is done being checked
    live.rows = [short({ label_url: known })]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: JSON.stringify({ labels: [], transactions: ['tx-1'], boxes: 2, failed: 1, refunded: ['tx-1'], settled: true }) }]]
    vi.mocked(listLabelsOf).mockClear()
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'The refund is final.' } })
    expect(listLabelsOf).not.toHaveBeenCalled()
  })

  test('"Read labels again": the rest is read and saved; still short, unreadable and nothing to read are each said', async () => {
    live.rows = [short(), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue(both())
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'All 2 labels are here now.' } })
    expect(text(live.executed[1])).toContain('tx-2')

    live.rows = [short()]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1' }), tx({ id: 'tx-2', state: 'waiting' })])
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo lists 1 of 2 labels. Try again in a minute, or look in Shippo.' })
    expect(live.executed).toHaveLength(1)

    live.rows = [short()]
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('network'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: "Shippo could not list this shipment's labels. Nothing changed. Try again." })
    logged.mockRestore()

    vi.mocked(listLabelsOf).mockClear()
    live.rows = [short({ status: 'buying', shippo_transaction_id: null, label_url: null })]
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This label is not confirmed yet. Check it first.' })
    live.rows = [short({ shippo_transaction_id: null, label_url: null })]
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This shipment has no Shippo label to read.' })
    live.rows = [[]]
    expect(await readShipmentLabels({ shipmentId: 's1' })).toEqual({ ok: false, message: 'That shipment is gone.' })
    expect(listLabelsOf).not.toHaveBeenCalled()
  })
})

describe('a released attempt (N2)', () => {
  const kept = (extra: Record<string, unknown> = {}) => JSON.stringify({ labels: [], transactions: [], released: { at: '2026-12-16T10:00:00.000Z', by: 'u1' }, ...extra })
  const row = (label: string, status = 'voided', tx: string | null = null) => [{ id: 's1', order_id: 'o1', status, shippo_transaction_id: tx, label_url: label }]

  test('the release is handed the signed-in user\'s id, and says it kept a record', async () => {
    expect(await releaseLabelAttempt({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Released, and kept as a record. You can get label prices again.' } })
    expect(vi.mocked(releaseUnconfirmed).mock.calls[0][1]).toBe('u1')
  })

  test('a second release says what is true, not that a label was saved (m2)', async () => {
    vi.mocked(releaseUnconfirmed).mockResolvedValueOnce({ ok: true, shipmentId: 's1', emailId: null, outcome: 'unchanged' })
    expect(await releaseLabelAttempt({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Nothing changed. This attempt is not waiting any more.' } })
  })

  test('Check again on a released attempt looks for the attempt\'s label and says it loudly when one is there; on a live row it is the ordinary check', async () => {
    live.rows = [row(kept())]
    expect(await checkLabelPurchase({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Shippo now shows a label for this attempt. Void it to get it refunded.' } })
    expect(checkReleased).toHaveBeenCalled()
    expect(checkPurchase).not.toHaveBeenCalled()
    live.rows = [row(null as unknown as string, 'buying')]
    await checkLabelPurchase({ shipmentId: 's1' })
    expect(checkPurchase).toHaveBeenCalled()
  })

  test('a label that turned up is refunded by Void label; the record stays voided, nothing is announced, and every refund is remembered', async () => {
    live.rows = [row(kept({ transactions: ['tx-8', 'tx-9'], labels: ['https://l.test/8', 'https://l.test/9'], found: true }), 'voided', 'tx-8')]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-8', 'tx-9'])
    expect(live.batches).toEqual([])
    const saved = JSON.stringify(live.executed.at(-1))
    expect(saved).toContain('refunded')
    expect(saved).toContain('released')
  })

  test('a released attempt whose label never turned up has nothing to refund: Void label is a no-op', async () => {
    live.rows = [row(kept({ transactions: ['tx-1'] }), 'voided', 'tx-1')]
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(refundLabel).not.toHaveBeenCalled()
  })
})

describe('refund words read for what they mean (S-N1)', () => {
  const voided = () => [{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: null }]
  test.each([
    ['REFUNDREJECTED', 'Shippo did not refund this label. Look at it in Shippo.', true],
    ['SOMETHINGNEW', "Shippo's word for the refund: SOMETHINGNEW.", true],
    ['REFUNDPENDING', 'Refund asked. Shippo has not settled it yet.', false],
  ])('%s says what it means and is remembered only when it is a problem', async (word, message, remembered) => {
    live.rows = [voided()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ word, state: 'refunded' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message } })
    expect(live.executed.length).toBe(remembered ? 2 : 1)
    if (remembered) expect(JSON.stringify(live.executed.at(-1))).toContain(word)
  })
})

describe('a voided shipment whose label still stands at Shippo: the refund never registered (review 2, m11)', () => {
  const voided = (label: string | null = null) => [{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: label }]
  const asked = (extra: Record<string, unknown> = {}) => JSON.stringify({ labels: [], transactions: ['tx-1'], refunded: ['tx-1'], askedAt: '2026-12-15T10:00:00.000Z', ...extra })

  test('Check refund: a plain SUCCESS says the label is still good and is remembered, never "Shippo\'s word for the refund: SUCCESS"', async () => {
    live.rows = [voided(asked()), [{ id: 's1' }]]
    vi.mocked(getTransaction).mockResolvedValue(tx({ word: 'SUCCESS', state: 'success' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Shippo shows this label as still good. The refund did not register. Void it again, or look at it in Shippo.' } })
    expect(JSON.stringify(live.executed.at(-1))).toContain('SUCCESS')
  })

  test('Void label on it asks Shippo again for the label that still stands (not one that is refunded), and the record goes back to "refund asked"', async () => {
    const two = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS' })
    live.rows = [voided(two), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDPENDING' }), tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refunded', word: 'REFUNDPENDING' }) : tx({ id })))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-2'])
    // the row is voided already: one statement on a voided row, no void batch, and the standing word is gone from the record
    expect(live.batches).toEqual([])
    const saved = JSON.stringify(live.executed.at(-1))
    expect(saved).toContain("status = 'voided'")
    expect(saved).not.toContain('SUCCESS')
    expect(saved).toMatch(/refunded[^\]]*tx-1[^\]]*tx-2/)
  })

  test('Shippo refuses again: said, and the record keeps the warning', async () => {
    live.rows = [voided(asked({ refundWord: 'SUCCESS' }))]
    vi.mocked(getTransaction).mockResolvedValue(tx())
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: ['Used.'] })
    // a refusal is Shippo's answer: the next step is Shippo, not another press
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Used. Look at it in Shippo.' })
    expect(live.executed).toHaveLength(1)
    expect(live.batches).toEqual([])
  })

  test('several labels whose refunds differ: Check refund says each one\'s state, and a label still good decides what is offered, whatever its place (re-review R6)', async () => {
    const two = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z' })
    live.rows = [voided(two), [{ id: 's1' }]]
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refund_rejected', word: 'REFUNDREJECTED' }) : tx({ id })))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Label 1: not refunded. Label 2: still good. Void it again, or look at it in Shippo.' } })
    const saved = JSON.stringify(live.executed.at(-1))
    expect(saved).toMatch(/refundWord\\+":\\+"SUCCESS/)
    expect(saved).toMatch(/refundWords\\+":\[\\+"REFUNDREJECTED\\+",\\+"SUCCESS/)
    // the same words again are not written again; a change in any one label's word is
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] })
    live.rows = [voided(kept)]
    live.executed = []
    await refreshTracking({ shipmentId: 's1' })
    expect(live.executed).toHaveLength(1)
    live.rows = [voided(kept), [{ id: 's1' }]]
    live.executed = []
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refunded', word: 'REFUNDED' }) : tx({ id })))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Label 1: refunded. Label 2: still good. Void it again, or look at it in Shippo.' } })
    expect(live.executed).toHaveLength(2)
    // Void label on it asks for the one still good, and the words of each are cleared with the warning
    live.rows = [voided(kept), [{ id: 's1' }]]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-2' })])
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-2'])
    expect(JSON.stringify(live.executed.at(-1))).not.toContain('refundWord')
    // every label the same: one sentence, as for one label
    live.rows = [voided(two)]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refunded', word: 'REFUNDPENDING' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Refund asked. Shippo has not settled it yet.' } })
  })

  test('Void label on a voided shipment with one label rejected and one still good: the good one is asked, the rejected one is refused again, and what the press learned is WRITTEN, so the card stops saying "still good" (re-review 2, S4)', async () => {
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] })
    const rejected = tx({ id: 'tx-1', state: 'refund_rejected', word: 'REFUNDREJECTED' })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([rejected, tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? rejected : tx({ id })))
    vi.mocked(refundLabel).mockImplementation(async (id) => (id === 'tx-1' ? { kind: 'refused', messages: ['Refund was rejected by the carrier.'] } : { kind: 'accepted' }))
    const answer = await voidLabel({ shipmentId: 's1' })
    // both were asked, each by its own state; the answer says what happened and does not promise that pressing Void again can finish it
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-1', 'tx-2'])
    expect(answer).toEqual({ ok: false, message: 'Refund asked for 1 of 2 labels. Label 1: Refund was rejected by the carrier. Look at it in Shippo.' })
    // the record: label 2 is no longer "still good" (its refund was asked today), label 1 is not refunded, and the word that decides the card is the rejection
    expect(live.executed).toHaveLength(2)
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    const record = JSON.parse(saved!) as { askedAt: string }
    expect(record).toMatchObject({ transactions: ['tx-1', 'tx-2'], refunded: ['tx-1', 'tx-2'], refundWord: 'REFUNDREJECTED', refundWords: ['REFUNDREJECTED', 'REFUNDPENDING'] })
    expect(record.askedAt).not.toBe('2026-12-15T10:00:00.000Z')
    expect(JSON.stringify(live.executed.at(-1))).toContain("status = 'voided'")
    // what the card then draws from it: the rejection, each label's state, and no label "still good" (so no Void label, which could never finish)
    const view = refundViewOf(decodeLabels(saved!, 'tx-1'), new Date(record.askedAt))
    expect(view).toMatchObject({ kind: 'rejected', each: 'Label 1: not refunded. Label 2: refund asked.' })
    // a second press of a stale card finds nothing standing: voided already, Shippo is not asked
    vi.mocked(refundLabel).mockClear()
    vi.mocked(listLabelsOf).mockClear()
    live.rows = [voided(saved!)]
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(listLabelsOf).not.toHaveBeenCalled()
    expect(refundLabel).not.toHaveBeenCalled()
  })

  test('Void label on a voided shipment whose good label cannot be asked this press (Shippo down for it): what was learned is written, the label stays "still good", and Void again is the next step (re-review 2, S4)', async () => {
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2', 'tx-3'], boxes: 3, refunded: ['tx-1', 'tx-2', 'tx-3'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDED', 'SUCCESS', 'SUCCESS'] })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-2' }), tx({ id: 'tx-3' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refunded', word: 'REFUNDED' }) : tx({ id })))
    vi.mocked(refundLabel).mockImplementation(async (id) => {
      if (id === 'tx-3') throw new ShippoError('timeout')
      return { kind: 'accepted' }
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Refund asked for 1 of 2 labels. Void again to finish. Label 3: Shippo could not be reached. Nothing changed. Try again.' })
    logged.mockRestore()
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    expect(JSON.parse(saved!)).toMatchObject({ refundWord: 'SUCCESS', refundWords: ['REFUNDED', 'REFUNDPENDING', 'SUCCESS'] })
    expect(refundViewOf(decodeLabels(saved!, 'tx-1'), new Date())).toMatchObject({ kind: 'standing', each: 'Label 1: refunded. Label 2: refund asked. Label 3: still good.' })
    // one label, still good, and Shippo refuses the ask: nothing was learned, nothing is written, the refusal is said
    live.rows = [voided(JSON.stringify({ labels: [], transactions: ['tx-1'], refunded: ['tx-1'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS' }))]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: [] })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo refused the refund. The label may have been used. Look at it in Shippo.' })
    expect(live.executed).toHaveLength(1)
  })

  test('Void label on a voided shipment while another label of it is still being made: the label on record is asked, the record KEEPS "still good" so Void label stays, nothing is called final, and the next press finishes it (re-review 3, T1)', async () => {
    // no box count on record (a recovery whose rate could not be read): nothing but Void label would ever find the label being made
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1'], refunded: ['tx-1'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS' })
    const making = tx({ id: 'tx-2', state: 'waiting', word: 'WAITING' })
    live.rows = [voided(kept), [{ id: 's1' }], [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1' }), making])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Refund asked for 1 of 1 labels. Shippo has not finished making a label of this shipment. Void again in a minute.' })
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    const record = JSON.parse(saved!) as { askedAt: string; settled?: boolean }
    expect(record).toMatchObject({ transactions: ['tx-1'], refunded: ['tx-1'], refundWord: 'SUCCESS' })
    expect(record.settled).toBeUndefined()
    expect(record.askedAt).not.toBe('2026-12-15T10:00:00.000Z')
    // the card still offers Void label (it does for "standing" alone), which is what the answer told the owner to press
    expect(refundViewOf(decodeLabels(saved!, 'tx-1'), new Date(record.askedAt))).toMatchObject({ kind: 'standing' })
    // a minute on the label is made: Void label reads the list, finds it, asks for it alone, and the row is finished
    live.rows = [voided(saved!), [{ id: 's1' }], [{ id: 's1' }]]
    live.executed = []
    vi.mocked(refundLabel).mockClear()
    const pending = tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDPENDING' })
    vi.mocked(listLabelsOf).mockResolvedValue([pending, tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? pending : tx({ id })))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-2'])
    expect(JSON.stringify(live.executed.at(-1))).toContain('tx-2')
    expect(JSON.stringify(live.executed.at(-1))).not.toContain('refundWord')
    // the label on record reads REFUNDED at Shippo while the other is still being made: never "final", and Void label stays
    live.rows = [voided(kept), [{ id: 's1' }], [{ id: 's1' }]]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), making])
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refunded', word: 'REFUNDED' }))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo has not finished making a label of this shipment. Void again in a minute.' })
    for (const one of live.executed) {
      expect(JSON.stringify(one)).not.toContain('settled')
    }
    const after = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"') ?? kept
    expect(refundViewOf(decodeLabels(after, 'tx-1'), new Date())).toMatchObject({ kind: 'standing' })
  })

  test('Void label on a voided shipment where a label gave no answer but the record just written is settled: the card has no Check refund, so the answer never says to press it (U2)', async () => {
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDED', 'SUCCESS'] })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-2', state: 'refunded', word: 'REFUNDED' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => {
      if (id === 'tx-1') throw new ShippoError('server', 500)
      return tx({ id, state: 'refunded', word: 'REFUNDED' })
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await voidLabel({ shipmentId: 's1' })
    logged.mockRestore()
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    expect(JSON.parse(saved!)).toMatchObject({ settled: true })
    expect(refundViewOf(decodeLabels(saved!, 'tx-1'), new Date())).not.toMatchObject({ kind: 'rejected' })
    expect(answer.ok).toBe(false)
    expect(answer).not.toMatchObject({ message: expect.stringContaining('Check refund') })
    expect(answer).toMatchObject({ message: expect.stringContaining('Label 1: Shippo could not be reached.') })
  })

  // The sentence follows the card's own rule for the button (offersCheckRefund), not a rule of its own: a settled record
  // that holds fewer labels than boxes still has Check refund on its card (a label may be paid for and not on record)
  test('Void label on a voided shipment where a label gave no answer, the record just written is settled but short of its boxes: the card HAS Check refund, so the answer says to press it', async () => {
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 3, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDED', 'SUCCESS'] })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDED' }), tx({ id: 'tx-2', state: 'refunded', word: 'REFUNDED' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => {
      if (id === 'tx-1') throw new ShippoError('server', 500)
      return tx({ id, state: 'refunded', word: 'REFUNDED' })
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await voidLabel({ shipmentId: 's1' })
    logged.mockRestore()
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    const record = decodeLabels(saved!, 'tx-1')
    expect(record).toMatchObject({ settled: true, boxes: 3 })
    // what the card is drawn from: the refund reads final, and a label is missing from the record, so the button is there
    expect(offersCheckRefund({ status: 'voided', released: null, throughShippo: true, refund: refundViewOf(record, new Date()), short: labelsShort(record) })).toBe(true)
    expect(answer).toMatchObject({ ok: false, message: expect.stringContaining('Label 1: Shippo could not be reached.') })
    expect(answer).toMatchObject({ message: expect.stringMatching(/ Press Check refund to read it again\.$/) })
  })

  test('Void label on a voided shipment where a label gave no answer and its word on record is a rejection: the write leaves no label "still good", so the answer says Check refund, never "Void again" (re-review 3, T1)', async () => {
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refund_rejected', word: 'REFUNDREJECTED' }), tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => {
      if (id === 'tx-1') throw new ShippoError('server', 500)
      return tx({ id })
    })
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await voidLabel({ shipmentId: 's1' })
    logged.mockRestore()
    expect(answer).toEqual({ ok: false, message: 'Refund asked for 1 of 2 labels. Label 1: Shippo could not be reached. Nothing changed. Try again. Press Check refund to read it again.' })
    const saved = /\{\\"labels.*?\}(?=")/.exec(JSON.stringify(live.executed.at(-1)))?.[0].replace(/\\"/g, '"')
    expect(JSON.parse(saved!)).toMatchObject({ refundWord: 'REFUNDREJECTED', refundWords: ['REFUNDREJECTED', 'REFUNDPENDING'] })
    // the card has Check refund for this, and no Void label
    expect(refundViewOf(decodeLabels(saved!, 'tx-1'), new Date())).toMatchObject({ kind: 'rejected' })
  })

  test('"Refund asked for X of Y labels": Y is the labels that needed asking at this press, so a refund already under way before it is not counted (re-review 3, T2)', async () => {
    // label 1's refund was asked before and is pending at Shippo; label 2 still stands and Shippo refuses it
    const kept = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2'], boxes: 2, refunded: ['tx-1', 'tx-2'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDPENDING', 'SUCCESS'] })
    const pending = tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDPENDING' })
    live.rows = [voided(kept), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([pending, tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? pending : tx({ id })))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: [] })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Refund asked for 0 of 1 labels. Label 2: Shippo refused the refund. The label may have been used. Look at it in Shippo.' })
    expect(vi.mocked(refundLabel).mock.calls.map((call) => call[0])).toEqual(['tx-2'])
    // and one accepted beside one already pending is 1 of 2 only when both needed asking: here label 3 is accepted, label 2 refused, label 1 was pending
    const three = JSON.stringify({ labels: [], transactions: ['tx-1', 'tx-2', 'tx-3'], boxes: 3, refunded: ['tx-1', 'tx-2', 'tx-3'], askedAt: '2026-12-15T10:00:00.000Z', refundWord: 'SUCCESS', refundWords: ['REFUNDPENDING', 'SUCCESS', 'SUCCESS'] })
    live.rows = [voided(three), [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([pending, tx({ id: 'tx-2' }), tx({ id: 'tx-3' })])
    vi.mocked(refundLabel).mockImplementation(async (id) => (id === 'tx-2' ? { kind: 'refused', messages: [] } : { kind: 'accepted' }))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Refund asked for 1 of 2 labels. Label 2: Shippo refused the refund. The label may have been used. Look at it in Shippo.' })
  })

  test('any other voided shipment is voided already: Shippo is not asked', async () => {
    for (const label of [null, asked(), asked({ refundWord: 'REFUNDREJECTED' })]) {
      live.rows = [voided(label)]
      expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    }
    expect(listLabelsOf).not.toHaveBeenCalled()
    expect(refundLabel).not.toHaveBeenCalled()
  })

  test('Check refund on a voided shipment that was never whole reads Shippo\'s list first: a label found there that still stands is put on record and said (review 2, I2)', async () => {
    const short = JSON.stringify({ labels: [], transactions: ['tx-1'], boxes: 2, refunded: ['tx-1'], askedAt: '2026-12-15T10:00:00.000Z' })
    live.rows = [voided(short), [{ id: 's1' }], [{ id: 's1' }]]
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDPENDING' }), tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockImplementation(async (id) => (id === 'tx-1' ? tx({ id, state: 'refunded', word: 'REFUNDPENDING' }) : tx({ id })))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Label 1: refund asked. Label 2: still good. Void it again, or look at it in Shippo.' } })
    const saved = JSON.stringify(live.executed.at(-1))
    expect(saved).toContain('tx-2')
    expect(saved).toContain('SUCCESS')
  })

  test('Check refund on a short voided shipment when ONLY the list cannot be read: the answer comes from the labels on record, and says the list could not be read (re-review 2, S6)', async () => {
    const UNREAD = "Shippo could not list this shipment's labels. Try again."
    const short = (extra: Record<string, unknown> = {}) => JSON.stringify({ labels: [], transactions: ['tx-1'], boxes: 2, refunded: ['tx-1'], askedAt: '2026-12-15T10:00:00.000Z', ...extra })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('server', 500))
    // the record knows the refund is final: said from the record, with nothing read label by label and nothing written
    live.rows = [voided(short({ settled: true }))]
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: `The refund is final. ${UNREAD}` } })
    expect(getTransaction).not.toHaveBeenCalled()
    expect(live.executed).toHaveLength(1)
    // not final yet: the label on record is read by its own id, and what it says is said and kept
    live.rows = [voided(short())]
    live.executed = []
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refunded', word: 'REFUNDPENDING' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: `Refund asked. Shippo has not settled it yet. ${UNREAD}` } })
    live.rows = [voided(short()), [{ id: 's1' }]]
    live.executed = []
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refunded', word: 'REFUNDED' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: `The refund is final. ${UNREAD}` } })
    expect(JSON.stringify(live.executed.at(-1))).toContain('settled')
    live.rows = [voided(short()), [{ id: 's1' }]]
    vi.mocked(getTransaction).mockImplementation(async (id) => tx({ id, state: 'refund_rejected', word: 'REFUNDREJECTED' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: `Shippo did not refund this label. Look at it in Shippo. ${UNREAD}` } })
    // the labels cannot be read either: nothing is known and nothing changed
    live.rows = [voided(short())]
    live.executed = []
    vi.mocked(getTransaction).mockRejectedValue(new ShippoError('server', 500))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo could not be reached. Nothing changed. Try again.' })
    expect(live.executed).toHaveLength(1)
    // a machine with no usable key says that, once
    live.rows = [voided(short({ settled: true }))]
    vi.mocked(listLabelsOf).mockRejectedValue(new ShippoError('refused'))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo is not set up on this machine.' })
    // the list was read and a label put on record, then Shippo dropped: "Nothing changed" would not be true, so it is not said
    live.rows = [voided(short()), [{ id: 's1' }]]
    live.executed = []
    vi.mocked(listLabelsOf).mockResolvedValue([tx({ id: 'tx-1', state: 'refunded', word: 'REFUNDPENDING' }), tx({ id: 'tx-2' })])
    vi.mocked(getTransaction).mockRejectedValue(new ShippoError('timeout'))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo listed another label, and it is on record now. Its refund could not be read. Press Check refund again.' })
    expect(JSON.stringify(live.executed.at(-1))).toContain('tx-2')
    logged.mockRestore()
  })
})

describe('tracking by hand behind the order lock (S-N3)', () => {
  test('one batch: the order locked, then the insert; its own answer decides', async () => {
    live.rows = [[{ delivery: 'shipping', paid: true, cancelled: false, refunded: false, customer_name: 'P', ship_to: null, shipping_service: null, checkout_id: null }]]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ added: 1, queued: 0 }] }]]
    expect(await addTrackingByHand({ orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false })).toEqual({ ok: true, data: undefined })
    expect(live.batches).toHaveLength(1)
    // the lock, the insert, then the order's step (always last: the insert's answer stays at index 1)
    expect((live.batches[0] as unknown[]).length).toBe(3)
    live.rows = [[{ delivery: 'shipping', paid: true, cancelled: false, refunded: false, customer_name: 'P', ship_to: null, shipping_service: null, checkout_id: null }]]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ added: 0, queued: 0 }] }, { rows: [] }]]
    expect(await addTrackingByHand({ orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false })).toEqual({ ok: false, message: 'Tracking with that number is added already, or one was added a moment ago. Look at the shipments first.' })
  })
})

describe('a rejected refund is not a refund, and a word we do not know is said (N12, N10)', () => {
  const shipped = () => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null }]
  test('a transaction whose refund was REJECTED still stands: Void asks for the refund again, never skips it as already refunded', async () => {
    live.rows = [shipped()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ state: 'refund_rejected', word: 'REFUNDREJECTED' }))
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: ['Used.'] })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Used.' })
    expect(refundLabel).toHaveBeenCalledWith('tx-1')
    expect(live.batches).toEqual([])
  })

  test('a refund answered with a word we do not know says so, with the word, and changes nothing; the log holds no word', async () => {
    live.rows = [shipped()]
    vi.mocked(getTransaction).mockResolvedValue(tx())
    vi.mocked(refundLabel).mockRejectedValue(new ShippoError('malformed', 200, 'REFUNDWEIRD'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Shippo answered with a word we do not know (REFUNDWEIRD). Nothing changed here. Look at it in Shippo.' })
    expect(live.batches).toEqual([])
    expect(logged.mock.calls.flat().join(' ')).toBe('Shipping: void: Shippo: malformed (200)')
    logged.mockRestore()
  })
})

describe('a refund still pending on a second void', () => {
  test('Shippo\'s word REFUNDPENDING means asked already: it is not asked again, and the shipment is voided', async () => {
    live.rows = [[{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null }]]
    vi.mocked(getTransaction).mockResolvedValue(tx({ state: 'refunded', word: 'REFUNDPENDING' }))
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(refundLabel).not.toHaveBeenCalled()
    expect(live.batches).toHaveLength(1)
  })
})

describe('the refund of a voided shipment', () => {
  const voided = () => [{ id: 's1', order_id: 'o1', status: 'voided', shippo_transaction_id: 'tx-1', label_url: null }]
  test('Check refund: pending says so and writes nothing; Shippo\'s own REFUNDED word is remembered', async () => {
    live.rows = [voided()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ word: 'REFUNDPENDING', state: 'refunded' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Refund asked. Shippo has not settled it yet.' } })
    expect(live.executed).toHaveLength(1)
    live.rows = [voided(), []]
    live.executed = []
    vi.mocked(getTransaction).mockResolvedValue(tx({ word: 'REFUNDED', state: 'refunded' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'The refund is final.' } })
    expect(live.executed).toHaveLength(2)
    expect(JSON.stringify(live.executed.at(-1))).toContain('settled')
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
    expect(await sendShippedNow({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This label is not confirmed yet. Check it first.' })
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
    live.rows = [row()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'TRANSIT' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'On its way.' } })
    // the read, then one batch: the order locked, the shipment moved, the order's step
    expect(live.executed).toHaveLength(1)
    expect(live.batches.map((one) => (one as unknown[]).length)).toEqual([3])
    live.rows = [row()]
    live.executed = []
    live.batches = []
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'No news from the carrier yet.' } })
    expect(live.executed).toHaveLength(1)
    expect(live.batches).toEqual([])
    live.rows = [row({ shippo_transaction_id: null })]
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This one was added by hand. Mark it delivered when it arrives.' })
  })

  test('a carrier\'s word on a row marked delivered by hand changes nothing, and the words say so, not "On its way" (review 2, I3)', async () => {
    live.rows = [row({ status: 'delivered' }), []]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'TRANSIT' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Marked delivered already.' } })
    // the carrier saying delivered too is simply delivered
    live.rows = [row({ status: 'delivered' }), []]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'DELIVERED' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Delivered.' } })
  })

  test('delivered by hand: a voided shipment cannot be', async () => {
    live.batchAnswers = [[{ rows: [] }, { rows: [] }, { rows: [] }]]
    live.rows = [row({ status: 'voided' })]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'A voided shipment cannot be marked delivered.' })
    live.batchAnswers = [[{ rows: [] }, { rows: [{ id: 's1' }] }, { rows: [{ step: 'delivered' }] }]]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    // nor one whose label is not confirmed, said in its own words (the card shows no Mark delivered there; the server refuses it too: review 2, m12)
    live.batchAnswers = [[{ rows: [] }, { rows: [] }, { rows: [] }]]
    live.rows = [row({ status: 'buying' })]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This label is not confirmed yet. Check it first.' })
    live.batchAnswers = [[{ rows: [] }, { rows: [] }, { rows: [] }]]
    live.rows = [[]]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'That shipment is gone.' })
  })
})

describe('Undo delivered on a Shippo label (review 2, I3)', () => {
  const row = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'delivered', shippo_transaction_id: 'tx-1', label_url: null, ...over }]

  test('a Shippo label marked delivered goes back to where the carrier says it is: on its way when the carrier says so, shipped otherwise; one batch behind the order lock, no list read, no refund (re-review R8)', async () => {
    const undone = () => JSON.stringify(live.batches.at(-1))
    for (const [word, want] of [['TRANSIT', 'in_transit'], ['RETURNED', 'returned'], ['FAILURE', 'failure'], ['PRE_TRANSIT', 'shipped'], ['UNKNOWN', 'shipped'], [null, 'shipped'], ['DELIVERED', 'shipped']] as const) {
      live.rows = [row()]
      live.batchAnswers = [[{ rows: [] }, { rows: [{ id: 's1' }] }, { rows: [{ step: 'shipped' }] }]]
      vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: word }))
      expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
      // the lock, the shipment (its answer decides, at index 1), then the order's step going back with it, last
      expect((live.batches.at(-1) as unknown[]).length).toBe(3)
      expect(undone(), String(word)).toContain(`"${want}"`)
      expect(undone()).toContain('delivered_at = null')
    }
    expect(live.batches).toHaveLength(7)
    // the read is best effort, so it takes the short limit (5 s), not a read's 15: a slow Shippo does not hold the press (re-review 2, S3)
    expect(vi.mocked(getTransaction).mock.calls.every((call) => call[0] === 'tx-1' && call[1]?.timeoutMs === SHIPPO_TIMEOUT_MS)).toBe(true)
    expect(SHIPPO_TIMEOUT_MS).toBe(5_000)
    // the carrier cannot be asked: shipped, as before (Refresh tracking puts it right), and the undo still goes through
    live.rows = [row()]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ id: 's1' }] }, { rows: [{ step: 'shipped' }] }]]
    vi.mocked(getTransaction).mockRejectedValue(new ShippoError('timeout'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(undone()).toContain('"shipped"')
    logged.mockRestore()
    expect(listLabelsOf).not.toHaveBeenCalled()
    expect(refundLabel).not.toHaveBeenCalled()
  })

  test('tracking added by hand and marked delivered by mistake has the same Undo: back to shipped, and Shippo is not asked (re-review R8)', async () => {
    live.rows = [row({ shippo_transaction_id: null, tracked: true })]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ id: 's1' }] }, { rows: [{ step: 'shipped' }] }]]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(JSON.stringify(live.batches[0])).toContain('"shipped"')
    expect(getTransaction).not.toHaveBeenCalled()
  })

  test('refused in words, with nothing written: one that is not delivered, a local delivery or pickup done (it has its own Undo), a voided one, one gone', async () => {
    live.rows = [row({ status: 'shipped' })]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This shipment is not marked delivered.' })
    live.rows = [row({ status: 'voided' })]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This shipment is not marked delivered.' })
    live.rows = [row({ shippo_transaction_id: null, tracked: false })]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This one has no tracking. Use its own Undo.' })
    live.rows = [[]]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'That shipment is gone.' })
    expect(live.batches).toEqual([])
  })

  test('a press whose statement changed no row (undone in another tab) says so', async () => {
    live.rows = [row()]
    live.batchAnswers = [[{ rows: [] }, { rows: [] }, { rows: [] }]]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Nothing changed. Look at the shipment again.' })
  })

  test('Void label is refused on a row marked delivered (the card hides it): undo first; Shippo is not asked', async () => {
    live.rows = [row()]
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: false, message: 'This shipment is marked delivered. Undo delivered first.' })
    expect(listLabelsOf).not.toHaveBeenCalled()
    expect(refundLabel).not.toHaveBeenCalled()
  })
})

