import { createRateLimit } from '@/lib/rateLimit'
import type { CheckoutPayments } from '@/payments/stripe'
import { customerAddress } from './checkoutCore'
import {
  NOT_FOUND, answerLines, answerStateOf, createSessionCache, createStatusHandler, orderAnswer, orderStateOf,
  type Found, type OrderView, type StateFacts, type StatusDeps, type StatusReads,
} from './orderStatus'

// The order-status call with every dependency stood in. Names, emails, phones and addresses are invented; the
// tests hold that none of them is ever in an answer or a log line.

const SECRET = 'status-secret-invented-not-real'
const TOKEN = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const EMAIL = 'invented.status.buyer@example.com'
const PHONE = '512-555-0123'
const STREET = '77 Invented Street'
const ZIP = '78799'
const NAME = 'Invented Status Buyer'
const INTENT = 'pi_statusInvented123'

const FROZEN = JSON.stringify([
  { variantId: 'v1', productId: 'p1', title: 'Shelf', variantTitle: 'Oak', collection: 'Tiled', quantity: 2, unitCents: 30_000, fromStock: false, imageSrc: 'https://photos.invalid/shelf.jpg' },
  { variantId: 'v2', productId: 'p2', title: 'Stool', variantTitle: 'Default Title', collection: 'Tiled', quantity: 1, unitCents: 10_000, fromStock: false, imageSrc: null },
])

const order = (over: Partial<OrderView> = {}): OrderView => ({
  number: 41, placedDay: '2026-12-10', paidDay: '2026-12-10', paidVia: 'stripe', cancelled: false, paidCents: 71_500, refundedCents: null, step: null, stepDays: {}, delivery: 'shipping', shippingCents: 1500, taxCents: 321, discountCents: 0,
  shipTo: JSON.stringify({ name: NAME, phone: PHONE, address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: ZIP, country: 'US' } }),
  lines: [{ title: 'Shelf, Oak', quantity: 2, unitCents: 30_000 }, { title: 'Stool', quantity: 1, unitCents: 10_000 }],
  frozen: FROZEN, shipments: [], sessionId: null, clearing: false, ...over,
})

const NOW = new Date('2026-12-16T15:00:00Z')
const open = (over: Partial<Extract<Found, { kind: 'checkout' }>['checkout']> = {}): Found => ({
  kind: 'checkout', checkout: { id: 'checkout-1', status: 'open', expiresAt: new Date('2026-12-16T19:00:00Z'), sessionId: 'cs_test_status', ...over },
})

function harness(found: Found | null | Error = null, session: 'open' | 'complete' | 'expired' | Error = 'open', callLimit = 1000) {
  const logs: string[] = []
  const find = vi.fn(async () => {
    if (found instanceof Error) throw found
    return found
  })
  const readSession = vi.fn(async () => {
    if (session instanceof Error) throw session
    return { status: session }
  })
  const deps: StatusDeps = {
    secret: SECRET,
    reads: { find } satisfies StatusReads,
    payments: { readSession } as unknown as CheckoutPayments,
    cache: createSessionCache(),
    now: () => NOW,
    log: (line) => logs.push(line),
  }
  const wrong = createRateLimit({ windowMs: 60_000, max: 3 })
  const calls = createRateLimit({ windowMs: 60_000, max: callLimit })
  const handle = createStatusHandler({ wrongSecret: (caller, now) => wrong.allow(caller, now), status: (address, now) => calls.allow(address, now) }, customerAddress)
  const ask = (over: Partial<Parameters<typeof handle>[0]> = {}, using: StatusDeps = deps) =>
    handle({ authorization: `Bearer ${SECRET}`, callerIp: '10.0.0.1', clientIp: '203.0.113.7', token: TOKEN, ...over }, using)
  return { ask, deps, find, readSession, logs }
}

const facts = (over: Partial<StateFacts> = {}): StateFacts => ({ cancelled: false, paidCents: 71_500, refundedCents: null, shipments: [], ...over })
const shipment = (over: Partial<StateFacts['shipments'][number]> = {}) => ({ status: 'label', shippedAt: null, deliveredAt: null, ...over })
const DAY = new Date('2026-12-20T00:00:00Z')

describe('the state of an order', () => {
  test('paid with no shipments, whatever the label says', () => {
    expect(orderStateOf(facts())).toBe('paid')
    expect(orderStateOf(facts({ shipments: [shipment()] }))).toBe('paid')
  })

  test('shipped: one shipment has left, by its time or by a status that says so', () => {
    expect(orderStateOf(facts({ shipments: [shipment({ shippedAt: DAY })] }))).toBe('shipped')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'in_transit' })] }))).toBe('shipped')
    expect(orderStateOf(facts({ shipments: [shipment({ shippedAt: DAY }), shipment()] }))).toBe('shipped')
  })

  test('delivered: at least one shipment and every one delivered', () => {
    expect(orderStateOf(facts({ shipments: [shipment({ shippedAt: DAY, deliveredAt: DAY })] }))).toBe('delivered')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'delivered' }), shipment({ deliveredAt: DAY })] }))).toBe('delivered')
    expect(orderStateOf(facts({ shipments: [shipment({ deliveredAt: DAY }), shipment({ shippedAt: DAY })] }))).toBe('shipped')
  })

  test('refunded: all of what Stripe took; a part refund is still paid', () => {
    expect(orderStateOf(facts({ refundedCents: 71_500 }))).toBe('refunded')
    expect(orderStateOf(facts({ refundedCents: 80_000 }))).toBe('refunded')
    expect(orderStateOf(facts({ refundedCents: 71_499 }))).toBe('paid')
    expect(orderStateOf(facts({ paidCents: null, refundedCents: 0 }))).toBe('paid')
  })

  test('cancelled; and refunded in full wins over it, shipped or not', () => {
    expect(orderStateOf(facts({ cancelled: true }))).toBe('cancelled')
    expect(orderStateOf(facts({ cancelled: true, refundedCents: 71_500 }))).toBe('refunded')
    expect(orderStateOf(facts({ cancelled: true, shipments: [shipment({ shippedAt: DAY })] }))).toBe('cancelled')
    expect(orderStateOf(facts({ refundedCents: 71_500, shipments: [shipment({ deliveredAt: DAY })] }))).toBe('refunded')
  })
})

describe('the state the answer gives is read from the step, held against the old rule case by case', () => {
  type Row = Partial<OrderView>
  const live = (over: Partial<OrderView['shipments'][number]> = {}): OrderView['shipments'][number] => ({ carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: null, status: 'shipped', shippedAt: DAY, deliveredAt: null, ...over })
  const arrived = live({ status: 'delivered', deliveredAt: DAY })
  const done = live({ carrier: null, trackingNumber: null, status: 'delivered', shippedAt: null, deliveredAt: DAY })
  const oldRule = (view: OrderView) => orderStateOf({ cancelled: view.cancelled, paidCents: view.paidCents, refundedCents: view.refundedCents, shipments: view.shipments })

  // Each order as the office leaves it after the event: the stored step and the shipments together
  const SAME: [string, Row, string][] = [
    ['paid, nothing shipped, step not stored', {}, 'paid'],
    ['paid, set back to Placed by hand', { step: 'placed' }, 'paid'],
    ['in production', { step: 'in_production' }, 'paid'],
    ['built', { step: 'built' }, 'paid'],
    ['a label being bought (not confirmed)', { step: 'built', shipments: [live({ status: 'buying', shippedAt: null })] }, 'paid'],
    ['a label bought', { step: 'shipped', shipments: [live()] }, 'shipped'],
    ['tracking added by hand', { step: 'shipped', shipments: [live({ carrier: 'Freight Co', status: 'shipped' })] }, 'shipped'],
    ['in transit', { step: 'shipped', shipments: [live({ status: 'in_transit' })] }, 'shipped'],
    ['the label voided: built again', { step: 'built', shipments: [live({ status: 'voided' })] }, 'paid'],
    ['the tracking removed: built again', { step: 'built', shipments: [] }, 'paid'],
    ['one of two labels voided: still shipped', { step: 'shipped', shipments: [live({ status: 'voided' }), live()] }, 'shipped'],
    ['delivered, by the carrier or by Mark delivered', { step: 'delivered', shipments: [arrived] }, 'delivered'],
    ['one of two parcels arrived', { step: 'shipped', shipments: [arrived, live({ status: 'in_transit' })] }, 'shipped'],
    ['a pickup ready for pickup', { delivery: 'pickup', step: 'ready_for_pickup' }, 'paid'],
    ['a pickup picked up', { delivery: 'pickup', step: 'picked_up', shipments: [done] }, 'delivered'],
    ['a local delivery built', { delivery: 'local_delivery', step: 'built' }, 'paid'],
    ['a local delivery delivered', { delivery: 'local_delivery', step: 'delivered', shipments: [done] }, 'delivered'],
    ['refunded in part', { step: 'built', refundedCents: 500 }, 'paid'],
    ['refunded in part after it shipped', { step: 'shipped', refundedCents: 500, shipments: [live()] }, 'shipped'],
    ['refunded in full', { step: 'built', refundedCents: 71_500 }, 'refunded'],
    ['refunded in full after it shipped', { step: 'shipped', refundedCents: 71_500, shipments: [live()] }, 'refunded'],
    ['refunded in full and cancelled', { step: 'in_production', refundedCents: 71_500, cancelled: true }, 'refunded'],
    ['cancelled', { step: 'in_production', cancelled: true }, 'cancelled'],
    ['cancelled after it shipped', { step: 'shipped', cancelled: true, shipments: [live()] }, 'cancelled'],
    ['paid in cash, Stripe took nothing', { step: 'built', paidVia: 'cash', paidCents: null }, 'paid'],
  ]
  test.each(SAME)('%s: the old rule and the new say the same', (_, over, state) => {
    const view = order(over)
    expect(oldRule(view)).toBe(state)
    expect(answerStateOf(view)).toBe(state)
    expect(orderAnswer(view).state).toBe(state)
  })

  test('a step that is not stored (placed, or an order from before the backfill): the old rule answers, whatever its shipments say', () => {
    const sets: OrderView['shipments'][] = [[], [live()], [live({ status: 'in_transit' })], [arrived], [arrived, live()], [done], [live({ status: 'voided' })], [live({ status: 'buying', shippedAt: null })]]
    for (const delivery of ['shipping', 'local_delivery', 'pickup'] as const) {
      for (const shipments of sets) {
        for (const money of [{}, { refundedCents: 500 }, { refundedCents: 71_500 }, { cancelled: true }]) {
          const view = order({ delivery, step: null, shipments, ...money })
          expect(answerStateOf(view)).toBe(oldRule(view))
        }
      }
    }
    expect(answerStateOf(order({ step: null, shipments: [live()] }))).toBe('shipped')
    expect(answerStateOf(order({ step: null, shipments: [arrived] }))).toBe('delivered')
  })

  // Where the two differ, each on purpose: the step is what the office said, the shipments only what a carrier knows
  const DIFFERENT: [string, Row, string, string][] = [
    ['shipped by hand with no tracking', { step: 'shipped' }, 'paid', 'shipped'],
    ['delivered by hand with no shipment', { step: 'delivered' }, 'paid', 'delivered'],
    ['picked up, set by hand', { delivery: 'pickup', step: 'picked_up' }, 'paid', 'delivered'],
    ['set back to Built by hand while a label is live', { step: 'built', shipments: [live()] }, 'shipped', 'paid'],
    ['a local delivery that holds tracking from when it was a shipment: it has no Shipped step', { delivery: 'local_delivery', step: 'built', shipments: [live()] }, 'shipped', 'paid'],
    ['paid in cash, a stray Stripe payment refunded in full: the order is not refunded', { step: 'built', paidVia: 'cash', paidCents: 5000, refundedCents: 5000 }, 'refunded', 'paid'],
  ]
  test.each(DIFFERENT)('%s', (_, over, old, now) => {
    const view = order(over)
    expect(oldRule(view)).toBe(old)
    expect(answerStateOf(view)).toBe(now)
  })

  test('ready for pickup is paid, never shipped, even when the order holds a live shipment', () => {
    expect(answerStateOf(order({ delivery: 'pickup', step: 'ready_for_pickup', shipments: [live()] }))).toBe('paid')
    // a pickup's leftover Shipped reads as ready for pickup, as the office reads it
    expect(answerStateOf(order({ delivery: 'pickup', step: 'shipped' }))).toBe('paid')
  })
})

describe('the receipt keys', () => {
  test('placedDay, payment (whether, when and how, never by whom) and the steps to draw', () => {
    const answer = orderAnswer(order({ step: 'shipped', stepDays: { in_production: '2026-12-11', built: '2026-12-14', shipped: '2026-12-15' } }))
    expect(answer.placedDay).toBe('2026-12-10')
    expect(answer.payment).toEqual({ status: 'paid', day: '2026-12-10', how: 'online', refundedCents: 0 })
    expect(answer.steps).toEqual([
      { key: 'placed', label: 'Order placed', reached: true, day: '2026-12-10' },
      { key: 'in_production', label: 'In production', reached: true, day: '2026-12-11' },
      { key: 'built', label: 'Built', reached: true, day: '2026-12-14' },
      { key: 'shipped', label: 'Shipped', reached: true, day: '2026-12-15' },
      { key: 'delivered', label: 'Delivered', reached: false, day: null },
    ])
    expect(JSON.stringify(answer)).not.toMatch(/stripe|shopify/i)
  })

  test('how it was paid is one of three words or null; a part refund stays paid with its amount', () => {
    expect(orderAnswer(order({ paidVia: 'cash', paidCents: null })).payment).toEqual({ status: 'paid', day: '2026-12-10', how: 'cash', refundedCents: 0 })
    expect(orderAnswer(order({ paidVia: 'transfer', paidCents: null })).payment.how).toBe('transfer')
    expect(orderAnswer(order({ paidVia: 'other', paidCents: null })).payment.how).toBeNull()
    expect(orderAnswer(order({ paidVia: null, paidCents: null })).payment.how).toBeNull()
    expect(orderAnswer(order({ refundedCents: 500 })).payment).toEqual({ status: 'paid', day: '2026-12-10', how: 'online', refundedCents: 500 })
  })

  test('cancelled or refunded in full: no steps to draw; the pickup and the local delivery have their own rows', () => {
    expect(orderAnswer(order({ cancelled: true, step: 'built' })).steps).toEqual([])
    expect(orderAnswer(order({ refundedCents: 71_500, step: 'built' }))).toMatchObject({ steps: [], payment: { status: 'refunded', refundedCents: 71_500 } })
    expect(orderAnswer(order({ delivery: 'pickup', step: 'ready_for_pickup' })).steps.map((step) => [step.key, step.reached])).toEqual([
      ['placed', true], ['in_production', true], ['built', true], ['ready_for_pickup', true], ['picked_up', false],
    ])
    expect(orderAnswer(order({ delivery: 'local_delivery' })).steps.map((step) => step.label)).toEqual(['Order placed', 'In production', 'Built', 'Delivered'])
  })

  test('an order paid another way that holds a stray Stripe payment: the total is the lines, shipping and tax, and the stray refund is not the customer\'s', () => {
    const answer = orderAnswer(order({ paidVia: 'cash', paidCents: 5000, refundedCents: 5000 }))
    expect(answer).toMatchObject({ state: 'paid', totalCents: 71_821, payment: { status: 'paid', how: 'cash', refundedCents: 0 } })
    expect(answer.steps).toHaveLength(5)
    // Stripe was paid for the order: its amount is the total, as before
    expect(orderAnswer(order({ paidCents: 69_000 })).totalCents).toBe(69_000)
  })
})

describe('shipments that do not count (A6)', () => {
  test('a voided shipment, and one still being bought, are no shipment: the order is paid again, never shipped', () => {
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'voided', shippedAt: DAY })] }))).toBe('paid')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'voided', shippedAt: DAY, deliveredAt: DAY })] }))).toBe('paid')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'buying' })] }))).toBe('paid')
    // a second, live shipment still counts, and the voided one does not hold up "delivered"
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'voided', shippedAt: DAY }), shipment({ status: 'delivered', deliveredAt: DAY })] }))).toBe('delivered')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'voided', shippedAt: DAY }), shipment({ status: 'shipped', shippedAt: DAY })] }))).toBe('shipped')
  })

  test('a label bought is shipped; a local delivery or pickup marked done (no carrier, delivered) makes the order delivered', () => {
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'shipped', shippedAt: DAY })] }))).toBe('shipped')
    expect(orderStateOf(facts({ shipments: [shipment({ status: 'delivered', shippedAt: DAY, deliveredAt: DAY })] }))).toBe('delivered')
  })

  test('the answer never holds a voided shipment or one being bought, whatever the read handed it, and its keys are the same four', () => {
    const live = { carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: 'https://track.invalid/1Z999', status: 'shipped', shippedAt: DAY, deliveredAt: null }
    const answer = orderAnswer(
      order({
        shipments: [
          { ...live, carrier: 'VOIDED CO', trackingNumber: 'VOIDED1', status: 'voided' },
          { ...live, carrier: 'BUYING CO', trackingNumber: 'BUYING1', status: 'buying', shippedAt: null },
          live,
        ],
      }),
    )
    expect(answer.shipments).toEqual([{ carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: 'https://track.invalid/1Z999', status: 'shipped' }])
    expect(answer.state).toBe('shipped')
    expect(JSON.stringify(answer)).not.toMatch(/VOIDED|BUYING/)
    const voidedOnly = orderAnswer(order({ shipments: [{ ...live, status: 'voided' }] }))
    expect(voidedOnly.shipments).toEqual([])
    expect(voidedOnly.state).toBe('paid')
  })
})

describe('the answer for an order', () => {
  test('exactly the allowed keys, in the lines, the shipments and the answer', () => {
    const answer = orderAnswer(order({ shipments: [{ carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: 'https://track.invalid/1Z999', status: 'in_transit', shippedAt: DAY, deliveredAt: null }] }))
    expect(Object.keys(answer).sort()).toEqual(['delivery', 'discountCents', 'lines', 'number', 'payment', 'placedDay', 'shipTo', 'shipments', 'shippingCents', 'state', 'steps', 'subtotalCents', 'taxCents', 'totalCents'])
    expect(Object.keys(answer.payment).sort()).toEqual(['day', 'how', 'refundedCents', 'status'])
    for (const step of answer.steps) expect(Object.keys(step).sort()).toEqual(['day', 'key', 'label', 'reached'])
    for (const line of answer.lines) expect(Object.keys(line).sort()).toEqual(['imageSrc', 'lineCents', 'quantity', 'title', 'unitCents', 'variantTitle'])
    expect(Object.keys(answer.shipTo!).sort()).toEqual(['city', 'state'])
    expect(Object.keys(answer.shipments[0]).sort()).toEqual(['carrier', 'status', 'trackingNumber', 'trackingUrl'])
  })

  test('the amounts: the lines added up, then shipping and tax; a discount comes off, never below zero', () => {
    const answer = orderAnswer(order({ paidCents: null }))
    expect(answer).toMatchObject({ state: 'paid', number: 41, subtotalCents: 70_000, shippingCents: 1500, taxCents: 321, discountCents: 0, totalCents: 71_821, delivery: 'shipping', shipTo: { city: 'Austin', state: 'TX' } })
    expect(orderAnswer(order({ paidCents: null, discountCents: 1000 })).totalCents).toBe(70_821)
    expect(orderAnswer(order({ paidCents: null, discountCents: 999_999 })).totalCents).toBe(0)
  })

  test('the total is what Stripe took when the order has it, even when the lines, shipping and tax add up to something else', () => {
    const answer = orderAnswer(order({ paidCents: 69_000 }))
    expect(answer.totalCents).toBe(69_000)
    expect(answer.subtotalCents).toBe(70_000)
    expect(orderAnswer(order({ paidCents: 0, refundedCents: null })).totalCents).toBe(0)
  })

  test('never the email, the phone, the name, the street, the ZIP, the payment, or an id: nothing but the allowed fields is read', () => {
    const said = JSON.stringify(orderAnswer(order()))
    for (const leak of [EMAIL, PHONE, STREET, ZIP, NAME, INTENT, 'checkout', 'cs_test', 'order-']) expect(said).not.toContain(leak)
  })

  test('a custom link\'s order answers with a cart\'s key set, its lines from the frozen lines (no variant behind them)', () => {
    const frozen = JSON.stringify([{ variantId: null, productId: null, title: 'Tall Wave', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null }])
    const link = orderAnswer(order({ lines: [{ title: 'Tall Wave, Console / Walnut', quantity: 1, unitCents: 120_000 }], frozen, paidCents: 138_500, shippingCents: 18_500, taxCents: 0 }))
    expect(Object.keys(link).sort()).toEqual(Object.keys(orderAnswer(order())).sort())
    expect(link.lines).toEqual([{ title: 'Tall Wave', variantTitle: 'Console / Walnut', quantity: 1, unitCents: 120_000, lineCents: 120_000, imageSrc: null }])
    expect(link).toMatchObject({ state: 'paid', subtotalCents: 120_000, shippingCents: 18_500, totalCents: 138_500 })
    // an invoice's lines have no variant title: none is invented
    const invoice = orderAnswer(order({ lines: [{ title: 'Edge banding', quantity: 2, unitCents: 2_500 }], frozen: JSON.stringify([{ variantId: null, productId: null, title: 'Edge banding', variantTitle: '', collection: '', quantity: 2, unitCents: 2_500, fromStock: true, imageSrc: null }]) }))
    expect(invoice.lines).toEqual([{ title: 'Edge banding', variantTitle: '', quantity: 2, unitCents: 2_500, lineCents: 5_000, imageSrc: null }])
  })

  test('a shelf link\'s line reads as the product to the customer while the order\'s line keeps the office\'s name', () => {
    const frozen = JSON.stringify([{ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null, officeTitle: 'Stripe proof: Test Customer, Console / Walnut' }])
    const answer = orderAnswer(order({ lines: [{ title: 'Stripe proof: Test Customer, Console / Walnut', quantity: 1, unitCents: 120_000 }], frozen }))
    expect(answer.lines).toEqual([{ title: 'Warped Console', variantTitle: 'Console / Walnut', quantity: 1, unitCents: 120_000, lineCents: 120_000, imageSrc: null }])
    expect(JSON.stringify(answer)).not.toContain('Test Customer')
  })

  test('a pickup, an order with no stored address, and an address that is not data: no place', () => {
    expect(orderAnswer(order({ delivery: 'pickup' })).shipTo).toBeNull()
    expect(orderAnswer(order({ shipTo: null })).shipTo).toBeNull()
    expect(orderAnswer(order({ shipTo: 'not json' })).shipTo).toBeNull()
    expect(orderAnswer(order({ shipTo: JSON.stringify({ name: 'x' }) })).shipTo).toBeNull()
  })

  test('lines take the variant\'s title and the photo from the frozen line they were made from, only while they still are it', () => {
    expect(answerLines(order())).toEqual([
      { title: 'Shelf', variantTitle: 'Oak', quantity: 2, unitCents: 30_000, lineCents: 60_000, imageSrc: 'https://photos.invalid/shelf.jpg' },
      { title: 'Stool', variantTitle: '', quantity: 1, unitCents: 10_000, lineCents: 10_000, imageSrc: null },
    ])
    // A line the office has since retitled is its own, with no variant and no photo
    expect(answerLines(order({ lines: [{ title: 'Shelf, Walnut', quantity: 1, unitCents: 5, }] }))).toEqual([{ title: 'Shelf, Walnut', variantTitle: '', quantity: 1, unitCents: 5, lineCents: 5, imageSrc: null }])
    // An order with no checkout behind it, or frozen lines that cannot be read
    expect(answerLines(order({ frozen: null }))[0]).toMatchObject({ title: 'Shelf, Oak', variantTitle: '', imageSrc: null })
    expect(answerLines(order({ frozen: '{' }))[0]).toMatchObject({ title: 'Shelf, Oak', imageSrc: null })
  })

  test('a photo that is not an address is not passed on', () => {
    const frozen = JSON.stringify([{ title: 'Shelf', variantTitle: 'Oak', imageSrc: 'javascript:alert(1)' }])
    expect(answerLines(order({ frozen, lines: [{ title: 'Shelf, Oak', quantity: 1, unitCents: 1 }] }))[0].imageSrc).toBeNull()
  })
})

describe('the call', () => {
  test('401 without the secret, with a wrong one, with none configured; nothing is read', async () => {
    const { ask, find, deps } = harness(order() as never)
    expect((await ask({ authorization: null })).status).toBe(401)
    expect((await ask({ authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await ask({}, { ...deps, secret: undefined })).status).toBe(401)
    expect((await ask({ callerIp: '10.0.0.2' }, { ...deps, secret: '' })).status).toBe(401)
    expect(find).not.toHaveBeenCalled()
  })

  test('wrong secrets are counted per caller: the fourth is 429', async () => {
    const { ask } = harness()
    const statuses = []
    for (let i = 0; i < 4; i++) statuses.push((await ask({ authorization: 'Bearer wrong' })).status)
    expect(statuses).toEqual([401, 401, 401, 429])
  })

  test('a customer address is limited: the sixth call in a minute is 429, another address is not', async () => {
    const { ask } = harness(null, 'open', 5)
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await ask()).status)
    expect(statuses).toEqual([404, 404, 404, 404, 404, 429])
    expect((await ask({ clientIp: '203.0.113.99' })).status).toBe(404)
  })

  test('404s are identical: a token that names nothing, and one that is no token, with no query for the second', async () => {
    const { ask, find } = harness(null)
    const never = await ask()
    const bad = [await ask({ token: 'short' }), await ask({ token: 'A'.repeat(33) }), await ask({ token: `${'A'.repeat(31)}!` }), await ask({ token: '../../etc/passwd' }), await ask({ token: '' })]
    expect(never).toEqual(NOT_FOUND)
    for (const one of bad) expect(one).toEqual(never)
    expect(find).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(never.body)).toBe('{"problem":"not_found"}')
  })

  test('an order: its answer; each state', async () => {
    const states: [Partial<OrderView>, string][] = [
      [{}, 'paid'],
      [{ shipments: [{ carrier: null, trackingNumber: null, trackingUrl: null, status: 'in_transit', shippedAt: DAY, deliveredAt: null }] }, 'shipped'],
      [{ shipments: [{ carrier: null, trackingNumber: null, trackingUrl: null, status: 'delivered', shippedAt: DAY, deliveredAt: DAY }] }, 'delivered'],
      [{ refundedCents: 71_500 }, 'refunded'],
      [{ cancelled: true }, 'cancelled'],
    ]
    for (const [over, state] of states) {
      const answer = await harness({ kind: 'order', order: order(over) }).ask()
      expect(answer.status).toBe(200)
      expect(answer.body).toMatchObject({ state, number: 41 })
    }
  })

  test('an order that was never paid has nothing to show: the 404', async () => {
    expect(await harness({ kind: 'order', order: order({ paidDay: null, paidVia: null, paidCents: null }) }).ask()).toEqual(NOT_FOUND)
  })

  describe('an office order being paid on the website (it is not paid, and it holds a Stripe session or a clearing bank payment)', () => {
    const unpaid = (over: Partial<OrderView> = {}) => order({ paidDay: null, paidVia: null, paidCents: null, frozen: null, sessionId: 'cs_test_officeOrder', ...over })

    test('open while its session is open at Stripe, and while that session is over: the link can still be paid', async () => {
      for (const session of ['open', 'expired'] as const) {
        const { ask, readSession } = harness({ kind: 'order', order: unpaid() }, session)
        expect(await ask()).toEqual({ status: 200, body: { state: 'open' } })
        expect(readSession).toHaveBeenCalledExactlyOnceWith('cs_test_officeOrder')
      }
    })

    test('confirming once Stripe says the session is complete, before the payment is recorded: never the 404 between the two', async () => {
      const { ask, readSession } = harness({ kind: 'order', order: unpaid() }, 'complete')
      expect(await ask()).toEqual({ status: 200, body: { state: 'confirming' } })
      // Kept a few seconds: a done page polling asks Stripe once
      expect(await ask()).toEqual({ status: 200, body: { state: 'confirming' } })
      expect(readSession).toHaveBeenCalledTimes(1)
    })

    test('confirming while a bank payment is clearing, with or without a session, and Stripe is not asked', async () => {
      for (const sessionId of ['cs_test_officeOrder', null]) {
        const { ask, readSession } = harness({ kind: 'order', order: unpaid({ sessionId, clearing: true }) })
        expect(await ask()).toEqual({ status: 200, body: { state: 'confirming' } })
        expect(readSession).not.toHaveBeenCalled()
      }
    })

    test('with no session and nothing clearing it is the 404, as before', async () => {
      const { ask, readSession } = harness({ kind: 'order', order: unpaid({ sessionId: null }) })
      expect(await ask()).toEqual(NOT_FOUND)
      expect(readSession).not.toHaveBeenCalled()
    })

    test('a caller that asks for version 2 is answered as before: unpaid, with the order, and Stripe is not asked', async () => {
      for (const over of [{}, { clearing: true }]) {
        const { ask, readSession } = harness({ kind: 'order', order: unpaid(over) }, 'complete')
        expect((await ask({ version: '2' })).body).toMatchObject({ state: 'unpaid', number: 41 })
        expect(readSession).not.toHaveBeenCalled()
      }
    })

    test("version 2, a bank payment clearing: the unpaid answer says `clearing: true`, so the receipt can say it is waiting for the bank; with nothing clearing the key is not there", async () => {
      const waiting = (await harness({ kind: 'order', order: unpaid({ clearing: true }) }).ask({ version: '2' })).body as Record<string, unknown>
      expect(waiting).toMatchObject({ state: 'unpaid', clearing: true, payment: { status: 'unpaid' } })
      // Also with no session left on the order (it is cleared when the bank payment starts)
      expect((await harness({ kind: 'order', order: unpaid({ clearing: true, sessionId: null }) }).ask({ version: '2' })).body).toMatchObject({ state: 'unpaid', clearing: true })
      const plain = (await harness({ kind: 'order', order: unpaid() }).ask({ version: '2' })).body as Record<string, unknown>
      expect(plain.state).toBe('unpaid')
      expect('clearing' in plain).toBe(false)
      // The key is the only difference between the two answers
      expect(Object.keys(waiting).filter((key) => key !== 'clearing')).toEqual(Object.keys(plain))
    })

    test('`clearing` is said of an unpaid order only: never of a paid, cancelled or refunded one, whatever the column still holds', async () => {
      for (const one of [order({ clearing: true }), unpaid({ clearing: true, cancelled: true }), order({ clearing: true, paidCents: 71_821, refundedCents: 71_821 })]) {
        const body = (await harness({ kind: 'order', order: one }).ask({ version: '2' })).body as Record<string, unknown>
        expect(body.state).not.toBe('unpaid')
        expect('clearing' in body).toBe(false)
      }
      // And a caller that did not ask for version 2 is never given the key: a clearing payment is `confirming` to it
      expect((await harness({ kind: 'order', order: unpaid({ clearing: true }) }).ask()).body).toEqual({ state: 'confirming' })
    })

    test('once it is paid it is the order, whatever session it still names, and Stripe is not asked', async () => {
      const { ask, readSession } = harness({ kind: 'order', order: order({ sessionId: 'cs_test_officeOrder' }) }, 'complete')
      expect((await ask()).body).toMatchObject({ state: 'paid', number: 41 })
      expect(readSession).not.toHaveBeenCalled()
    })

    test('a cancelled order is answered as cancelled, never as open', async () => {
      const { ask, readSession } = harness({ kind: 'order', order: unpaid({ cancelled: true }) })
      expect((await ask()).body).toMatchObject({ state: 'cancelled' })
      expect(readSession).not.toHaveBeenCalled()
    })

    test('503 retry when Stripe cannot be asked or payments are off; the log names the session by its last 6 characters only', async () => {
      const failing = harness({ kind: 'order', order: unpaid() }, new Error(`No such session ${EMAIL}`))
      expect(await failing.ask()).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(failing.logs).toHaveLength(1)
      expect(failing.logs[0]).toContain('…eOrder')
      expect(failing.logs[0]).not.toContain('cs_test_officeOrder')
      expect(failing.logs[0]).not.toContain(EMAIL)
      expect(failing.logs[0]).not.toContain(TOKEN)
      const off = harness({ kind: 'order', order: unpaid() })
      expect(await off.ask({}, { ...off.deps, payments: null })).toEqual({ status: 503, body: { problem: 'retry' } })
    })
  })

  test('version 2 asks about an order that is not paid: answered as unpaid, with the total due and its steps; any other header value is the 404', async () => {
    const unpaid = order({ paidDay: null, paidVia: null, paidCents: null, step: 'in_production', stepDays: { in_production: '2026-12-12' }, frozen: null })
    const { ask, readSession } = harness({ kind: 'order', order: unpaid })
    const answer = await ask({ version: '2' })
    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({
      state: 'unpaid', number: 41, placedDay: '2026-12-10', subtotalCents: 70_000, totalCents: 71_821,
      payment: { status: 'unpaid', day: null, how: null, refundedCents: 0 },
    })
    expect((answer.body as ReturnType<typeof orderAnswer>).steps.map((step) => [step.key, step.reached, step.day])).toEqual([
      ['placed', true, '2026-12-10'], ['in_production', true, '2026-12-12'], ['built', false, null], ['shipped', false, null], ['delivered', false, null],
    ])
    expect(readSession).not.toHaveBeenCalled()
    for (const version of [null, undefined, '', '1', '3', '2.0', ' 2', 'two']) expect(await ask({ version })).toEqual(NOT_FOUND)
  })

  test('a caller that did not ask is never told unpaid: an order not paid that it is answered about (cancelled, or Stripe took money) keeps the old words', async () => {
    const cancelled = order({ paidDay: null, paidVia: null, paidCents: null, cancelled: true })
    expect((await harness({ kind: 'order', order: cancelled }).ask()).body).toMatchObject({ state: 'cancelled', steps: [] })
    expect((await harness({ kind: 'order', order: cancelled }).ask({ version: '2' })).body).toMatchObject({ state: 'cancelled', steps: [] })
    const refunded = order({ paidDay: null, paidVia: null, refundedCents: 71_500 })
    expect((await harness({ kind: 'order', order: refunded }).ask()).body).toMatchObject({ state: 'refunded', payment: { status: 'refunded', refundedCents: 71_500 }, steps: [] })
    const held = order({ paidDay: null, paidVia: null, refundedCents: 500 })
    expect((await harness({ kind: 'order', order: held }).ask()).body).toMatchObject({ state: 'paid' })
    expect((await harness({ kind: 'order', order: held }).ask({ version: '2' })).body).toMatchObject({ state: 'unpaid' })
    // A paid order reads the same with the header and without
    const paid = order({ step: 'built' })
    expect((await harness({ kind: 'order', order: paid }).ask({ version: '2' })).body).toEqual((await harness({ kind: 'order', order: paid }).ask()).body)
  })

  test('an order is read once and Stripe never asked', async () => {
    const { ask, readSession } = harness({ kind: 'order', order: order() })
    await ask()
    expect(readSession).not.toHaveBeenCalled()
  })

  test('a checkout: expired by its row, or by the clock, without asking Stripe when it holds no session', async () => {
    expect((await harness(open({ status: 'expired', sessionId: null })).ask()).body).toEqual({ state: 'expired' })
    expect((await harness(open({ expiresAt: new Date('2026-12-16T14:59:59Z'), sessionId: null })).ask()).body).toEqual({ state: 'expired' })
  })

  test('a checkout ended or past its time for more than a day is expired for good: Stripe is not asked; a day less a second, it still is', async () => {
    const day = 24 * 60 * 60 * 1000
    for (const status of ['expired', 'open'] as const) {
      const old = harness(open({ status, expiresAt: new Date(NOW.getTime() - day - 1) }), 'complete')
      expect((await old.ask()).body).toEqual({ state: 'expired' })
      expect(old.readSession).not.toHaveBeenCalled()
      const recent = harness(open({ status, expiresAt: new Date(NOW.getTime() - day + 1_000) }), 'complete')
      expect((await recent.ask()).body).toEqual({ state: 'confirming' })
      expect(recent.readSession).toHaveBeenCalledTimes(1)
    }
  })

  test('a checkout past its time whose session was paid in its last moments is being confirmed, not expired; Stripe failing leaves it expired', async () => {
    expect((await harness(open({ expiresAt: new Date('2026-12-16T14:59:59Z') }), 'complete').ask()).body).toEqual({ state: 'confirming' })
    expect((await harness(open({ status: 'expired' }), 'complete').ask()).body).toEqual({ state: 'confirming' })
    expect((await harness(open({ status: 'expired' }), 'expired').ask()).body).toEqual({ state: 'expired' })
    expect((await harness(open({ status: 'expired' }), new Error('down')).ask()).body).toEqual({ state: 'expired' })
  })

  test('confirming when Stripe says the session is complete, open otherwise (open, expired)', async () => {
    expect((await harness(open(), 'complete').ask()).body).toEqual({ state: 'confirming' })
    expect((await harness(open(), 'open').ask()).body).toEqual({ state: 'open' })
    expect((await harness(open(), 'expired').ask()).body).toEqual({ state: 'open' })
  })

  test('a checkout the webhook completed whose order is not there yet is confirming, without asking Stripe', async () => {
    const { ask, readSession } = harness(open({ status: 'completed' }))
    expect((await ask()).body).toEqual({ state: 'confirming' })
    expect(readSession).not.toHaveBeenCalled()
  })

  test('a checkout with no session yet is open and asks nothing', async () => {
    const { ask, readSession } = harness(open({ sessionId: null }))
    expect((await ask()).body).toEqual({ state: 'open' })
    expect(readSession).not.toHaveBeenCalled()
  })

  test('"open" is never served from memory: a burst all at once makes one read of Stripe, and the next call reads it again', async () => {
    const { ask, readSession } = harness(open(), 'open')
    const burst = await Promise.all(Array.from({ length: 4 }, () => ask()))
    for (const one of burst) expect(one.body).toEqual({ state: 'open' })
    expect(readSession).toHaveBeenCalledTimes(1)
    // the same instant, the read over: Stripe is asked again
    expect((await ask()).body).toEqual({ state: 'open' })
    expect(readSession).toHaveBeenCalledTimes(2)
  })

  test('an "open" read a moment before the payment is not what the next call is told', async () => {
    const { ask, deps } = harness(open(), 'open')
    expect((await ask()).body).toEqual({ state: 'open' })
    const paid = { ...deps, payments: { readSession: vi.fn(async () => ({ status: 'complete' })) } as unknown as CheckoutPayments }
    expect((await ask({}, paid)).body).toEqual({ state: 'confirming' })
  })

  test('"confirming" is kept as before: one read of Stripe for five seconds of calls, a second after', async () => {
    let now = NOW
    const { ask, readSession, deps } = harness(open(), 'complete')
    const using = { ...deps, now: () => now }
    const burst = await Promise.all(Array.from({ length: 4 }, () => ask({}, using)))
    for (const one of burst) expect(one.body).toEqual({ state: 'confirming' })
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(1)
    now = new Date(NOW.getTime() + 4_999)
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(1)
    now = new Date(NOW.getTime() + 5_000)
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(2)
  })

  test('a page that polls an open session reads Stripe no more often than the call\'s own limit lets it call', async () => {
    let now = NOW
    const { ask, readSession, deps } = harness(open(), 'open', 120)
    const using = { ...deps, now: () => now }
    const said: number[] = []
    // four calls a second for a minute, one after the other, from one customer address
    for (let i = 0; i < 240; i++) {
      now = new Date(NOW.getTime() + i * 250)
      said.push((await ask({}, using)).status)
    }
    expect(said.filter((status) => status === 200)).toHaveLength(120)
    expect(said.filter((status) => status === 429)).toHaveLength(120)
    expect(readSession).toHaveBeenCalledTimes(120)
  })

  test('the cache is per checkout', async () => {
    const { readSession, deps } = harness(open(), 'open')
    const other = harness(open({ id: 'checkout-2' }), 'open')
    const both = { ...other.deps, cache: deps.cache, payments: deps.payments }
    await harness(open(), 'open').ask({}, deps)
    await other.ask({}, both)
    expect(readSession).toHaveBeenCalledTimes(2)
  })

  test('a Stripe failure is 503 retry, logged by kind only, and not kept: the next call asks again', async () => {
    const { ask, readSession, logs } = harness(open(), Object.assign(new Error(`down: ${EMAIL} ${STREET}`), { type: 'StripeConnectionError' }))
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(readSession).toHaveBeenCalledTimes(2)
    for (const line of logs) for (const leak of [EMAIL, STREET, TOKEN, SECRET, 'cs_test_status', 'checkout-1']) expect(line).not.toContain(leak)
    expect(logs[0]).toMatch(/^Store order status: session …status could not be read: StripeConnectionError$/)
  })

  test('payments off: 503 for an open checkout', async () => {
    const { ask, deps, logs } = harness(open())
    expect(await ask({}, { ...deps, payments: null })).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(logs).toEqual(['Store order status: Stripe is not connected (the secret key)'])
  })

  test('the database failing is 503 retry, and no log line holds the token or the error\'s message', async () => {
    const { ask, logs } = harness(new Error(`failed query with params ${TOKEN} ${EMAIL}`))
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    for (const line of logs) for (const leak of [TOKEN, EMAIL, SECRET]) expect(line).not.toContain(leak)
  })

  test('no answer, whatever it is, holds the secret or the token', async () => {
    for (const found of [null, { kind: 'order', order: order() } as Found, open()]) {
      const said = JSON.stringify((await harness(found, 'open').ask()).body)
      expect(said).not.toContain(SECRET)
      expect(said).not.toContain(TOKEN)
    }
  })
})

describe('the session cache', () => {
  test('bounded: the oldest goes past the most it holds', async () => {
    const cache = createSessionCache(5_000, 3)
    for (let i = 0; i < 10; i++) await cache.read(`k${i}`, 1000 + i, async () => 'confirming')
    expect(cache.size()).toBe(3)
  })

  test('entries older than the time are dropped as the next read comes', async () => {
    const cache = createSessionCache(5_000, 100)
    await cache.read('a', 0, async () => 'confirming')
    await cache.read('b', 6_000, async () => 'confirming')
    expect(cache.size()).toBe(1)
  })

  test('"open" is dropped as soon as it is read; "confirming" stays', async () => {
    const cache = createSessionCache(5_000, 100)
    await cache.read('a', 0, async () => 'open')
    expect(cache.size()).toBe(0)
    await cache.read('b', 0, async () => 'confirming')
    expect(cache.size()).toBe(1)
  })

  test('two calls during one read make one read, also when it answers "open"; the call after it reads again', async () => {
    const cache = createSessionCache(5_000, 100)
    let answer!: (state: 'open' | 'confirming') => void
    const load = vi.fn(() => new Promise<'open' | 'confirming'>((resolve) => (answer = resolve)))
    const first = cache.read('a', 0, load)
    const second = cache.read('a', 10, load)
    expect(load).toHaveBeenCalledTimes(1)
    answer('open')
    expect(await Promise.all([first, second])).toEqual(['open', 'open'])
    const third = cache.read('a', 20, load)
    expect(load).toHaveBeenCalledTimes(2)
    answer('confirming')
    expect(await third).toBe('confirming')
    // kept now: no third read inside the five seconds
    expect(await cache.read('a', 30, load)).toBe('confirming')
    expect(load).toHaveBeenCalledTimes(2)
  })

  test('an "open" that answers after a newer read began does not drop the newer one', async () => {
    const cache = createSessionCache(1_000, 100)
    const answers: ((state: 'open' | 'confirming') => void)[] = []
    const load = vi.fn(() => new Promise<'open' | 'confirming'>((resolve) => answers.push(resolve)))
    const slow = cache.read('a', 0, load)
    // past the time, the first read still out: a second read begins and answers "confirming"
    const next = cache.read('a', 2_000, load)
    answers[1]('confirming')
    expect(await next).toBe('confirming')
    answers[0]('open')
    expect(await slow).toBe('open')
    expect(cache.size()).toBe(1)
    expect(await cache.read('a', 2_100, load)).toBe('confirming')
    expect(load).toHaveBeenCalledTimes(2)
  })
})

// A website order paid with a discount code: the status answer and the receipt draw Stripe's discount
describe('an order paid with a discount code', () => {
  // $700.00 of lines, 10% off: $70.00; shipping $15.00, tax $3.21: Stripe took $648.21
  const discounted = () => order({ discountCents: 7_000, paidCents: 64_821 })

  test('the subtotal is before the discount, the discount is said, and the total is what Stripe took: the four add up', () => {
    const answer = orderAnswer(discounted())
    expect(answer).toMatchObject({ state: 'paid', subtotalCents: 70_000, discountCents: 7_000, shippingCents: 1500, taxCents: 321, totalCents: 64_821, payment: { status: 'paid', how: 'online', refundedCents: 0 } })
    expect(answer.subtotalCents - answer.discountCents + answer.shippingCents + answer.taxCents).toBe(answer.totalCents)
    // No line's price is changed by the discount
    expect(answer.lines.map((line) => line.lineCents)).toEqual([60_000, 10_000])
  })

  test('the same total with no Stripe amount on the order (the sum less the discount): the two ways of reading it agree', () => {
    expect(orderAnswer({ ...discounted(), paidCents: null }).totalCents).toBe(64_821)
  })

  test('refunded in full is told from what Stripe took, the discounted total', () => {
    expect(orderAnswer({ ...discounted(), refundedCents: 64_821 })).toMatchObject({ state: 'refunded', payment: { status: 'refunded', refundedCents: 64_821 } })
    expect(orderAnswer({ ...discounted(), refundedCents: 64_820 }).state).toBe('paid')
  })

  test('the answer names no code: the discount is an amount only', () => {
    expect(JSON.stringify(orderAnswer(discounted()))).not.toMatch(/promo_|code/i)
  })
})
