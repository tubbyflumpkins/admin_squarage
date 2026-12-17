import { createRateLimit } from '@/lib/rateLimit'
import type { CheckoutPayments } from '@/payments/stripe'
import { customerAddress } from './checkoutCore'
import {
  NOT_FOUND, answerLines, createSessionCache, createStatusHandler, orderAnswer, orderStateOf,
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
  number: 41, paid: true, cancelled: false, paidCents: 71_500, refundedCents: null, delivery: 'shipping', shippingCents: 1500, taxCents: 321, discountCents: 0,
  shipTo: JSON.stringify({ name: NAME, phone: PHONE, address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: ZIP, country: 'US' } }),
  lines: [{ title: 'Shelf, Oak', quantity: 2, unitCents: 30_000 }, { title: 'Stool', quantity: 1, unitCents: 10_000 }],
  frozen: FROZEN, shipments: [], ...over,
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
    expect(Object.keys(answer).sort()).toEqual(['delivery', 'discountCents', 'lines', 'number', 'shipTo', 'shipments', 'shippingCents', 'state', 'subtotalCents', 'taxCents', 'totalCents'])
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
    expect(await harness({ kind: 'order', order: order({ paid: false, paidCents: null }) }).ask()).toEqual(NOT_FOUND)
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

  test('the cache: a burst, even all at once, makes one read of Stripe; a call five seconds later makes a second', async () => {
    let now = NOW
    const { ask, readSession, deps } = harness(open(), 'open')
    const using = { ...deps, now: () => now }
    const burst = await Promise.all(Array.from({ length: 4 }, () => ask({}, using)))
    for (const one of burst) expect(one.body).toEqual({ state: 'open' })
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(1)
    now = new Date(NOW.getTime() + 4_999)
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(1)
    now = new Date(NOW.getTime() + 5_000)
    await ask({}, using)
    expect(readSession).toHaveBeenCalledTimes(2)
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
    for (let i = 0; i < 10; i++) await cache.read(`k${i}`, 1000 + i, async () => 'open')
    expect(cache.size()).toBe(3)
  })

  test('entries older than the time are dropped as the next read comes', async () => {
    const cache = createSessionCache(5_000, 100)
    await cache.read('a', 0, async () => 'open')
    await cache.read('b', 6_000, async () => 'open')
    expect(cache.size()).toBe(1)
  })
})
