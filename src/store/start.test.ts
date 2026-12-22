// @vitest-environment node
import { RatesUnknown } from '@/shipping/rates'
import { testFlatRateSource } from '@/shipping/testFlatRate'
import { CHECKOUT_SECONDS, STATUS_TOKEN, newStatusToken } from './checkout'
import { createTurns, storeLimits } from './checkoutCore'
import { CUSTOMER, SECRET, expectCleanLogs, fakeDeps, stripeFailure, type FakeDeps } from './checkoutFakes'
import type { CheckoutRow } from './checkoutRows'
import { createShippingHandler } from './shipping'
import { linesHash } from './linesHash'
import { createStartHandler, sessionVerdict, type StartInput } from './start'

const BEARER = `Bearer ${SECRET}`
const cart = (lines: { variantId: string; quantity: number; unitCents?: number }[], more: Record<string, unknown> = {}) => ({ source: { kind: 'cart', lines }, delivery: 'ship', ...more })
const ONE = [{ variantId: 'v-oak', quantity: 1 }]

function setup() {
  const limits = storeLimits()
  const turns = createTurns()
  const start = createStartHandler(limits, turns)
  const shipping = createShippingHandler(limits, turns)
  const ask = (deps: FakeDeps, body: unknown, over: Partial<StartInput> = {}) => start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body, ...over }, deps)
  const address = (deps: FakeDeps, checkoutId: string, state = 'TX') =>
    shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId, body: { name: CUSTOMER.name, phone: CUSTOMER.phone, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state, postal_code: CUSTOMER.postal_code, country: 'US' } } }, deps)
  return { ask, address }
}

type Started = { checkoutId: string; statusToken: string; clientSecret: string; publishableKey: string; expiresAt: string; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; changes: unknown[]; shipping: unknown; shipTo: unknown; options: { id: string; amountCents: number }[]; selectedId: string | null }
const body = (answer: { body: unknown }) => answer.body as Started

describe('the secret and the limits', () => {
  test('401 without the secret, with a wrong one, and for everyone while the secret is unset; nothing is read or made', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    for (const authorization of [null, 'Bearer wrong', SECRET, 'Bearer ']) {
      expect(await ask(deps, cart(ONE), { authorization })).toEqual({ status: 401, body: { problem: 'unauthorized' } })
    }
    for (const secret of [undefined, '', '  ']) {
      const unset = fakeDeps({ secret })
      for (const authorization of [null, 'Bearer ', 'Bearer undefined', BEARER]) expect((await ask(unset, cart(ONE), { authorization })).status).toBe(401)
    }
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('the body is read only after the secret matched and the limit allowed', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    let reads = 0
    const readBody = async () => { reads += 1; return cart(ONE) }
    expect((await ask(deps, undefined, { authorization: 'Bearer wrong', readBody })).status).toBe(401)
    expect((await ask(deps, undefined, { authorization: null, readBody })).status).toBe(401)
    expect(reads).toBe(0)
    expect((await ask(deps, undefined, { readBody })).status).toBe(200)
    expect(reads).toBe(1)
  })

  test('wrong secrets are slowed: past 30 a minute from one address the answer is 429, and the right secret still works', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    for (let n = 0; n < 30; n++) expect((await ask(deps, cart(ONE), { authorization: 'Bearer wrong' })).status).toBe(401)
    expect(await ask(deps, cart(ONE), { authorization: 'Bearer wrong' })).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
    expect((await ask(deps, cart(ONE))).status).toBe(200)
  })

  test('the start call is limited per customer address (the header), and per caller when the header is absent or not an address', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    for (let n = 0; n < 30; n++) expect((await ask(deps, { nonsense: true })).status).toBe(422)
    expect(await ask(deps, cart(ONE))).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
    // another customer, through the same server, is not held up
    expect((await ask(deps, cart(ONE), { clientIp: '203.0.113.8' })).status).toBe(200)
    // no header, or one that is not an address: the caller's own address is counted
    for (let n = 0; n < 15; n++) expect((await ask(deps, { nonsense: true }, { clientIp: null })).status).toBe(422)
    for (let n = 0; n < 15; n++) expect((await ask(deps, { nonsense: true }, { clientIp: 'not an address <script>' })).status).toBe(422)
    expect((await ask(deps, cart(ONE), { clientIp: null })).status).toBe(429)
    // a minute on, it is open again
    deps.at.now = new Date(deps.at.now.getTime() + 61_000)
    expect((await ask(deps, cart(ONE))).status).toBe(200)
  })
})

describe('the body', () => {
  test('422 invalid for a body that is not the request, more than 50 lines, a quantity that is not whole, a bad email, or a bad delivery', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    const many = Array.from({ length: 51 }, (_, n) => ({ variantId: `v${n}`, quantity: 1 }))
    const bad = [
      null, 'text', [], {}, { source: { kind: 'cart', lines: ONE } }, cart(many), cart([{ variantId: 'v-oak', quantity: 1.5 }]), cart([{ variantId: '', quantity: 1 }]),
      cart([{ variantId: 'v-oak', quantity: 1, unitCents: -1 }]), cart(ONE, { delivery: 'teleport' }), cart(ONE, { contact: { email: 'not-an-email' } }), { source: { kind: 'basket', lines: ONE }, delivery: 'ship' },
    ]
    for (const each of bad) expect(await ask(deps, each), JSON.stringify(each)?.slice(0, 60)).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('422 empty when nothing is left to buy: no lines, or every line gone', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    expect(await ask(deps, cart([]))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(await ask(deps, cart([{ variantId: 'v-walnut', quantity: 1 }, { variantId: 'nope', quantity: 2 }]))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('a cart that cannot be charged (under 50 cents, or past what an order holds) is invalid', async () => {
    const { ask } = setup()
    const cheap = fakeDeps({ catalog: async () => ({ collections: [], products: [{ id: 'p', title: 'Free', optionNames: [], collectionId: null }], variants: [{ id: 'v-free', productId: 'p', optionValues: [], priceCents: 0, forSale: true }], photos: [] }) })
    expect(await ask(cheap, cart([{ variantId: 'v-free', quantity: 3 }]))).toEqual({ status: 422, body: { problem: 'invalid' } })
    const dear = fakeDeps({ catalog: async () => ({ collections: [], products: [{ id: 'p', title: 'Dear', optionNames: [], collectionId: null }], variants: [{ id: 'v-dear', productId: 'p', optionValues: [], priceCents: 999_999_999, forSale: true }], photos: [] }) })
    expect(await ask(dear, cart([{ variantId: 'v-dear', quantity: 2 }]))).toEqual({ status: 422, body: { problem: 'invalid' } })
    // one unit past Stripe's own most, though the order could hold it: invalid, not a retry that never ends
    const dearUnit = fakeDeps({ catalog: async () => ({ collections: [], products: [{ id: 'p', title: 'Dear', optionNames: [], collectionId: null }], variants: [{ id: 'v-dear', productId: 'p', optionValues: [], priceCents: 100_000_000, forSale: true }], photos: [] }) })
    expect(await ask(dearUnit, cart([{ variantId: 'v-dear', quantity: 1 }]))).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(cheap.stripe.calls).toEqual([])
    expect(dear.stripe.calls).toEqual([])
    expect(dearUnit.stripe.calls).toEqual([])
  })
})

describe('what is not set up', () => {
  test('STORE_SITE_URL unset: 503 retry, and one log line that names the variable', async () => {
    const { ask } = setup()
    const deps = fakeDeps({ siteUrl: null })
    expect(await ask(deps, cart(ONE))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.logs).toEqual(['Store checkout: STORE_SITE_URL is not set, so no session can be made'])
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('no Stripe, or no publishable key: 503 retry, one line', async () => {
    const { ask } = setup()
    for (const over of [{ payments: null }, { publishableKey: null }]) {
      const deps = fakeDeps(over)
      expect(await ask(deps, cart(ONE))).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(deps.logs).toHaveLength(1)
      expect(deps.db.calls).toEqual([])
    }
  })

  test('a pickup and the tax location, the four ways: refused only with the tax switch on and no location; with the switch off there are no tax details at all', async () => {
    const { ask } = setup()
    const detailsOf = (deps: FakeDeps) => deps.stripe.of('create')[0].request.line_items.map((line) => (line.price_data.product_data as { tax_details?: unknown }).tax_details)
    for (const [tax, pickupLocation] of [[true, null], [false, null], [true, 'taxloc_unit'], [false, 'taxloc_unit']] as const) {
      const deps = fakeDeps()
      Object.assign(deps.tax, { tax, pickupLocation })
      const answer = await ask(deps, cart(ONE, { delivery: 'pickup' }))
      if (tax && pickupLocation === null) {
        expect(answer).toEqual({ status: 503, body: { problem: 'retry' } })
        expect(deps.logs).toEqual(['Store checkout: STRIPE_TAX_PICKUP_LOCATION is not set, so a pickup cannot be started'])
        expect(deps.stripe.calls).toEqual([])
      } else {
        expect(answer.status).toBe(200)
        expect(detailsOf(deps)).toEqual(tax ? [{ tax_code: 'txcd_99999999', performance_location: 'taxloc_unit' }] : [undefined])
      }
      // a delivery never needs it
      expect((await ask(deps, cart(ONE))).status).toBe(200)
    }
  })

  test('the settings or the catalog not read: 503 retry, a fixed line', async () => {
    const { ask } = setup()
    const noSettings = fakeDeps({ settings: async () => { throw new Error(`select … ${CUSTOMER.email}`) } })
    expect((await ask(noSettings, cart(ONE))).status).toBe(503)
    expect(noSettings.logs).toEqual(['Store checkout: could not read the settings'])
    const noCatalog = fakeDeps({ catalog: async () => { throw new Error(`select … ${CUSTOMER.email}`) } })
    expect((await ask(noCatalog, cart(ONE))).status).toBe(503)
    expect(noCatalog.logs).toEqual(['Store checkout: could not read the catalog'])
    expectCleanLogs(noSettings)
    expectCleanLogs(noCatalog)
  })
})

describe('a new checkout', () => {
  test('the row, then the session, then its id on the row; the answer carries every field', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    const answer = await ask(deps, cart([{ variantId: 'v-oak', quantity: 2, unitCents: 19_000 }, { variantId: 'v-stool', quantity: 150 }, { variantId: 'v-walnut', quantity: 1 }], { contact: { name: ` ${CUSTOMER.name} `, email: CUSTOMER.email, phone: '' } }))
    expect(answer.status).toBe(200)
    const [ids] = deps.minted
    const made = deps.stripe.of('create')[0]
    expect(answer.body).toEqual({
      checkoutId: ids.checkoutId,
      statusToken: ids.statusToken,
      clientSecret: deps.stripe.sessions.get(made.id)!.clientSecret,
      publishableKey: 'pk_test_unitPublishable',
      expiresAt: '2026-12-16T14:00:00.000Z',
      delivery: 'ship',
      lines: [
        { variantId: 'v-oak', title: 'Shelf', variantTitle: 'Oak', quantity: 2, unitCents: 20_000, lineCents: 40_000, imageSrc: 'https://photos.test/shelf.jpg' },
        { variantId: 'v-stool', title: 'Stool', variantTitle: 'Default Title', quantity: 99, unitCents: 4_500, lineCents: 445_500, imageSrc: null },
      ],
      subtotalCents: 485_500,
      changes: [{ variantId: 'v-oak', reason: 'price' }, { variantId: 'v-stool', reason: 'quantity' }, { variantId: 'v-walnut', reason: 'gone' }],
      shipping: { mode: 'calculated' },
      shipTo: null,
      // the name and phone the row holds, as it holds them (trimmed, an empty one null); never the email
      contact: { name: CUSTOMER.name, phone: null },
      options: [],
      selectedId: null,
    })

    // the row: a cart, open, with the minted ids, the frozen lines, the contact, four hours
    const row = deps.db.held.get(ids.checkoutId)!
    expect(row).toMatchObject({ kind: 'cart', status: 'open', orderId: ids.orderId, statusToken: ids.statusToken, sessionId: made.id, subtotalCents: 485_500, delivery: 'ship', shipTo: null, offers: null, contact: { name: CUSTOMER.name, email: CUSTOMER.email, phone: null } })
    expect(row.expiresAt.getTime() - deps.at.now.getTime()).toBe(CHECKOUT_SECONDS * 1000)
    expect(row.lines[0]).toEqual({ variantId: 'v-oak', productId: 'p1', title: 'Shelf', variantTitle: 'Oak', collection: 'Warped', quantity: 2, unitCents: 20_000, fromStock: false, imageSrc: 'https://photos.test/shelf.jpg' })
    // the order: the row before Stripe, the session's id after
    expect(deps.db.calls.map((call) => call.op)).toEqual(['insert', 'change'])
    expect(deps.db.calls[1].change).toEqual({ sessionId: made.id })

    // the session: the delivery shape, named for the order and the checkout, expiring with the row, the catalog's price
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['create'])
    expect(made.request).toMatchObject({
      ui_mode: 'elements', permissions: { update_shipping_details: 'server_only' }, client_reference_id: ids.orderId,
      metadata: { order_id: ids.orderId, checkout_id: ids.checkoutId }, return_url: `https://www.site.test/checkout/done?t=${ids.statusToken}`,
      expires_at: Math.floor(row.expiresAt.getTime() / 1000),
    })
    expect(made.request.line_items.map((line) => [line.price_data.product_data.name, line.price_data.unit_amount, line.quantity])).toEqual([['Shelf, Oak', 20_000, 2], ['Stool', 4_500, 99]])
    expect(made.request).not.toHaveProperty('shipping_options')
    expect(made.request.metadata.request_fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(deps.logs).toEqual([])
  })

  test('a pickup: the pickup shape, and the answer says so', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    const answer = await ask(deps, cart(ONE, { delivery: 'pickup' }))
    expect(body(answer)).toMatchObject({ delivery: 'pickup', shipping: { mode: 'pickup' } })
    const { request } = deps.stripe.of('create')[0]
    expect(request.shipping_options).toHaveLength(1)
    expect(request).not.toHaveProperty('permissions')
    expect(request.line_items[0].price_data.product_data.tax_details).toEqual({ tax_code: 'txcd_99999999', performance_location: 'taxloc_unit' })
  })

  test('the tax switch off: no automatic tax and no tax code on the session', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    deps.tax.tax = false
    await ask(deps, cart(ONE))
    const { request } = deps.stripe.of('create')[0]
    expect(request).not.toHaveProperty('automatic_tax')
    expect(request.line_items[0].price_data).toEqual({ currency: 'usd', unit_amount: 20_000, product_data: { name: 'Shelf, Oak' } })
  })

  test('a status token is random, url-safe, 32 characters (192 bits)', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newStatusToken()))
    expect(tokens.size).toBe(200)
    for (const token of tokens) expect(token).toMatch(STATUS_TOKEN)
  })

  test('the row not saved: 503, and nothing is asked of Stripe', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    deps.db.failNext = 'insert'
    expect(await ask(deps, cart(ONE, { contact: CUSTOMER }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls).toEqual([])
    expect(deps.logs).toEqual([`Store checkout …${deps.minted[0].checkoutId.slice(-6)}: the checkout could not be saved: NeonDbError`])
    expectCleanLogs(deps)
  })

  test('the session not made: 503, the row is ended, and the log names the checkout and the kind of failure only', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    deps.stripe.failNext = 'create'
    expect(await ask(deps, cart(ONE, { contact: CUSTOMER }))).toEqual({ status: 503, body: { problem: 'retry' } })
    const [ids] = deps.minted
    expect(deps.db.held.get(ids.checkoutId)).toMatchObject({ status: 'expired', sessionId: null })
    expect(deps.logs).toEqual([`Store checkout …${ids.checkoutId.slice(-6)}: no Stripe session was made: StripeAPIError (type api_error, code fake_code)`])
    expectCleanLogs(deps)
  })

  test('the session made but not kept on the row: it is expired, so no open session is left with no row', async () => {
    const { ask } = setup()
    for (const how of ['lost', 'failed'] as const) {
      const deps = fakeDeps()
      if (how === 'lost') deps.db.loseChange = 1
      else deps.db.failNext = 'change'
      expect(await ask(deps, cart(ONE))).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(deps.stripe.calls.map((call) => call.op)).toEqual(['create', 'expire'])
      expect(deps.stripe.open()).toEqual([])
      expectCleanLogs(deps)
    }
  })
})

describe('a session that cannot be let go', () => {
  test('its expire is tried twice; a second failure is logged once, with the short forms of the checkout and the session', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    deps.db.loseChange = 1
    let tries = 0
    deps.payments = { ...deps.payments!, expireSession: async () => { tries += 1; throw stripeFailure() } }
    expect(await ask(deps, cart(ONE))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(tries).toBe(2)
    const made = [...deps.stripe.sessions.keys()][0]
    expect(deps.logs.filter((line) => line.includes('could not be expired'))).toEqual([`Store checkout …${deps.minted[0].checkoutId.slice(-6)}: session …${made.slice(-6)} was not kept and could not be expired: StripeAPIError (type api_error, code fake_code)`])
    expectCleanLogs(deps)
  })

  test('the second try is enough: nothing is logged', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    deps.db.loseChange = 1
    const real = deps.payments!.expireSession
    let tries = 0
    deps.payments = { ...deps.payments!, expireSession: async (id) => { tries += 1; if (tries === 1) throw stripeFailure(); return real(id) } }
    await ask(deps, cart(ONE))
    expect(tries).toBe(2)
    expect(deps.stripe.open()).toEqual([])
    expect(deps.logs.filter((line) => line.includes('could not be expired'))).toEqual([])
  })
})

/** A started delivery checkout, and its ids. */
async function begun(lines = ONE, more: Record<string, unknown> = {}) {
  const tools = setup()
  const deps = fakeDeps()
  const first = body(await tools.ask(deps, cart(lines, more)))
  deps.db.calls.length = 0
  deps.stripe.calls.length = 0
  return { ...tools, deps, first, id: first.checkoutId, row: () => deps.db.held.get(first.checkoutId)! }
}

describe('an id that is not this cart\'s open checkout starts anew', () => {
  test('unknown, or not an id at all: a new checkout, and no row is looked up for one that is not an id', async () => {
    const { ask, deps, first } = await begun()
    const unknown = body(await ask(deps, cart(ONE, { checkoutId: '99999999-9999-4999-8999-999999999999' })))
    expect(unknown.checkoutId).not.toBe(first.checkoutId)
    expect(unknown.checkoutId).toBe(deps.minted[1].checkoutId)
    deps.db.calls.length = 0
    const malformed = body(await ask(deps, cart(ONE, { checkoutId: "x' or 1=1 --" })))
    expect(malformed.checkoutId).toBe(deps.minted[2].checkoutId)
    expect(deps.db.calls.filter((call) => call.op === 'read')).toEqual([])
    // the first checkout is untouched
    expect(deps.db.held.get(first.checkoutId)).toMatchObject({ status: 'open' })
  })

  test('expired, by its row or by the clock or by Stripe: a new checkout with a new session, and the old row is ended', async () => {
    for (const how of ['row', 'clock', 'stripe', 'gone'] as const) {
      const { ask, deps, first, id, row } = await begun()
      const old = row().sessionId!
      if (how === 'row') deps.db.touch(id, { status: 'expired' })
      if (how === 'clock') deps.at.now = new Date(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000)
      if (how === 'stripe') deps.stripe.sessions.get(old)!.status = 'expired'
      if (how === 'gone') deps.stripe.sessions.delete(old)
      const next = body(await ask(deps, cart(ONE, { checkoutId: id })))
      expect(next.checkoutId, how).not.toBe(first.checkoutId)
      expect(next.statusToken).not.toBe(first.statusToken)
      expect(next.clientSecret).not.toBe(first.clientSecret)
      expect(row().status, how).toBe('expired')
      expect(deps.stripe.of('create')).toHaveLength(1)
      // nothing is done to the old session
      expect(deps.stripe.calls.filter((call) => call.op === 'update' || call.op === 'expire')).toEqual([])
    }
  })

  test('a foreign id (another kind of checkout) starts anew, and nothing of that checkout is in the answer or changed', async () => {
    const { ask } = setup()
    const foreign: CheckoutRow = {
      id: '77777777-7777-4777-8777-777777777777', kind: 'link', status: 'open', orderId: 'foreign-order', statusToken: 'foreignStatusTokenAbCdEfGhIjKlMn', sessionId: 'cs_test_foreign', shareToken: 'foreignLinkTokenAbCdEf', shareOption: 1, shareFingerprint: 'foreign-print',
      lines: [{ variantId: null, productId: null, title: 'Foreign custom shelf', variantTitle: '', collection: 'Custom', quantity: 1, unitCents: 777_700, fromStock: false, imageSrc: null }],
      subtotalCents: 777_700, delivery: 'ship', contact: { name: 'Foreign Person', email: 'foreign@example.test', phone: null },
      shipTo: { name: 'Foreign Person', address: { line1: '7 Foreign Rd', city: 'Elsewhere', state: 'CA', postal_code: '90012', country: 'US' } }, offers: null,
      expiresAt: new Date('2026-12-16T13:00:00Z'), marker: 'foreign-marker',
    }
    for (const status of ['open', 'completed'] as const) {
      const deps = fakeDeps({}, [{ ...foreign, status }])
      const answer = await ask(deps, cart(ONE, { checkoutId: foreign.id }))
      expect(answer.status).toBe(200)
      const text = JSON.stringify(answer.body)
      for (const theirs of [foreign.id, 'foreign', 'Foreign', '777700', '7 Foreign Rd', 'Elsewhere', '90012']) expect(text).not.toContain(theirs)
      expect(body(answer).checkoutId).toBe(deps.minted[0].checkoutId)
      // their row is as it was, and their session was never asked about
      expect(deps.db.held.get(foreign.id)).toEqual({ ...foreign, status })
      expect(deps.stripe.calls.some((call) => call.id === 'cs_test_foreign')).toBe(false)
    }
  })
})

describe('the same checkout', () => {
  test('unchanged lines: the same answer again, and nothing is asked of Stripe but a read', async () => {
    const { ask, deps, first, id, row } = await begun([{ variantId: 'v-oak', quantity: 2 }])
    const before = structuredClone(row())
    const again = await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id }))
    expect(again.body).toEqual(first)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(deps.db.calls.map((call) => call.op)).toEqual(['read'])
    expect(row()).toEqual(before)
    // the same cart written another way (the same variant twice) is the same lines too
    await ask(deps, cart([{ variantId: 'v-oak', quantity: 1 }, { variantId: 'v-oak', quantity: 1 }], { checkoutId: id }))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'read'])
  })

  test('unchanged lines with a contact: the row takes it, Stripe is asked nothing more', async () => {
    const { ask, deps, id, row } = await begun()
    const answer = await ask(deps, cart(ONE, { checkoutId: id, contact: { email: CUSTOMER.email, phone: CUSTOMER.phone } }))
    expect(answer.status).toBe(200)
    expect(row().contact).toEqual({ name: null, email: CUSTOMER.email, phone: CUSTOMER.phone })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    // the same contact again writes nothing
    deps.db.calls.length = 0
    await ask(deps, cart(ONE, { checkoutId: id, contact: { email: CUSTOMER.email } }))
    expect(deps.db.calls.map((call) => call.op)).toEqual(['read'])
  })

  test('changed lines, no address yet: the session\'s lines are updated in place, in one call with nothing else in it', async () => {
    const { ask, deps, first, id, row } = await begun()
    const session = row().sessionId!
    const answer = await ask(deps, cart([{ variantId: 'v-oak', quantity: 3 }, { variantId: 'v-stool', quantity: 1 }], { checkoutId: id }))
    expect(body(answer)).toMatchObject({ checkoutId: id, statusToken: first.statusToken, clientSecret: first.clientSecret, subtotalCents: 64_500, shipTo: null, options: [], selectedId: null })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    const [{ update }] = deps.stripe.of('update')
    // The lines and their hash, and nothing else: the session then says which lines it holds
    expect(Object.keys(update).sort()).toEqual(['line_items', 'metadata'])
    expect('line_items' in update && update.line_items.map((line) => [line.price_data.unit_amount, line.quantity])).toEqual([[20_000, 3], [4_500, 1]])
    expect('metadata' in update && update.metadata).toEqual({ lines_hash: linesHash(row().lines) })
    expect(deps.stripe.sessions.get(session)!.linesHash).toBe(linesHash(row().lines))
    expect(row()).toMatchObject({ sessionId: session, subtotalCents: 64_500, status: 'open' })
    expect(row().lines.map((line) => line.quantity)).toEqual([3, 1])
    // the row was written before Stripe was asked
    expect(deps.db.calls.map((call) => call.op)).toEqual(['read', 'change'])
  })

  test('changed lines with an address stored: the lines, the address and the offers quoted again go in ONE update', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    const offered = (await address(deps, id)).body as { options: { id: string }[] }
    deps.stripe.calls.length = 0
    const quoted: unknown[] = []
    deps.quote.rates = { quote: async (lines) => { quoted.push(lines); return [{ kind: 'carrier', label: 'Ground', amountCents: 7_000 }] } }
    const answer = await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id }))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    const [{ update }] = deps.stripe.of('update')
    expect(Object.keys(update).sort()).toEqual(['collected_information', 'line_items', 'metadata', 'shipping_options'])
    expect(update).toMatchObject({
      line_items: [{ quantity: 2 }],
      collected_information: { shipping_details: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } } },
      shipping_options: [{ shipping_rate_data: { display_name: 'Ground', fixed_amount: { amount: 7_000, currency: 'usd' } } }],
    })
    // quoted for the NEW lines
    expect(quoted).toEqual([[{ variantId: 'v-oak', productId: 'p1', quantity: 2, unitCents: 20_000 }]])
    // new rate ids, stored and answered; the totals are Stripe's (its tax is in them)
    const next = body(answer)
    expect(next.options).toHaveLength(1)
    expect(next.options[0]).toMatchObject({ kind: 'carrier', label: 'Ground', amountCents: 7_000 })
    expect(offered.options.map((offer) => offer.id)).not.toContain(next.options[0].id)
    expect(next.selectedId).toBe(next.options[0].id)
    expect(next.clientSecret).toBe(first.clientSecret)
    expect(row().offers).toEqual({ options: next.options, selectedId: next.options[0].id, totals: { subtotalCents: 40_000, discountCents: 0, shippingCents: 7_000, taxCents: 4_700, totalCents: 51_700 } })
    expect(row().shipTo).toMatchObject({ name: CUSTOMER.name })
  })

  test('quoted again for changed lines, a carrier offer keeps its carrier and service in the row and is answered without them', async () => {
    const { ask, address, deps, id, row } = await begun()
    await address(deps, id)
    deps.quote.rates = { quote: async () => [{ kind: 'carrier', label: 'UPS Ground', amountCents: 7_000, minDays: 3, maxDays: 3, carrier: 'UPS', serviceToken: 'ups_ground' }] }
    const answer = await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id }))
    const next = body(answer)
    expect(Object.keys(next.options[0]).sort()).toEqual(['amountCents', 'id', 'kind', 'label', 'maxDays', 'minDays'])
    expect(row().offers!.options[0]).toMatchObject({ carrier: 'UPS', serviceToken: 'ups_ground' })
    // a plain reload of the same cart answers the stored offer, still without them
    const again = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    expect(Object.keys(again.options[0]).sort()).toEqual(['amountCents', 'id', 'kind', 'label', 'maxDays', 'minDays'])
    expect(row().offers!.options[0]).toMatchObject({ carrier: 'UPS', serviceToken: 'ups_ground' })
  })

  test('changed lines with an address and a rate source that is too slow: the same as no rates, the session is replaced and the address cleared', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    deps.rateBudgetMs = 20
    deps.quote.rates = { quote: async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return [{ kind: 'carrier', label: 'Late', amountCents: 100 }] } }
    const answer = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    expect(answer.clientSecret).not.toBe(first.clientSecret)
    expect(answer).toMatchObject({ shipTo: null, options: [] })
    expect(row()).toMatchObject({ shipTo: null, offers: null })
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: the rates could not be read: RateSourceTimeout`])
  })

  // The start call keeps this rule for a carrier that could not say too (the shipping call answers "try again"
  // then): a "try again" here would make the page put the customer's edit of the order back. The new lines go on a
  // new session with no address, and the page posts the address again through the shipping call, which asks again.
  test('changed lines with an address and a carrier that could not say: the session is replaced and the address cleared, as for no rates', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    deps.stripe.calls.length = 0
    deps.quote.rates = { quote: async () => { throw new RatesUnknown() } }
    const answer = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(answer.clientSecret).not.toBe(first.clientSecret)
    expect(answer).toMatchObject({ shipTo: null, options: [], subtotalCents: 40_000 })
    expect(row()).toMatchObject({ shipTo: null, offers: null, status: 'open' })
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: the rates could not be read: RatesUnknown`])
  })

  test('changed lines and Stripe refuses the stored address: the session is replaced, the address and offers cleared, a new client secret (never a retry that repeats)', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    const old = row().sessionId!
    deps.stripe.refuseAddress = true
    const answer = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    expect(answer.clientSecret).not.toBe(first.clientSecret)
    expect(answer).toMatchObject({ shipTo: null, options: [], selectedId: null, subtotalCents: 40_000 })
    expect(deps.stripe.sessions.get(old)!.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([row().sessionId])
    expect(row()).toMatchObject({ shipTo: null, offers: null, subtotalCents: 40_000, status: 'open' })
    expectCleanLogs(deps)
    // and the same call again is steady: nothing more to repair
    deps.stripe.refuseAddress = false
    deps.stripe.calls.length = 0
    expect((await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id }))).status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
  })

  test('changed lines with an address that can no longer be priced: the session is replaced and the address cleared, never an address with no offer', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    const old = row().sessionId!
    deps.stripe.calls.length = 0
    deps.quote.rates = { quote: async () => 'no_rates' }
    const next = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(next).toMatchObject({ checkoutId: id, shipTo: null, options: [], selectedId: null, subtotalCents: 40_000 })
    expect(next.clientSecret).not.toBe(first.clientSecret)
    expect(deps.stripe.sessions.get(old)!.status).toBe('expired')
    expect(row()).toMatchObject({ shipTo: null, offers: null, status: 'open' })
    expect(deps.stripe.open()).toEqual([row().sessionId])
  })

  // A pickup has no shipTo, so a reload would empty the page's Full name: the answer carries what the row holds.
  test('the answer carries the row\'s own name and phone: after a reload on Pick up, with a change in the same call, and after a replacement; never the email', async () => {
    const { ask, deps, id, row } = await begun(ONE, { delivery: 'pickup', contact: { name: CUSTOMER.name, email: CUSTOMER.email, phone: CUSTOMER.phone } })
    // the reload: the page names the checkout and sends no contact
    const reload = await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' }))
    expect(reload.body).toMatchObject({ checkoutId: id, shipTo: null, contact: { name: CUSTOMER.name, phone: CUSTOMER.phone } })
    expect(Object.keys((reload.body as { contact: object }).contact).sort()).toEqual(['name', 'phone'])
    expect(JSON.stringify(reload.body)).not.toContain(CUSTOMER.email)
    // a field the same call changes is answered as it is now stored; a field it does not name is kept
    const changed = await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup', contact: { name: 'Another Name' } }))
    expect(changed.body).toMatchObject({ contact: { name: 'Another Name', phone: CUSTOMER.phone } })
    expect(row().contact).toMatchObject({ name: 'Another Name', phone: CUSTOMER.phone })
    // a replacement (the other shape) keeps the row, so it keeps the contact
    const replaced = await ask(deps, cart(ONE, { checkoutId: id, delivery: 'ship' }))
    expect(replaced.body).toMatchObject({ delivery: 'ship', shipTo: null, contact: { name: 'Another Name', phone: CUSTOMER.phone } })
    expect(JSON.stringify(replaced.body)).not.toContain(CUSTOMER.email)
    // a checkout with no contact at all answers both keys null
    const bare = await begun()
    expect((await bare.ask(bare.deps, cart(ONE, { checkoutId: bare.id }))).body).toMatchObject({ contact: { name: null, phone: null } })
    expect(bare.first).toMatchObject({ contact: { name: null, phone: null } })
  })

  test('a changed delivery expires the session and makes one of the other shape on the same row, with a new client secret', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    const old = row().sessionId!
    deps.stripe.calls.length = 0
    deps.at.now = new Date(deps.at.now.getTime() + 60 * 60 * 1000)
    const next = body(await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(deps.stripe.of('expire')[0].id).toBe(old)
    expect(next).toMatchObject({ checkoutId: id, statusToken: first.statusToken, delivery: 'pickup', shipping: { mode: 'pickup' }, shipTo: null, options: [], selectedId: null })
    expect(next.clientSecret).not.toBe(first.clientSecret)
    const created = deps.stripe.of('create')[0]
    expect(created.request.shipping_options).toHaveLength(1)
    expect(created.request).not.toHaveProperty('permissions')
    // the same order and checkout are named, and the row holds the new session and a new four hours
    expect(created.request.metadata).toMatchObject({ order_id: deps.minted[0].orderId, checkout_id: id })
    expect(row()).toMatchObject({ sessionId: created.id, delivery: 'pickup', shipTo: null, offers: null, status: 'open' })
    expect(next.expiresAt).toBe(new Date(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000).toISOString())
    expect(deps.stripe.open()).toEqual([created.id])
    // and back: a pickup-shaped session cannot become a delivery either
    deps.stripe.calls.length = 0
    const back = body(await ask(deps, cart(ONE, { checkoutId: id })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(back).toMatchObject({ checkoutId: id, delivery: 'ship', shipping: { mode: 'calculated' } })
    expect(deps.stripe.open()).toHaveLength(1)
  })

  test('the tax switch changed since the session was made: it cannot be updated in place, so it is replaced', async () => {
    const { ask, deps, first, id } = await begun()
    deps.tax.tax = false
    const next = body(await ask(deps, cart(ONE, { checkoutId: id })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(next.checkoutId).toBe(id)
    expect(next.clientSecret).not.toBe(first.clientSecret)
    expect(deps.stripe.of('create')[0].request).not.toHaveProperty('automatic_tax')
  })

  test('two calls at once for one checkout take turns: both are answered, one update is made', async () => {
    const { ask, deps, id } = await begun()
    const changed = cart([{ variantId: 'v-oak', quantity: 4 }], { checkoutId: id })
    const [a, b] = await Promise.all([ask(deps, changed), ask(deps, changed)])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body).toEqual(b.body)
    expect(deps.stripe.of('update')).toHaveLength(1)
  })
})

// The row is the truth: Stripe can apply a change whose answer never arrives, and then the session holds what the
// row does not know. Every reuse reads the session and compares it with the row.
describe('the session is checked against its row on every reuse', () => {
  test('an applied line update whose answer was lost, then a call with the OLD cart: the session is written back to the row\'s lines', async () => {
    const { ask, deps, id, row } = await begun()
    const session = deps.stripe.sessions.get(row().sessionId!)!
    deps.stripe.failNext = 'update-after'
    expect(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    // Stripe holds the NEW lines, the row (put back) the old
    expect(session.lines).toEqual([{ amount: 20_000, quantity: 2 }])
    expect(row().subtotalCents).toBe(20_000)
    deps.stripe.calls.length = 0
    const again = await ask(deps, cart(ONE, { checkoutId: id }))
    expect(again.status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    expect(session.lines).toEqual([{ amount: 20_000, quantity: 1 }])
    // and now it is quiet: the same call asks Stripe nothing but a read
    deps.stripe.calls.length = 0
    await ask(deps, cart(ONE, { checkoutId: id }))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expectCleanLogs(deps)
  })

  // Two carts of one price: 9 in oak at $200 and 10 in birch at $180 are both $1,800. The subtotal cannot tell them apart
  const NINE_OAK = [{ variantId: 'v-oak', quantity: 9 }]
  const TEN_BIRCH = [{ variantId: 'v-birch', quantity: 10 }]

  test('a new session carries the hash of its lines in its metadata, beside the order and the checkout, never in the payment\'s', async () => {
    const { deps, row } = await begun(NINE_OAK)
    // begun() clears the calls: the session itself is read
    const session = deps.stripe.sessions.get(row().sessionId!)!
    expect(session.request.metadata.lines_hash).toBe(linesHash(row().lines))
    expect(session.request.payment_intent_data.metadata).toEqual({ order_id: row().orderId, checkout_id: row().id })
  })

  test('the row holds another cart of the SAME price than its session (Stripe did not take the change, and the put-back failed): the next call writes the row\'s lines to the session, never hands it back as it is', async () => {
    const { ask, deps, first, id, row } = await begun(NINE_OAK)
    const session = deps.stripe.sessions.get(row().sessionId!)!
    const other = cart(TEN_BIRCH, { checkoutId: id })
    // The claim takes (the row holds the birch), Stripe refuses the update, and the put-back is lost
    deps.stripe.failNext = 'update'
    deps.db.loseChange = deps.db.changes + 2
    expect(await ask(deps, other)).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().lines.map((line) => [line.variantId, line.quantity])).toEqual([['v-birch', 10]])
    expect(session.lines).toEqual([{ amount: 20_000, quantity: 9 }])
    // ... and their subtotals are one: only the hash differs
    expect(row().subtotalCents).toBe(180_000)
    expect(session.linesHash).not.toBe(linesHash(row().lines))

    deps.stripe.calls.length = 0
    const again = await ask(deps, other)
    expect(again.status).toBe(200)
    expect(body(again).clientSecret).toBe(first.clientSecret)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    expect(session.lines).toEqual([{ amount: 18_000, quantity: 10 }])
    expect(session.linesHash).toBe(linesHash(row().lines))
    // and now it is quiet
    deps.stripe.calls.length = 0
    expect((await ask(deps, other)).status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expectCleanLogs(deps)
  })

  test('Stripe takes a line update and answers without the hash sent: the session is never kept or handed back, it is replaced by a new one that holds the lines and their hash', async () => {
    const { ask, deps, first, id, row } = await begun(NINE_OAK)
    const old = row().sessionId!
    deps.stripe.dropHash = true
    const answer = await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))
    expect(answer.status).toBe(200)
    // A new session, never the one whose lines and hash may disagree
    expect(body(answer).clientSecret).not.toBe(first.clientSecret)
    expect(deps.stripe.sessions.get(old)!.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([row().sessionId])
    expect(row().sessionId).not.toBe(old)
    const made = deps.stripe.sessions.get(row().sessionId!)!
    expect(row().lines.map((line) => [line.variantId, line.quantity])).toEqual([['v-birch', 10]])
    expect(made.lines).toEqual([{ amount: 18_000, quantity: 10 }])
    expect(made.linesHash).toBe(linesHash(row().lines))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update', 'expire', 'create'])
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: Stripe updated session …${old.slice(-6)} without the lines' hash. The session is replaced.`])
    // and the same call again is steady: the new session holds what the row holds
    deps.stripe.calls.length = 0
    expect((await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))).status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
  })

  test('the hash not kept and the old session cannot be closed: retry, and the row keeps the NEW lines, so it never agrees with a session that may hold them under the old hash', async () => {
    const { ask, deps, first, id, row } = await begun(NINE_OAK)
    const old = row().sessionId!
    const session = deps.stripe.sessions.get(old)!
    deps.stripe.dropHash = true
    deps.stripe.failNext = 'expire'
    expect(await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().sessionId).toBe(old)
    expect(row().lines.map((line) => [line.variantId, line.quantity])).toEqual([['v-birch', 10]])
    // The fake applied the lines and not the hash: one subtotal, two hashes
    expect(session.lines).toEqual([{ amount: 18_000, quantity: 10 }])
    expect(session.linesHash).not.toBe(linesHash(row().lines))
    // The next call does not hand it back: it writes again, and with Stripe keeping the hash this time the same session stands
    deps.stripe.dropHash = false
    const again = await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))
    expect(again.status).toBe(200)
    expect(body(again).clientSecret).toBe(first.clientSecret)
    expect(session.linesHash).toBe(linesHash(row().lines))
  })

  test('a line update of the same price Stripe applied and never answered (the row put back): the next call with the OLD cart writes it back', async () => {
    const { ask, deps, id, row } = await begun(NINE_OAK)
    const session = deps.stripe.sessions.get(row().sessionId!)!
    deps.stripe.failNext = 'update-after'
    expect(await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    // Stripe holds the birch, the row (put back) the oak: one subtotal
    expect(session.lines).toEqual([{ amount: 18_000, quantity: 10 }])
    expect(row().lines.map((line) => line.variantId)).toEqual(['v-oak'])
    deps.stripe.calls.length = 0
    expect((await ask(deps, cart(NINE_OAK, { checkoutId: id }))).status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    expect(session.lines).toEqual([{ amount: 20_000, quantity: 9 }])
    expect(session.linesHash).toBe(linesHash(row().lines))
  })

  test('a session made before the hash was written has none: it is reused by its subtotal as before, and its next line update writes one', async () => {
    const { ask, deps, first, id, row } = await begun(NINE_OAK)
    const session = deps.stripe.sessions.get(row().sessionId!)!
    session.linesHash = null
    const same = await ask(deps, cart(NINE_OAK, { checkoutId: id }))
    expect(body(same).clientSecret).toBe(first.clientSecret)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(session.linesHash).toBeNull()
    expect((await ask(deps, cart(TEN_BIRCH, { checkoutId: id }))).status).toBe(200)
    expect(session.linesHash).toBe(linesHash(row().lines))
  })

  test('the verdict: the lines agree only when the subtotal and the hash both do; no hash is judged by the subtotal alone', async () => {
    const { deps, row } = await begun(NINE_OAK)
    const held = row()
    const session = { status: 'open' as const, clientSecret: 'x', fingerprint: 'f', linesHash: linesHash(held.lines), selectedRateId: null, subtotalCents: held.subtotalCents, hasShipTo: false, rateIds: [] }
    expect(sessionVerdict(held, session)).toBe('same')
    expect(sessionVerdict(held, { ...session, linesHash: null })).toBe('same')
    expect(sessionVerdict(held, { ...session, linesHash: 'a'.repeat(64) })).toBe('resend')
    expect(sessionVerdict(held, { ...session, subtotalCents: held.subtotalCents + 1 })).toBe('resend')
    expect(sessionVerdict(held, { ...session, subtotalCents: held.subtotalCents + 1, linesHash: null })).toBe('resend')
    // With an address on both: the hash is still asked
    const offers = { options: [{ id: 'shr_1', kind: 'carrier' as const, label: 'Ground', amountCents: 6_200 }], selectedId: 'shr_1', totals: { subtotalCents: held.subtotalCents, shippingCents: 6_200, taxCents: 0, totalCents: held.subtotalCents + 6_200 } }
    const addressed = { ...held, shipTo: { name: CUSTOMER.name, phone: CUSTOMER.phone, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' as const } }, offers }
    expect(sessionVerdict(addressed, { ...session, hasShipTo: true, rateIds: ['shr_1'] })).toBe('same')
    expect(sessionVerdict(addressed, { ...session, hasShipTo: true, rateIds: ['shr_1'], linesHash: 'a'.repeat(64) })).toBe('resend')
    // An address the row does not have is replaced, whatever the hash
    expect(sessionVerdict(held, { ...session, hasShipTo: true, linesHash: 'a'.repeat(64) })).toBe('replace')
    expect(deps.logs).toEqual([])
  })

  test('new rate ids at Stripe whose offers were never stored: the next call, with the same cart, sends lines, address and offers again', async () => {
    const { ask, address, deps, id, row } = await begun()
    await address(deps, id)
    const old = row().offers!.options.map((offer) => offer.id)
    const changed = cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })
    // the claim takes, Stripe applies (new lines, new rate ids), the offers write is lost
    deps.db.loseChange = deps.db.changes + 2
    expect(await ask(deps, changed)).toEqual({ status: 503, body: { problem: 'retry' } })
    const session = deps.stripe.sessions.get(row().sessionId!)!
    expect(session.rates.map((rate) => rate.id)).not.toEqual(old)
    expect(row().offers!.options.map((offer) => offer.id)).toEqual(old)

    deps.stripe.calls.length = 0
    const repaired = body(await ask(deps, changed))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    expect(Object.keys(deps.stripe.of('update')[0].update).sort()).toEqual(['collected_information', 'line_items', 'metadata', 'shipping_options'])
    // the ids answered, stored and held by Stripe are one and the same
    expect(repaired.options.map((offer) => offer.id)).toEqual(session.rates.map((rate) => rate.id))
    expect(row().offers!.options.map((offer) => offer.id)).toEqual(session.rates.map((rate) => rate.id))
    expect(repaired.selectedId).toBe(session.rates[0].id)
  })

  test('a session holding an address the row does not have: it cannot be put back, so it is expired and a new one is made (a new client secret, no address)', async () => {
    const { ask, deps, first, id, row } = await begun()
    const old = row().sessionId!
    const held = deps.stripe.sessions.get(old)!
    held.hasAddress = true
    held.rates = [{ id: 'shr_stray', amountCents: 6_200 }]
    const answer = body(await ask(deps, cart(ONE, { checkoutId: id })))
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
    expect(held.status).toBe('expired')
    expect(answer.clientSecret).not.toBe(first.clientSecret)
    expect(answer).toMatchObject({ shipTo: null, options: [], selectedId: null })
    expect(row().sessionId).not.toBe(old)
    expect(deps.stripe.open()).toEqual([row().sessionId])
    expect(deps.stripe.sessions.get(row().sessionId!)!.hasAddress).toBe(false)
  })

  test('the same, with an address but no rate ids (no options): replaced too', async () => {
    const { ask, deps, id, row } = await begun()
    const old = row().sessionId!
    deps.stripe.sessions.get(old)!.hasAddress = true
    await ask(deps, cart(ONE, { checkoutId: id }))
    expect(row().sessionId).not.toBe(old)
  })

  test('an address on the row and none on the session: the address and offers are written (one update with the lines)', async () => {
    const { ask, deps, id, row } = await begun()
    deps.db.touch(id, { shipTo: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } } })
    const answer = body(await ask(deps, cart(ONE, { checkoutId: id })))
    expect(Object.keys(deps.stripe.of('update')[0].update).sort()).toEqual(['collected_information', 'line_items', 'metadata', 'shipping_options'])
    expect(answer.options).toHaveLength(2)
    expect(row().offers).not.toBeNull()
  })

  test('an address in flight (offers null) on the row: the start call shows the address with no options, then writes both', async () => {
    const { ask, address, deps, id, row } = await begun()
    deps.stripe.failNext = 'update-after'
    await address(deps, id)
    expect(row()).toMatchObject({ offers: null })
    expect(row().shipTo).not.toBeNull()
    const answer = body(await ask(deps, cart(ONE, { checkoutId: id })))
    expect(answer.shipTo).not.toBeNull()
    expect(answer.options).toHaveLength(2)
    expect(row().offers!.options.map((offer) => offer.id)).toEqual(deps.stripe.sessions.get(row().sessionId!)!.rates.map((rate) => rate.id))
  })

  test('a pickup\'s one $0 option is not an address: an unchanged pickup is reused with a read and nothing else', async () => {
    const { ask, deps, id } = await begun(ONE, { delivery: 'pickup' })
    const answer = await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' }))
    expect(answer.status).toBe(200)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
  })
})

describe('an emptied cart', () => {
  test('on a known open checkout: its session is expired, the row is ended, and the answer is 422 empty', async () => {
    const { ask, deps, id, row } = await begun()
    const session = row().sessionId!
    expect(await ask(deps, cart([], { checkoutId: id }))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire'])
    expect(deps.stripe.sessions.get(session)!.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([])
    expect(row().status).toBe('expired')
    // every line gone from the catalog is the same
    const other = await begun()
    expect(await other.ask(other.deps, cart([{ variantId: 'v-walnut', quantity: 1 }], { checkoutId: other.id }))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(other.deps.stripe.open()).toEqual([])
    // the next call for that id starts a new checkout
    const next = body(await other.ask(other.deps, cart(ONE, { checkoutId: other.id })))
    expect(next.checkoutId).not.toBe(other.id)
  })

  test('Stripe cannot expire it: 503 retry and the row stays open, so the next call tries again', async () => {
    const { ask, deps, id, row } = await begun()
    deps.stripe.failNext = 'expire'
    expect(await ask(deps, cart([], { checkoutId: id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().status).toBe('open')
    expect(deps.stripe.open()).toHaveLength(1)
    expectCleanLogs(deps)
    expect(await ask(deps, cart([], { checkoutId: id }))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(deps.stripe.open()).toEqual([])
    expect(row().status).toBe('expired')
  })

  test('paid meanwhile: closed, with the token, and the row is left as it was', async () => {
    const { ask, deps, first, id, row } = await begun()
    deps.stripe.sessions.get(row().sessionId!)!.status = 'complete'
    // read says complete first
    expect(await ask(deps, cart([], { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(row().status).toBe('open')
  })

  test('paid between the read and the expire: closed too, and the row is not ended', async () => {
    const { ask, deps, first, id, row } = await begun()
    const stripe = deps.payments!
    deps.payments = { ...stripe, expireSession: async () => 'complete' }
    expect(await ask(deps, cart([], { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(row().status).toBe('open')
  })

  test('an invalid cart on a known open checkout (under 50 cents) is the same: expired, ended, 422 invalid; a catalog that cannot be read is retry and changes nothing', async () => {
    const { ask, deps, id, row } = await begun()
    const session = row().sessionId!
    deps.catalog = async () => ({ collections: [], products: [{ id: 'p', title: 'Free', optionNames: [], collectionId: null }], variants: [{ id: 'v-free', productId: 'p', optionValues: [], priceCents: 10, forSale: true }], photos: [] })
    expect(await ask(deps, cart([{ variantId: 'v-free', quantity: 1 }], { checkoutId: id }))).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(deps.stripe.sessions.get(session)!.status).toBe('expired')
    expect(row().status).toBe('expired')

    const other = await begun()
    other.deps.catalog = async () => { throw new Error('down') }
    expect(await other.ask(other.deps, cart(ONE, { checkoutId: other.id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(other.deps.stripe.open()).toHaveLength(1)
    expect(other.row().status).toBe('open')
  })

  test('with no checkout named there is nothing to expire: 422 empty, and Stripe is not asked', async () => {
    const { ask, deps } = await begun()
    deps.stripe.calls.length = 0
    expect(await ask(deps, cart([]))).toEqual({ status: 422, body: { problem: 'empty' } })
    expect(deps.stripe.calls).toEqual([])
  })
})

describe('a compare-and-set loss', () => {
  test('changed lines: the row is lost before Stripe is asked, so nothing is updated', async () => {
    const { ask, deps, id, row } = await begun()
    deps.db.loseChange = deps.db.changes + 1
    expect(await ask(deps, cart([{ variantId: 'v-oak', quantity: 5 }], { checkoutId: id }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(row().lines[0].quantity).toBe(1)
    // the next try goes through
    expect((await ask(deps, cart([{ variantId: 'v-oak', quantity: 5 }], { checkoutId: id }))).status).toBe(200)
    expect(row().lines[0].quantity).toBe(5)
  })

  test('a changed delivery: lost before Stripe is asked, the old session stays and no second one is made', async () => {
    const { ask, deps, id, row } = await begun()
    const old = row().sessionId
    deps.db.loseChange = deps.db.changes + 1
    expect(await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(deps.stripe.open()).toEqual([old])
    expect(row()).toMatchObject({ sessionId: old, delivery: 'ship' })
  })

  test('a changed delivery whose new session cannot be kept: that session is expired, so the row never has two', async () => {
    const { ask, deps, id, row } = await begun()
    const old = row().sessionId
    // the claim takes; the keep is lost to another writer
    deps.db.loseChange = deps.db.changes + 2
    expect(await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create', 'expire'])
    expect(deps.stripe.open()).toEqual([])
    expect(row().sessionId).toBe(old)
    expectCleanLogs(deps)
  })
})

describe('closed', () => {
  test('the row completed: 409 with the status token, because the caller named that checkout; nothing is asked of Stripe', async () => {
    const { ask, deps, first, id } = await begun()
    deps.db.touch(id, { status: 'completed' })
    expect(await ask(deps, cart(ONE, { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(deps.stripe.calls).toEqual([])
    expect(deps.minted).toHaveLength(1)
  })

  test('Stripe says the session is complete while the row is still open: closed too, with the token, even past the row\'s four hours', async () => {
    const { ask, deps, first, id, row } = await begun()
    deps.stripe.sessions.get(row().sessionId!)!.status = 'complete'
    expect(await ask(deps, cart(ONE, { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    deps.at.now = new Date(deps.at.now.getTime() + 2 * CHECKOUT_SECONDS * 1000)
    expect(await ask(deps, cart(ONE, { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'read'])
    expect(row().status).toBe('open')
  })

  test('a completed row that holds no token: closed without one', async () => {
    const { ask, deps, id } = await begun()
    deps.db.touch(id, { status: 'completed', statusToken: null })
    expect(await ask(deps, cart(ONE, { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed' } })
  })

  test('paid between the read and the update: closed, and the row is put back to the lines that were paid for', async () => {
    const { ask, deps, first, id, row } = await begun()
    const session = deps.stripe.sessions.get(row().sessionId!)!
    const read = deps.stripe.payments.readSession
    deps.stripe.payments.readSession = async (sessionId) => {
      const answer = await read(sessionId)
      session.status = 'complete'
      return answer
    }
    expect(await ask(deps, cart([{ variantId: 'v-oak', quantity: 9 }], { checkoutId: id }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(row().lines[0].quantity).toBe(1)
    expect(row().subtotalCents).toBe(20_000)
  })

  test('paid while its delivery was being changed: closed, the row put back whole, and no new session', async () => {
    const { ask, address, deps, first, id, row } = await begun()
    await address(deps, id)
    const before = structuredClone(row())
    const session = deps.stripe.sessions.get(row().sessionId!)!
    const read = deps.stripe.payments.readSession
    deps.stripe.payments.readSession = async (sessionId) => {
      const answer = await read(sessionId)
      session.status = 'complete'
      return answer
    }
    expect(await ask(deps, cart(ONE, { checkoutId: id, delivery: 'pickup' }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(deps.stripe.of('create')).toEqual([])
    expect(deps.stripe.open()).toEqual([])
    expect({ ...row(), marker: '' }).toEqual({ ...before, marker: '' })
  })
})

// A replacement is three steps (the row claimed, the old session expired, the new one made and stored), with a call to
// Stripe between the first two. A payment on the OLD session can land in that window, and its order is made from
// what the row holds at that moment: so until the new session is stored, the row holds what the old session was for
describe('the window while a session is being replaced', () => {
  /** A checkout with an address and offers, and a spy on the row as it is when Stripe is asked to expire the old session. */
  async function replacing() {
    const tools = await begun()
    await tools.address(tools.deps, tools.id)
    const before = structuredClone(tools.row())
    tools.deps.db.calls.length = 0
    const seen: { row: ReturnType<typeof tools.row> | null } = { row: null }
    const expire = tools.deps.stripe.payments.expireSession
    return { ...tools, before, seen, expire }
  }
  const held = (row: { lines: unknown; subtotalCents: number; delivery: string; shipTo: unknown; offers: unknown; sessionId: string | null; status: string }) =>
    ({ lines: row.lines, subtotalCents: row.subtotalCents, delivery: row.delivery, shipTo: row.shipTo, offers: row.offers, sessionId: row.sessionId, status: row.status })

  test('when the old session is expired the row still holds the old lines, delivery, address, offers and session: only its marker and its four hours have moved; the new ones are written with the new session', async () => {
    const { ask, deps, id, row, before, seen, expire } = await replacing()
    deps.stripe.payments.expireSession = async (sessionId) => {
      seen.row = structuredClone(row())
      return expire(sessionId)
    }
    const answer = await ask(deps, cart([{ variantId: 'v-oak', quantity: 9 }], { checkoutId: id, delivery: 'pickup' }))
    expect(answer.status).toBe(200)
    expect(held(seen.row!)).toEqual(held(before))
    expect(seen.row!.marker).not.toBe(before.marker)
    expect(seen.row!.expiresAt.getTime()).toBeGreaterThanOrEqual(before.expiresAt.getTime())
    // and at the end the row is what it always was after a replacement: the new cart, no address, no offers, the new session
    const created = deps.stripe.of('create')[0]
    expect(row()).toMatchObject({ delivery: 'pickup', subtotalCents: 180_000, shipTo: null, offers: null, sessionId: created.id, status: 'open' })
    expect(row().lines[0].quantity).toBe(9)
    // one write claims, one stores: the new lines travel with the new session id, in ONE write
    const changes = deps.db.calls.filter((call) => call.op === 'change').map((call) => Object.entries(call.change!).filter(([, value]) => value !== undefined).map(([key]) => key).sort())
    expect(changes).toEqual([['expiresAt'], ['delivery', 'lines', 'offers', 'sessionId', 'shipTo', 'subtotalCents'].sort()])
  })

  test('a payment that lands in the window (the webhook completes the row before Stripe answers the expire): the row it reads holds the lines it paid for, the answer is closed, and nothing of the new cart is ever on the row', async () => {
    const { ask, deps, first, id, row, before, seen } = await replacing()
    const session = deps.stripe.sessions.get(before.sessionId!)!
    deps.stripe.payments.expireSession = async () => {
      // The webhook's batch: it reads the row as it is NOW, makes the order from it and completes it
      seen.row = structuredClone(row())
      session.status = 'complete'
      deps.db.touch(id, { status: 'completed' })
      return 'complete'
    }
    expect(await ask(deps, cart([{ variantId: 'v-oak', quantity: 9 }], { checkoutId: id, delivery: 'pickup' }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(held(seen.row!)).toEqual(held(before))
    expect(held(row())).toEqual({ ...held(before), status: 'completed' })
    expect(deps.stripe.of('create')).toEqual([])
  })

  test('the shipping call\'s replacement (no rates for a new address) keeps the same rule: the row holds the address that can be paid to until the new session is stored', async () => {
    const { deps, id, row, before, seen, expire, address } = await replacing()
    deps.stripe.payments.expireSession = async (sessionId) => {
      seen.row = structuredClone(row())
      return expire(sessionId)
    }
    deps.quote.rates = { quote: async () => 'no_rates' }
    await address(deps, id)
    expect(held(seen.row!)).toEqual(held(before))
    expect(row()).toMatchObject({ shipTo: null, offers: null, status: 'open' })
    expect(row().sessionId).not.toBe(before.sessionId)
  })
})

describe('Stripe failing', () => {
  test('the read fails: 503, nothing changes', async () => {
    const { ask, deps, id, row } = await begun()
    const before = structuredClone(row())
    deps.stripe.failNext = 'read'
    expect(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id, contact: CUSTOMER }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row()).toEqual(before)
    expect(deps.logs).toHaveLength(1)
    expectCleanLogs(deps)
  })

  test('the update fails: 503, and the row is put back to the lines the session holds, so the next try sends the change again', async () => {
    const { ask, deps, id, row } = await begun()
    deps.stripe.failNext = 'update'
    const changed = cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id, contact: CUSTOMER })
    expect(await ask(deps, changed)).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().lines[0].quantity).toBe(1)
    expect(row().status).toBe('open')
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: Stripe did not update session …${row().sessionId!.slice(-6)}: StripeAPIError (type api_error, code fake_code)`])
    expectCleanLogs(deps)
    expect((await ask(deps, changed)).status).toBe(200)
    expect(deps.stripe.of('update')).toHaveLength(2)
    expect(row().lines[0].quantity).toBe(2)
  })

  test('the expire or the create of a replacement fails: 503; after a failed create the next call starts anew', async () => {
    const first = await begun()
    first.deps.stripe.failNext = 'expire'
    expect(await first.ask(first.deps, cart(ONE, { checkoutId: first.id, delivery: 'pickup', contact: CUSTOMER }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(first.row()).toMatchObject({ delivery: 'ship', status: 'open' })
    expect(first.deps.stripe.open()).toHaveLength(1)
    expectCleanLogs(first.deps)

    const second = await begun()
    second.deps.stripe.failNext = 'create'
    expect(await second.ask(second.deps, cart(ONE, { checkoutId: second.id, delivery: 'pickup', contact: CUSTOMER }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(second.row().status).toBe('expired')
    expect(second.deps.stripe.open()).toEqual([])
    expectCleanLogs(second.deps)
    const next = body(await second.ask(second.deps, cart(ONE, { checkoutId: second.id, delivery: 'pickup' })))
    expect(next.checkoutId).not.toBe(second.id)
  })

  test('no error answer ever carries a client secret, a token (but closed\'s), or a line of the cart', async () => {
    const { ask, deps, id } = await begun()
    const failures = []
    deps.stripe.failNext = 'read'
    failures.push(await ask(deps, cart(ONE, { checkoutId: id })))
    deps.stripe.failNext = 'update'
    failures.push(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
    failures.push(await ask(deps, cart([]), {}))
    failures.push(await ask(deps, { bad: true }))
    for (const failure of failures) {
      expect(failure.status).toBeGreaterThanOrEqual(400)
      expect(Object.keys(failure.body as object)).toEqual(['problem'])
    }
  })
})

test('the real test flat rate behind the start call: off, a stored address cannot be priced again, so the session is replaced', async () => {
  const { ask, address, deps, id, row } = await begun()
  await address(deps, id)
  deps.quote.rates = testFlatRateSource({ STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'production' })
  deps.stripe.calls.length = 0
  const next = body(await ask(deps, cart([{ variantId: 'v-oak', quantity: 2 }], { checkoutId: id })))
  expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'expire', 'create'])
  expect(next.shipTo).toBeNull()
  expect(row().shipTo).toBeNull()
})
