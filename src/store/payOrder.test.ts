// @vitest-environment node
import type { TaxSettings } from '@/payments/elementsSession'
import { fingerprinted } from '@/payments/fingerprint'
import { orderSessionRequest } from '@/payments/orderSession'
import { TAXED_DELIVERY_TAX_CODE } from '@/payments/session'
import type { UpdatedSession } from '@/payments/stripe'
import { createTurns, storeLimits } from './checkoutCore'
import { CUSTOMER, SECRET, fakeDeps, type FakeDeps } from './checkoutFakes'
import { createOrderShippingHandler } from './payOrder'
import { ORDER_ID, PAY, STATUS, TYPED_EMAIL, fakeOrderStripe, fakeOrders, payOrder } from './payOrderFakes'
import { createStartHandler } from './start'

// An office order paid on the website's page: the start call with `source: { kind: 'order', token }` and the
// shipping call keyed by the same token. The order, its statements' rules and Stripe are stand-ins (payOrderFakes.ts).

const BEARER = `Bearer ${SECRET}`
const SITE = 'https://www.site.test'
const OFF: TaxSettings = { tax: false, pickupLocation: null }
const ON: TaxSettings = { tax: true, pickupLocation: 'taxloc_unit' }
const ADDRESS = { line1: CUSTOMER.line1, city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' }

type Seed = NonNullable<Parameters<typeof fakeOrders>[1]>

function setup(seed: Seed = {}, settings = OFF, over: Parameters<typeof fakeDeps>[0] = {}) {
  const stripe = fakeOrderStripe()
  const orders = fakeOrders(stripe, seed)
  const deps = fakeDeps({ orders: orders.store, siteUrl: SITE, settings: async () => ({ ...settings }), ...over })
  const limits = storeLimits()
  const turns = createTurns()
  const start = createStartHandler(limits, turns)
  const shipping = createOrderShippingHandler(limits, turns)
  const ask = (token: unknown = PAY, more: Record<string, unknown> = {}, input: { authorization?: string | null; clientIp?: string } = {}) =>
    start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'order', token }, ...more }, ...input }, deps)
  const ship = (body: unknown = { token: PAY, name: CUSTOMER.name, phone: CUSTOMER.phone, address: ADDRESS }, input: { authorization?: string | null; clientIp?: string } = {}) =>
    shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body, ...input }, deps)
  return { stripe, orders, deps, ask, ship }
}

type Started = {
  statusToken: string; clientSecret: string; publishableKey: string; expiresAt: string; number: number; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; taxCents: number | null
  shipping: Record<string, unknown>; changes: unknown[]; shipTo: unknown; contact: unknown; options: unknown[]; selectedId: unknown
}
const body = (answer: { body: unknown }) => answer.body as Started

/** Nothing a log line may hold: the secret, either token, a client secret, a whole session id, the typed email, a customer's field. */
function expectClean(deps: FakeDeps, stripe: ReturnType<typeof fakeOrderStripe>, spied: string[] = []) {
  const never = [SECRET, 'Bearer', PAY, STATUS, '_secret_', TYPED_EMAIL, CUSTOMER.name, CUSTOMER.line1, 'pay_token =', ...[...stripe.sessions.keys()]]
  for (const line of [...deps.logs, ...spied]) for (const word of never) expect(line, `a log line holds what it must not: ${word.slice(0, 4)}…`).not.toContain(word)
}

let spied: string[]
beforeEach(() => {
  spied = []
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    spied.push(parts.map(String).join(' '))
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('the start call for an office order', () => {
  test("200: the order's own lines, delivery amount and status token, with the session's client secret; nothing of the customer's", async () => {
    const { ask, deps, stripe, orders } = setup()
    const answer = await ask()
    expect(answer.status).toBe(200)
    const sessionId = stripe.of('create')[0].id
    expect(answer.body).toEqual({
      statusToken: STATUS,
      clientSecret: `${sessionId}_secret_order1`,
      publishableKey: 'pk_test_unitPublishable',
      expiresAt: new Date(deps.at.now.getTime() + 23 * 3600 * 1000).toISOString(),
      number: 102,
      delivery: 'ship',
      lines: [
        { variantId: null, title: 'Tiled side table', variantTitle: '', quantity: 2, unitCents: 45_000, lineCents: 90_000, imageSrc: null },
        { variantId: null, title: 'Custom shelf', variantTitle: '', quantity: 1, unitCents: 120_000, lineCents: 120_000, imageSrc: null },
      ],
      subtotalCents: 210_000,
      taxCents: 4_180,
      shipping: { mode: 'fixed', amountCents: 12_500, label: 'Shipping' },
      changes: [],
      shipTo: null,
      contact: { name: null, phone: null },
      options: [],
      selectedId: null,
    })
    expect(JSON.stringify(answer.body)).not.toContain(TYPED_EMAIL)
    expect(JSON.stringify(answer.body)).not.toContain(PAY)
    // The session is the order's one session, kept on the order: no checkout row, no minted ids, no second order
    expect(orders.held.sessionId).toBe(sessionId)
    expect(deps.db.calls).toEqual([])
    expect(deps.minted).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('the session sent is the order builder\'s, fingerprinted, returning to the site and never to this server', async () => {
    const { ask, deps, stripe } = setup()
    await ask()
    const [{ request }] = stripe.of('create')
    expect(request).toEqual(fingerprinted(orderSessionRequest(payOrder, OFF, { siteUrl: SITE, statusToken: STATUS, now: deps.at.now }), deps.apiVersion))
    expect(request.return_url).toBe(`${SITE}/checkout/done?t=${STATUS}&kind=order`)
    expect(request.metadata.order_id).toBe(ORDER_ID)
    expect(JSON.stringify(request)).not.toContain('checkout_id')
    expect(JSON.stringify(request)).not.toContain(TYPED_EMAIL)
  })

  test('the amount is the order\'s: a body that names lines, prices, a delivery or a checkout changes nothing', async () => {
    const { ask, stripe } = setup()
    const answer = await ask(PAY, { checkoutId: '00000000-0000-4000-8000-000000000001', delivery: 'pickup', lines: [{ variantId: 'v-oak', quantity: 1, unitCents: 1 }], subtotalCents: 1, shippingCents: 0, taxCents: 0, contact: { name: 'Someone', email: 'x@example.test' } })
    expect(answer.status).toBe(200)
    expect(body(answer).subtotalCents).toBe(210_000)
    expect(body(answer).delivery).toBe('ship')
    const { line_items: lines } = stripe.of('create')[0].request
    expect(lines.map((line) => [line.price_data.unit_amount, line.quantity])).toEqual([[45_000, 2], [120_000, 1], [4_180, 1]])
  })

  test('the tax switch: off, the typed tax is a number and a line of the session; on, null, and Stripe works it out', async () => {
    const off = setup()
    expect(body(await off.ask()).taxCents).toBe(4_180)
    expect(off.stripe.of('create')[0].request.line_items).toHaveLength(3)
    const none = setup({ order: { taxCents: 0 } })
    expect(body(await none.ask()).taxCents).toBe(0)
    const on = setup({}, ON)
    expect(body(await on.ask()).taxCents).toBeNull()
    expect(on.stripe.of('create')[0].request.line_items).toHaveLength(2)
    expect(on.stripe.of('create')[0].request.automatic_tax).toEqual({ enabled: true })
  })

  test('a local delivery says so; a pickup has no address step and carries its own amount', async () => {
    const local = setup({ order: { delivery: 'local_delivery', shippingCents: 2_000 } })
    const first = body(await local.ask())
    expect(first.delivery).toBe('ship')
    expect(first.shipping).toEqual({ mode: 'fixed', amountCents: 2_000, label: 'Local delivery' })
    const pickup = setup({ order: { delivery: 'pickup', shippingCents: 0 } }, ON)
    const second = body(await pickup.ask())
    expect(second.delivery).toBe('pickup')
    expect(second.shipping).toEqual({ mode: 'pickup', amountCents: 0 })
    expect(pickup.stripe.of('create')[0].request.shipping_options).toHaveLength(1)
    expect(pickup.stripe.of('create')[0].request.shipping_address_collection).toBeUndefined()
  })

  // The money review's M1. A delivery's amounts are proved after the shipping call's update. A pickup has no such
  // call: its one option goes in when the session is made, so what Stripe made is read then, before anyone holds it
  describe("a pickup's session is proved when it is made", () => {
    const TYPED = { delivery: 'pickup' as const, shippingCents: 2_500 }

    test('a typed amount Stripe charges: 200, and the session is kept', async () => {
      const { ask, stripe, orders } = setup({ order: TYPED })
      const answer = await ask()
      expect(answer.status).toBe(200)
      expect(body(answer).shipping).toEqual({ mode: 'pickup', amountCents: 2_500 })
      expect(stripe.of('create')[0].request.shipping_options![0].shipping_rate_data.fixed_amount.amount).toBe(2_500)
      expect(orders.held.sessionId).toBe(stripe.of('create')[0].id)
      // And the usual pickup at no charge, with the tax switch on (Stripe's tax is on top, and is Stripe's)
      for (const settings of [OFF, ON]) {
        const free = setup({ order: { delivery: 'pickup', shippingCents: 0 } }, settings)
        expect((await free.ask()).status).toBe(200)
        const paid = setup({ order: TYPED }, settings)
        expect((await paid.ask()).status).toBe(200)
      }
    })

    test.each(['unselected', 'amount', 'subtotal', 'discount', 'total', 'none'] as const)(
      "a session that does not charge the order's amounts (%s): 503 retry, no client secret, the session closed and never kept",
      async (wrong) => {
        const { ask, stripe, orders, deps } = setup({ order: TYPED })
        stripe.madeWrong = wrong
        const answer = await ask()
        expect(answer).toEqual({ status: 503, body: { problem: 'retry' } })
        expect(JSON.stringify(answer)).not.toContain('_secret_')
        const [{ id }] = stripe.of('create')
        expect(stripe.of('expire').map((call) => call.id)).toEqual([id])
        expect(stripe.open()).toEqual([])
        expect(orders.held.sessionId).toBeNull()
        expect(orders.statements).toEqual([])
        expect(spied.some((line) => /order #102/.test(line) && /not the order's amounts/.test(line))).toBe(true)
        expectClean(deps, stripe, spied)
      },
    )

    // With the tax switch on a pickup's typed amount is a LINE of the session, at the studio's tax location: as an
    // option Stripe taxed it by the card's billing ZIP (the sandbox proof, 2026-12-22). The answer says so (`asLine`),
    // because Stripe's subtotal then holds the amount and its shipping is nothing
    test("with the tax switch on the typed amount is a line taxed at the studio, there is no option, and the answer says the amount is a line", async () => {
      const { ask, stripe, orders } = setup({ order: TYPED }, ON)
      const answer = await ask()
      expect(answer.status).toBe(200)
      const [{ id, request }] = stripe.of('create')
      expect(request.shipping_options).toBeUndefined()
      expect(request.line_items).toHaveLength(3)
      expect(request.line_items[2].price_data).toMatchObject({ unit_amount: 2_500, product_data: { name: 'Pickup', tax_details: { tax_code: 'txcd_92010000', performance_location: ON.pickupLocation } } })
      expect(orders.held.sessionId).toBe(id)
      // What the page is told is the order's own: the lines as the subtotal, the amount as the pickup's charge
      expect(body(answer).subtotalCents).toBe(2 * 45_000 + 120_000)
      expect(body(answer).shipping).toEqual({ mode: 'pickup', amountCents: 2_500, asLine: true })
      // Everywhere else the key is not sent: the amount is the session's option, or there is none
      for (const [order, settings] of [[TYPED, OFF], [{ delivery: 'pickup' as const, shippingCents: 0 }, ON], [{ delivery: 'pickup' as const, shippingCents: 0 }, OFF]] as const) {
        expect(body(await setup({ order }, settings).ask()).shipping).toEqual({ mode: 'pickup', amountCents: order.shippingCents })
      }
      expect(body(await setup({ order: { delivery: 'local_delivery', shippingCents: 2_500 } }, ON).ask()).shipping).toEqual({ mode: 'fixed', amountCents: 2_500, label: 'Local delivery' })
    })

    test.each(['subtotal', 'discount', 'total', 'none'] as const)('with the tax switch on, a session that does not charge the lines and the amount (%s) is refused the same way', async (wrong) => {
      const { ask, stripe, orders } = setup({ order: TYPED }, ON)
      stripe.madeWrong = wrong
      expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(stripe.open()).toEqual([])
      expect(orders.held.sessionId).toBeNull()
    })

    test('with the tax switch on, a session that charges the amount as shipping as well, or without the amount among its lines, is refused', async () => {
      for (const change of [
        // The amount twice: a line and shipping
        (made: UpdatedSession): UpdatedSession => ({ ...made, shippingCents: 2_500, totalCents: made.totalCents + 2_500 }),
        // The old shape: the amount as shipping only, which Stripe taxes by the card's address
        (made: UpdatedSession): UpdatedSession => ({ ...made, subtotalCents: made.subtotalCents - 2_500, shippingCents: 2_500 }),
      ]) {
        const { ask, stripe, orders } = setup({ order: TYPED }, ON)
        stripe.payments.createSession = ((original) => async (request: Parameters<typeof original>[0]) => {
          const made = await original(request)
          return { ...made, amounts: made.amounts && change(made.amounts) }
        })(stripe.payments.createSession)
        expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
        expect(stripe.open()).toEqual([])
        expect(orders.held.sessionId).toBeNull()
      }
    })

    test('with the tax switch off Stripe may add no tax of its own: the typed tax is a line, and anything more is refused', async () => {
      const { ask, stripe } = setup({ order: TYPED })
      stripe.payments.createSession = ((original) => async (request: Parameters<typeof original>[0]) => {
        const made = await original(request)
        return { ...made, amounts: made.amounts && { ...made.amounts, taxCents: 300, totalCents: made.amounts.totalCents + 300 } }
      })(stripe.payments.createSession)
      expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(stripe.open()).toEqual([])
    })

    test("the next try makes a new session, and a right one is handed out; each try counts against the link's hourly limit", async () => {
      const { ask, stripe, orders } = setup({ order: TYPED })
      stripe.madeWrong = 'unselected'
      expect((await ask()).status).toBe(503)
      stripe.madeWrong = null
      const answer = await ask()
      expect(answer.status).toBe(200)
      expect(stripe.of('create')).toHaveLength(2)
      expect(orders.held.sessionId).toBe(stripe.of('create')[1].id)
      expect(stripe.open()).toEqual([stripe.of('create')[1].id])
    })

    test("a delivery's session is not judged when it is made (it has no option yet): its amounts are proved by the shipping call", async () => {
      const { ask, stripe } = setup()
      stripe.madeWrong = 'unselected'
      expect((await ask()).status).toBe(200)
      stripe.madeWrong = 'none'
      const other = setup({ order: { delivery: 'local_delivery', shippingCents: 2_000 } })
      other.stripe.madeWrong = 'none'
      expect((await other.ask()).status).toBe(200)
    })
  })

  test('a reload, and a second tab, get the same session: one is made, and nothing is written again', async () => {
    const { ask, stripe, orders } = setup()
    const first = body(await ask())
    const [second, third] = await Promise.all([ask(), ask()])
    expect(body(second).clientSecret).toBe(first.clientSecret)
    expect(body(third).clientSecret).toBe(first.clientSecret)
    expect(body(second).expiresAt).toBe(first.expiresAt)
    expect(stripe.of('create')).toHaveLength(1)
    expect(stripe.open()).toHaveLength(1)
    expect(orders.statements.filter((one) => one.kind === 'store')).toHaveLength(1)
  })

  test('two tabs at once on an order with no session yet: one session, both answered with it', async () => {
    const { ask, stripe } = setup()
    const [first, second] = await Promise.all([ask(), ask()])
    expect(first.status).toBe(200)
    expect(body(second).clientSecret).toBe(body(first).clientSecret)
    expect(stripe.of('create')).toHaveLength(1)
  })

  test('the office changed the order: the old session is closed and a new one made for the order as it is, never two open', async () => {
    const { ask, stripe, orders } = setup()
    const first = body(await ask())
    orders.change({ shippingCents: 20_000 })
    const second = body(await ask())
    expect(second.clientSecret).not.toBe(first.clientSecret)
    expect(second.shipping).toEqual({ mode: 'fixed', amountCents: 20_000, label: 'Shipping' })
    expect(stripe.open()).toEqual([orders.held.sessionId])
    expect(stripe.of('expire').map((call) => call.id)).toEqual([stripe.of('create')[0].id])
  })

  test("a session the pay page made (embedded) is never handed to this page: it is closed and replaced, so the order has one", async () => {
    const { ask, stripe, orders, deps } = setup({ sessionId: 'cs_test_embedded1' })
    // Even one made from this very request: this page could not mount an embedded session
    stripe.seedEmbedded('cs_test_embedded1', fingerprinted(orderSessionRequest(payOrder, OFF, { siteUrl: SITE, statusToken: STATUS, now: deps.at.now }), deps.apiVersion))
    const answer = body(await ask())
    expect(answer.clientSecret).toContain('cs_test_order1')
    expect(stripe.sessions.get('cs_test_embedded1')?.status).toBe('expired')
    expect(stripe.open()).toEqual(['cs_test_order1'])
    expect(orders.held.sessionId).toBe('cs_test_order1')
  })

  test('a session with under 30 minutes left is replaced', async () => {
    const { ask, stripe, deps } = setup()
    const first = body(await ask())
    deps.at.now = new Date(deps.at.now.getTime() + 22.75 * 3600 * 1000)
    const second = body(await ask())
    expect(second.clientSecret).not.toBe(first.clientSecret)
    expect(stripe.open()).toHaveLength(1)
  })

  test('404, one body, and nothing made: a token of the wrong shape (never looked up), an unknown one, a cancelled order, and an order no link can pay', async () => {
    const shape = setup()
    for (const token of ['', 'short', `${PAY}x`, '../../orders/aaaaaaaaaaa']) expect(await shape.ask(token)).toEqual({ status: 404, body: { problem: 'not_found' } })
    expect(shape.orders.reads).toBe(0)
    const unknown = setup()
    expect(await unknown.ask('unitInventedOtherToken')).toEqual({ status: 404, body: { problem: 'not_found' } })
    const refused: Seed['order'][] = [
      { cancelled: true },
      { cancelled: true, paidDay: '2026-12-20' },
      { items: [] },
      { items: [{ title: 'Sample', quantity: 1, unitCents: 10 }], shippingCents: 0, taxCents: 0 },
      { discountCents: 500 },
      { stripePaidCents: 5_000, refundedCents: 0 },
    ]
    for (const order of refused) {
      const one = setup({ order })
      expect(await one.ask(), JSON.stringify(order)).toEqual({ status: 404, body: { problem: 'not_found' } })
      expect(one.stripe.calls).toEqual([])
    }
  })

  test('409 closed with the status token for a paid order, refunded or not: the site sends the customer to the receipt', async () => {
    for (const order of [{ paidDay: '2026-12-20', paidVia: 'stripe' as const, stripePaidCents: 226_680 }, { paidDay: '2026-12-20', paidVia: 'cash' as const }, { paidDay: '2026-12-20', paidVia: 'stripe' as const, stripePaidCents: 226_680, refundedCents: 226_680 }]) {
      const { ask, stripe } = setup({ order })
      expect(await ask()).toEqual({ status: 409, body: { problem: 'closed', statusToken: STATUS } })
      expect(stripe.calls).toEqual([])
    }
  })

  test('409 confirming with the status token: a bank payment clearing, a session Stripe says is complete, and one that completed as it was being closed', async () => {
    const clearing = setup({ order: { paymentPendingAt: new Date('2026-12-20T10:00:00Z') } })
    expect(await clearing.ask()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
    expect(clearing.stripe.calls).toEqual([])

    const complete = setup()
    await complete.ask()
    complete.stripe.sessions.get('cs_test_order1')!.status = 'complete'
    expect(await complete.ask()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
    expect(complete.stripe.of('create')).toHaveLength(1)

    // Paid between the read of the session and its closing: the order changed, so the session is unfit, and closing it says it is complete
    const late = setup()
    await late.ask()
    late.orders.change({ shippingCents: 1 })
    const read = late.stripe.payments.readSession
    late.stripe.payments.readSession = async (id) => {
      const found = await read(id)
      late.stripe.sessions.get(id)!.status = 'complete'
      return found
    }
    expect(await late.ask()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
    expect(late.stripe.of('create')).toHaveLength(1)
  })

  test('422 invalid for a body that names an order with no token to read', async () => {
    const { ask, orders, deps } = setup()
    for (const token of [null, 12, { token: PAY }, ['x']]) expect(await ask(token)).toEqual({ status: 422, body: { problem: 'invalid' } })
    const start = createStartHandler(storeLimits(), createTurns())
    expect(await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'order' } } }, deps)).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(orders.reads).toBe(0)
  })

  test('401 without the secret, before anything is read', async () => {
    const { ask, orders } = setup()
    for (const authorization of [null, 'Bearer wrong']) expect(await ask(PAY, {}, { authorization })).toEqual({ status: 401, body: { problem: 'unauthorized' } })
    expect(orders.reads).toBe(0)
  })

  test('503 retry, with nothing left open: the site address unset, payments off, no publishable key, an order with no status token, a pickup with tax on and no tax location', async () => {
    const cases = [
      setup({}, OFF, { siteUrl: null }),
      setup({}, OFF, { publishableKey: null }),
      setup({ statusToken: null }),
      setup({ order: { delivery: 'pickup' } }, { tax: true, pickupLocation: null }),
    ]
    const off = setup()
    off.orders.store.payments = null
    for (const one of [...cases, off]) {
      expect(await one.ask()).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(one.stripe.open()).toEqual([])
      expect(one.orders.held.sessionId).toBeNull()
      expectClean(one.deps, one.stripe, spied)
    }
  })

  test('503 retry when the order cannot be read, Stripe does not answer, or the session cannot be made; the logs name no token', async () => {
    const noRead = setup()
    noRead.orders.failNext = 'read'
    expect(await noRead.ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    const noCreate = setup()
    noCreate.stripe.failNext = 'create'
    expect(await noCreate.ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(noCreate.orders.held.sessionId).toBeNull()
    const noStripeRead = setup()
    await noStripeRead.ask()
    noStripeRead.stripe.failNext = 'read'
    expect(await noStripeRead.ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    for (const one of [noRead, noCreate, noStripeRead]) expectClean(one.deps, one.stripe, spied)
    expect([...noRead.deps.logs, ...spied].length).toBeGreaterThan(0)
  })

  test('the order changed between its read and the keeping of the new session: retry, and the session made is closed, never left open', async () => {
    const { ask, stripe, orders } = setup()
    orders.afterRead = () => orders.change({ shippingCents: 99_000 })
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(stripe.of('create')).toHaveLength(1)
    expect(stripe.open()).toEqual([])
    expect(orders.held.sessionId).toBeNull()
    // The next call reads the order as it is now
    expect(body(await ask()).shipping).toEqual({ mode: 'fixed', amountCents: 99_000, label: 'Shipping' })
  })

  test('429: more than 20 starts a minute for one token, and more than 20 new sessions an hour for one token', async () => {
    const minute = setup()
    for (let n = 0; n < 20; n += 1) expect((await minute.ask(PAY, {}, { clientIp: `198.51.100.${n}` })).status).toBe(200)
    expect(await minute.ask(PAY, {}, { clientIp: '198.51.100.99' })).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
    expect(minute.stripe.of('create')).toHaveLength(1)

    const hour = setup()
    for (let n = 0; n < 20; n += 1) {
      hour.orders.change({ shippingCents: 1_000 + n })
      hour.deps.at.now = new Date(hour.deps.at.now.getTime() + 61_000)
      expect((await hour.ask(PAY, {}, { clientIp: `198.51.100.${n}` })).status, `new session ${n + 1}`).toBe(200)
    }
    hour.orders.change({ shippingCents: 5 })
    hour.deps.at.now = new Date(hour.deps.at.now.getTime() + 61_000)
    const refused = await hour.ask(PAY, {}, { clientIp: '198.51.100.99' })
    expect(refused.status).toBe(429)
    expect(refused.body).toEqual({ problem: 'retry' })
    expect(hour.stripe.of('create')).toHaveLength(20)
    // The open session was not closed for a refused start
    expect(hour.stripe.open()).toHaveLength(1)
  })

  test('a cart and a link start as before: an order source is read only by its exact word', async () => {
    const { deps } = setup()
    const start = createStartHandler(storeLimits(), createTurns())
    const answer = await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' } }, deps)
    expect(answer.status).toBe(200)
    expect((answer.body as { checkoutId: string }).checkoutId).toBeDefined()
    const wrong = await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'Order', token: PAY }, delivery: 'ship' } }, deps)
    expect(wrong).toEqual({ status: 422, body: { problem: 'invalid' } })
  })
})

describe('the shipping call for an office order', () => {
  test("200: the address and the order's one option go to Stripe in one update, and the answer is that one option with Stripe's totals", async () => {
    const { ask, ship, stripe, orders } = setup()
    await ask()
    const answer = await ship()
    const [update] = stripe.of('update')
    const rateId = stripe.sessions.get(update.id)!.rates[0].id
    expect(answer).toEqual({
      status: 200,
      body: {
        options: [{ id: rateId, kind: 'fixed', label: 'Shipping', amountCents: 12_500 }],
        selectedId: rateId,
        // Tax off: the typed tax is a line at Stripe, so it is moved out of Stripe's subtotal into its own figure
        totals: { subtotalCents: 210_000, discountCents: 0, shippingCents: 12_500, taxCents: 4_180, totalCents: 226_680 },
      },
    })
    expect(stripe.of('update')).toHaveLength(1)
    expect(update.id).toBe(orders.held.sessionId)
    expect(update.update).toEqual({
      collected_information: { shipping_details: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' } } },
      shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', display_name: 'Shipping', fixed_amount: { amount: 12_500, currency: 'usd' } } }],
    })
    // Nothing is written to the order: only the check that it is as it was read
    expect(orders.statements.filter((one) => one.kind === 'store')).toHaveLength(1)
    expect(orders.statements.at(-1)).toEqual({ kind: 'still', took: true })
  })

  test("with the tax switch on: the option carries the taxed code and the totals are Stripe's own", async () => {
    const { ask, ship, stripe } = setup({}, ON)
    await ask()
    const answer = await ship()
    const [option] = stripe.of('update')[0].update.shipping_options
    expect(option.shipping_rate_data.tax_code).toBe(TAXED_DELIVERY_TAX_CODE)
    expect((answer.body as { totals: unknown }).totals).toEqual({ subtotalCents: 210_000, discountCents: 0, shippingCents: 12_500, taxCents: 22_250, totalCents: 244_750 })
  })

  test('a local delivery is one option of that kind; a $0 delivery is still one option', async () => {
    const local = setup({ order: { delivery: 'local_delivery', shippingCents: 2_000 } })
    await local.ask()
    expect((await local.ship()).body).toMatchObject({ options: [{ kind: 'local_delivery', label: 'Local delivery', amountCents: 2_000 }] })
    const free = setup({ order: { shippingCents: 0 } })
    await free.ask()
    const answer = (await free.ship()).body as { options: unknown[]; totals: { shippingCents: number; totalCents: number } }
    expect(answer.options).toHaveLength(1)
    expect(answer.totals).toMatchObject({ shippingCents: 0, totalCents: 214_180 })
  })

  test('the address is typed again after a reload and updates the same session', async () => {
    const { ask, ship, stripe } = setup()
    const first = body(await ask())
    await ship()
    const again = body(await ask())
    expect(again.clientSecret).toBe(first.clientSecret)
    expect(again.shipTo).toBeNull()
    expect(again.options).toEqual([])
    expect((await ship()).status).toBe(200)
    expect(stripe.of('update').map((call) => call.id)).toEqual(['cs_test_order1', 'cs_test_order1'])
  })

  test('409 pickup: a pickup takes no address, and nothing is sent', async () => {
    const { ask, ship, stripe } = setup({ order: { delivery: 'pickup', shippingCents: 0 } })
    await ask()
    expect(await ship()).toEqual({ status: 409, body: { problem: 'pickup' } })
    expect(stripe.of('update')).toEqual([])
  })

  test('409 expired, and nothing sent: no session yet, a session that is over, one made for the order as it was, and one the pay page made', async () => {
    const none = setup()
    expect(await none.ship()).toEqual({ status: 409, body: { problem: 'expired' } })

    const over = setup()
    await over.ask()
    over.stripe.sessions.get('cs_test_order1')!.status = 'expired'
    expect(await over.ship()).toEqual({ status: 409, body: { problem: 'expired' } })

    const changed = setup()
    await changed.ask()
    changed.orders.change({ shippingCents: 50_000 })
    expect(await changed.ship()).toEqual({ status: 409, body: { problem: 'expired' } })

    const embedded = setup({ sessionId: 'cs_test_embedded1' })
    embedded.stripe.seedEmbedded('cs_test_embedded1', fingerprinted(orderSessionRequest(payOrder, OFF, { siteUrl: SITE, statusToken: STATUS, now: embedded.deps.at.now }), embedded.deps.apiVersion))
    expect(await embedded.ship()).toEqual({ status: 409, body: { problem: 'expired' } })

    for (const one of [none, over, changed, embedded]) expect(one.stripe.of('update')).toEqual([])
  })

  test('409 closed for a paid order and 409 confirming for a payment on its way, each with the status token', async () => {
    const paid = setup({ order: { paidDay: '2026-12-20', paidVia: 'stripe' } })
    expect(await paid.ship()).toEqual({ status: 409, body: { problem: 'closed', statusToken: STATUS } })
    const clearing = setup({ order: { paymentPendingAt: new Date('2026-12-20T10:00:00Z') } })
    expect(await clearing.ship()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
    const complete = setup()
    await complete.ask()
    complete.stripe.sessions.get('cs_test_order1')!.status = 'complete'
    expect(await complete.ship()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
    // Paid between the read of the session and the update
    const late = setup()
    await late.ask()
    const read = late.stripe.payments.readSession
    late.stripe.payments.readSession = async (id) => {
      const found = await read(id)
      late.stripe.sessions.get(id)!.status = 'complete'
      return found
    }
    expect(await late.ship()).toEqual({ status: 409, body: { problem: 'confirming', statusToken: STATUS } })
  })

  test('404: a token of the wrong shape (never looked up), an unknown one, a cancelled order', async () => {
    const { ship, orders } = setup()
    expect(await ship({ token: 'short', name: CUSTOMER.name, address: ADDRESS })).toEqual({ status: 404, body: { problem: 'not_found' } })
    expect(orders.reads).toBe(0)
    expect(await ship({ token: 'unitInventedOtherToken', name: CUSTOMER.name, address: ADDRESS })).toEqual({ status: 404, body: { problem: 'not_found' } })
    const cancelled = setup({ order: { cancelled: true } })
    expect(await cancelled.ship()).toEqual({ status: 404, body: { problem: 'not_found' } })
  })

  test('422: no token at all is invalid; an address that is wrong names its fields, as a checkout\'s shipping call does', async () => {
    const { ask, ship, stripe } = setup()
    await ask()
    expect(await ship({ name: CUSTOMER.name, address: ADDRESS })).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(await ship({ token: PAY, name: '', address: { ...ADDRESS, state: 'ZZ', postal_code: '9' } })).toEqual({ status: 422, body: { problem: 'address', fields: ['name', 'state', 'postal_code'] } })
    expect(await ship({ token: PAY, name: CUSTOMER.name, address: { ...ADDRESS, country: 'CA' } })).toMatchObject({ status: 422, body: { problem: 'address' } })
    expect(stripe.of('update')).toEqual([])
    stripe.refuseAddress = true
    expect(await ship()).toEqual({ status: 422, body: { problem: 'address', fields: ['address'] } })
  })

  test('401 without the secret; 429 past 12 calls a minute for one token', async () => {
    const { ask, ship, orders } = setup()
    expect(await ship(undefined, { authorization: null })).toEqual({ status: 401, body: { problem: 'unauthorized' } })
    expect(orders.reads).toBe(0)
    await ask()
    for (let n = 0; n < 12; n += 1) expect((await ship(undefined, { clientIp: `198.51.100.${n}` })).status).toBe(200)
    expect(await ship(undefined, { clientIp: '198.51.100.99' })).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
  })

  test('the order changed after it was read: retry, and no address is written to a session of the order as it was', async () => {
    const { ask, ship, stripe, orders } = setup()
    await ask()
    // After the read: the marker moves and the session stays the stored one (a change that closes no session cannot happen in the app; the check holds anyway)
    orders.afterRead = () => {
      orders.held.marker = 'marker-moved'
    }
    expect(await ship()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(stripe.of('update')).toEqual([])
  })

  test("Stripe answers an amount that is not the order's: retry, the session is closed, and it is logged without a token", async () => {
    const { ask, ship, stripe, deps } = setup()
    await ask()
    stripe.addToShipping = 100
    expect(await ship()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(stripe.open()).toEqual([])
    expect(deps.logs.join('\n')).toContain('order #102')
    expectClean(deps, stripe, spied)
  })

  test('503 retry when Stripe does not answer the read or the update, payments are off, or the order cannot be read; the logs are clean', async () => {
    for (const fail of ['read', 'update'] as const) {
      const one = setup()
      await one.ask()
      one.stripe.failNext = fail
      expect(await one.ship(), fail).toEqual({ status: 503, body: { problem: 'retry' } })
      expectClean(one.deps, one.stripe, spied)
    }
    const off = setup()
    await off.ask()
    off.orders.store.payments = null
    expect(await off.ship()).toEqual({ status: 503, body: { problem: 'retry' } })
    const noRead = setup()
    noRead.orders.failNext = 'read'
    expect(await noRead.ship()).toEqual({ status: 503, body: { problem: 'retry' } })
    expectClean(noRead.deps, noRead.stripe, spied)
  })
})
