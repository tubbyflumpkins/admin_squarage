// @vitest-environment node
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fingerprinted } from '@/payments/fingerprint'
import { orderSessionRequest } from '@/payments/orderSession'
import { sessionRequest } from '@/payments/session'
import { elementsSessionRequest, linesPart, shippingPart, type ElementsUpdate } from '@/payments/elementsSession'
import { checkoutPayments, eventReader, orderPayments, payments, promotionCodes, refunds, SessionNotOpen, STRIPE_API_VERSION, taxReadiness, type CheckoutPayments, type Payments, type PromotionCodeRequest, type StripeEvent } from '@/payments/stripe'
import { linesHash } from '@/store/linesHash'
import { E2E_STRIPE_KEY, E2E_WEBHOOK_SECRET } from './e2eEnv'
import { FAKE_COUPON, startFakeStripe, type FakeCall, type FakeEvent, type FakePromotion, type FakeRefund } from './fakeStripe'

vi.mock('@/db', () => ({ db: null }))

// The real SDK, through src/payments/stripe.ts, against the browser tests' fake: what the e2e run relies on
let server: Server
let base: string
let stripe: Payments
let store: CheckoutPayments

const control = (path: string, body?: unknown) =>
  fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())

beforeAll(async () => {
  server = await startFakeStripe(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  stripe = payments({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!
  store = checkoutPayments({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(async () => {
  await control('reset', {})
})

const request = sessionRequest(
  { id: 'order-1', customerEmail: '', delivery: 'pickup', shippingCents: 0, taxCents: 0, items: [{ title: 'Pin', quantity: 1, unitCents: 500 }] },
  { tax: false },
  { baseUrl: 'http://127.0.0.1:3101', token: 'e2eInventedPayTokenAAA', now: new Date() },
)

test('an embedded session is made with a client secret, read back as it was made, and the call is there to read', async () => {
  const made = await stripe.createSession(request)
  expect(made.id).toMatch(/^cs_test_fake/)
  expect(made.clientSecret).toMatch(new RegExp(`^${made.id}_secret_fake`))
  const calls = (await control('requests')) as FakeCall[]
  expect(calls).toHaveLength(1)
  expect(calls[0].path).toBe('/v1/checkout/sessions')
  expect(Object.fromEntries(calls[0].form)).toMatchObject({ mode: 'payment', ui_mode: 'embedded_page', integration_identifier: 'hosted_web_0001', client_reference_id: 'order-1', 'line_items[0][price_data][unit_amount]': '500' })
  expect(await stripe.readSession(made.id)).toEqual({ status: 'open', clientSecret: made.clientSecret, returnUrl: request.return_url, automaticTax: false, expiresAt: request.expires_at, fingerprint: null })
  // A fingerprinted request: read back with its fingerprint
  const sent = fingerprinted(request, STRIPE_API_VERSION)
  const second = await stripe.createSession(sent)
  expect((await stripe.readSession(second.id)).fingerprint).toBe(sent.metadata.request_fingerprint)
  await stripe.expireSession(made.id)
  expect((await stripe.readSession(made.id)).status).toBe('expired')
  expect((await stripe.readSession('cs_test_e2eInventedNever')).status).toBe('gone')
})

test('expire: open is expired, complete says so, one it never made is gone, and an expired one stays expired', async () => {
  const { id } = await stripe.createSession(request)
  expect(await stripe.expireSession(id)).toBe('expired')
  expect(await stripe.expireSession(id)).toBe('expired')
  await control('sessions', { id: 'cs_test_e2eInventedPaid', status: 'complete' })
  expect(await stripe.expireSession('cs_test_e2eInventedPaid')).toBe('complete')
  expect(await stripe.expireSession('cs_test_e2eInventedNever')).toBe('gone')
})

test('told to fail, it fails at once (no retry), and told nosecret it makes a session with no client secret', async () => {
  await control('answer', { create: 'error', expire: 'error' })
  await expect(stripe.createSession(request)).rejects.toThrow()
  await expect(stripe.expireSession('cs_test_e2eInventedAny')).rejects.toThrow()
  expect(((await control('requests')) as FakeCall[]).length).toBe(2)
  await control('answer', { create: 'nosecret', expire: 'ok' })
  await expect(stripe.createSession(request)).rejects.toThrow('no client secret')
})

test("a session made with a shipping option has it on its total, the first selected; told unselected, the option is there and the total is without it", async () => {
  const env = { STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base }
  const pickup = orderSessionRequest({ id: 'order-e2e-fake', customerEmail: '', delivery: 'pickup', shippingCents: 2_500, taxCents: 0, items: [{ title: 'Stool', quantity: 1, unitCents: 9_000 }] }, { tax: false, pickupLocation: null }, { siteUrl: 'https://site.e2e.invalid', statusToken: 'S'.repeat(32), now: new Date() })
  const made = await orderPayments(env)!.createSession(pickup)
  expect(made.amounts).toMatchObject({ subtotalCents: 9_000, shippingCents: 2_500, totalCents: 11_500, discountCents: 0, taxCents: 0 })
  expect(made.amounts!.rates).toEqual([{ id: made.amounts!.selectedRateId, amountCents: 2_500 }])
  await control('answer', { create: 'unselected' })
  const wrong = await orderPayments(env)!.createSession(pickup)
  expect(wrong.amounts).toMatchObject({ subtotalCents: 9_000, shippingCents: 0, totalCents: 9_000, selectedRateId: null })
  expect(wrong.amounts!.rates).toHaveLength(1)
})

// What the sandbox showed (2026-12-22): on a pickup, which has no address, a line that names the studio's tax location
// is taxed there whatever the card, and a shipping option is taxed by the card's billing ZIP. The fake holds no card:
// it taxes a line that names a location always, and an option only by a California ship-to address
test("with automatic tax and no address, a line that names a tax location is taxed and a shipping option is not; a pickup's typed amount sent as a line is taxed in full", async () => {
  const env = { STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base }
  const order = { id: 'order-e2e-fake', customerEmail: '', delivery: 'pickup' as const, shippingCents: 2_500, taxCents: 0, items: [{ title: 'Stool', quantity: 1, unitCents: 10_000 }] }
  const at = { siteUrl: 'https://site.e2e.invalid', statusToken: 'S'.repeat(32), now: new Date() }
  // As the app sends it: the goods and the amount both lines at the studio, and no option
  const sent = orderSessionRequest(order, { tax: true, pickupLocation: 'taxloc_' + 'fakeInventedPlace' }, at)
  expect(sent.line_items).toHaveLength(2)
  const made = await orderPayments(env)!.createSession(sent)
  expect(made.amounts).toMatchObject({ subtotalCents: 12_500, shippingCents: 0, taxCents: 1_281, totalCents: 13_781, rates: [], selectedRateId: null })
  // As it was sent before: the amount as an option, which names no place. Only the goods are taxed
  const before = { ...sent, line_items: sent.line_items.slice(0, 1), shipping_options: [{ shipping_rate_data: { type: 'fixed_amount' as const, display_name: 'Pickup', fixed_amount: { amount: 2_500, currency: 'usd' as const }, tax_behavior: 'exclusive' as const, tax_code: 'txcd_92010000' } }] satisfies typeof sent.shipping_options }
  const old = await orderPayments(env)!.createSession(before)
  expect(old.amounts).toMatchObject({ subtotalCents: 10_000, shippingCents: 2_500, taxCents: 1_025, totalCents: 13_525 })

  // Paid: the event says the tax was worked out though the session holds no address, with the amounts above
  let seen: Record<string, never> | null = null
  const endpoint = createServer((incoming, response) => {
    let text = ''
    incoming.on('data', (chunk) => (text += chunk))
    incoming.on('end', () => {
      seen = JSON.parse(text).data.object
      response.writeHead(200).end('{}')
    })
  })
  await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', () => resolve()))
  try {
    await control('events', { to: `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/hook`, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_fakeUnit', when: 'held' })
    await control('complete', { id: made.id })
    await control('deliver', {})
    expect(seen).toMatchObject({ automatic_tax: { enabled: true, status: 'complete' }, amount_subtotal: 12_500, amount_total: 13_781, total_details: { amount_shipping: 0, amount_tax: 1_281 }, shipping_cost: null, metadata: { order_id: 'order-e2e-fake' } })
  } finally {
    await new Promise<void>((resolve) => endpoint.close(() => resolve()))
  }
})

test("Stripe Tax's two reads: ready by default; told pending, not set up; told no registration, none; told to fail, unknown", async () => {
  const env = { STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base }
  expect(await taxReadiness(env)).toBe('ready')
  const paths = ((await control('requests')) as FakeCall[]).map((call) => `${call.method} ${call.path}`).sort()
  expect(paths).toEqual(['GET /v1/tax/registrations', 'GET /v1/tax/settings'])
  await control('answer', { tax: 'pending' })
  expect(await taxReadiness(env)).toBe('not_set_up')
  await control('answer', { tax: 'active', registration: false })
  expect(await taxReadiness(env)).toBe('no_registration')
  await control('answer', { tax: 'error' })
  expect(await taxReadiness(env)).toBe('unknown')
  await control('reset', {})
  expect(await taxReadiness(env)).toBe('ready')
})

// The website checkout's calls (own-page sessions), through the real SDK
describe("the website checkout's sessions", () => {
  const checkout = { kind: 'cart' as const, checkoutId: 'checkout-1', orderId: 'order-1', statusToken: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345', lines: [{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 2, unitCents: 500 }], expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000) }
  const settings = { tax: true, pickupLocation: 'taxloc_fake' }
  const at = { siteUrl: 'http://127.0.0.1:3199' }
  const delivery = elementsSessionRequest({ ...checkout, delivery: 'ship' }, settings, at)
  const pickup = elementsSessionRequest({ ...checkout, delivery: 'pickup' }, settings, at)
  const offers = [{ kind: 'carrier' as const, label: 'Ground', amountCents: 6_200 }, { kind: 'carrier' as const, label: 'Air', amountCents: 14_800 }]
  const to = (state: string) => ({ name: 'Fake Person', address: { line1: '1 Fake St', city: 'Town', state, postal_code: '90012', country: 'US' as const } })

  test('a delivery is made in its mode with no option, read back, then given its address and offers in one update with new rate ids each time', async () => {
    const made = await store.createSession(delivery)
    expect(made.clientSecret).toMatch(new RegExp(`^${made.id}_secret_fake`))
    // The hash of its lines is in its metadata from the create (elementsSessionRequest), and is read back
    expect(await store.readSession(made.id)).toEqual({ status: 'open', clientSecret: made.clientSecret, fingerprint: null, linesHash: linesHash(checkout.lines), selectedRateId: null, subtotalCents: 1_000, hasShipTo: false, rateIds: [] })
    // California with automatic tax: 10.25% of the goods and the selected (first) offer
    const first = await store.updateSession(made.id, shippingPart(to('CA'), offers, settings))
    expect(first).toMatchObject({ subtotalCents: 1_000, shippingCents: 6_200, taxCents: 738, totalCents: 7_938 })
    expect(first.rates.map((rate) => rate.amountCents)).toEqual([6_200, 14_800])
    expect(first.selectedRateId).toBe(first.rates[0].id)
    expect((await store.readSession(made.id)).selectedRateId).toBe(first.rates[0].id)
    // Texas: no tax; and every update makes new ids
    const second = await store.updateSession(made.id, shippingPart(to('TX'), offers, settings))
    expect(second).toMatchObject({ taxCents: 0, totalCents: 7_200 })
    expect(second.rates.map((rate) => rate.id)).not.toEqual(first.rates.map((rate) => rate.id))
    // lines alone: the offers stay, the totals follow
    const third = await store.updateSession(made.id, linesPart([{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 3, unitCents: 500 }], 'ship', settings))
    expect(third).toMatchObject({ subtotalCents: 1_500, shippingCents: 6_200, totalCents: 7_700 })
    // ... and the hash moves with the lines, in the same update; the rest of the metadata stays (merged, as Stripe merges it)
    const after = await store.readSession(made.id)
    expect(after.linesHash).toBe(linesHash([{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 3, unitCents: 500 }]))
    expect(after.linesHash).not.toBe(linesHash(checkout.lines))
    expect(third.rates).toEqual(second.rates)
    const calls = (await control('requests')) as FakeCall[]
    const updates = calls.filter((call) => call.method === 'POST' && call.path === `/v1/checkout/sessions/${made.id}`)
    expect(updates).toHaveLength(3)
    expect(Object.fromEntries(updates[2].form)).toMatchObject({ 'metadata[lines_hash]': after.linesHash, 'line_items[0][quantity]': '3' })
  })

  test('a pickup is made with its one $0 option already chosen, and cannot be given an address', async () => {
    const made = await store.createSession(pickup)
    const read = await store.readSession(made.id)
    expect(read.selectedRateId).toMatch(/^shr_fake/)
    const refused = await store.updateSession(made.id, shippingPart(to('CA'), offers, settings)).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(Error)
    expect(refused).not.toBeInstanceOf(SessionNotOpen)
  })

  test('the fake itself takes an address with no option, as real Stripe does: only the app prevents it', async () => {
    const made = await store.createSession(delivery)
    const response = await fetch(`${base}/v1/checkout/sessions/${made.id}`, {
      method: 'POST',
      body: new URLSearchParams({ 'collected_information[shipping_details][name]': 'Fake Person', 'collected_information[shipping_details][address][line1]': '1 Fake St', 'collected_information[shipping_details][address][state]': 'CA', 'collected_information[shipping_details][address][country]': 'US' }),
    })
    expect(response.status).toBe(200)
    const session = (await response.json()) as { shipping_options: unknown[]; shipping_cost: unknown; collected_information: { shipping_details: { name: string } }; amount_total: number }
    // paid as it stands: the goods and their tax, and no shipping at all
    expect(session).toMatchObject({ shipping_options: [], shipping_cost: null, collected_information: { shipping_details: { name: 'Fake Person' } }, amount_total: 1_103 })
    // and the app's own client refuses to send that, before any call
    const before = ((await control('requests')) as FakeCall[]).length
    await expect(store.updateSession(made.id, { collected_information: shippingPart(to('CA'), offers, settings).collected_information } as unknown as ElementsUpdate)).rejects.toThrow('never sent without an offer')
    expect(((await control('requests')) as FakeCall[]).length).toBe(before)
  })

  test('an update of a session that is not open is refused, and the app reads which it is; told to fail, it fails', async () => {
    const made = await store.createSession(delivery)
    await store.expireSession(made.id)
    expect(((await store.updateSession(made.id, shippingPart(to('CA'), offers, settings)).catch((error: unknown) => error)) as SessionNotOpen).status).toBe('expired')
    await control('sessions', { id: made.id, status: 'complete' })
    expect(((await store.updateSession(made.id, shippingPart(to('CA'), offers, settings)).catch((error: unknown) => error)) as SessionNotOpen).status).toBe('complete')
    expect(((await store.updateSession('cs_test_e2eInventedNever', shippingPart(to('CA'), offers, settings)).catch((error: unknown) => error)) as SessionNotOpen).status).toBe('gone')
    const open = await store.createSession(delivery)
    await control('answer', { update: 'error' })
    const failed = await store.updateSession(open.id, shippingPart(to('CA'), offers, settings)).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(Error)
    expect(failed).not.toBeInstanceOf(SessionNotOpen)
  })

  test('a session is read back with its subtotal, whether it holds an address, and its rate ids', async () => {
    const made = await store.createSession(delivery)
    const bare = await store.readSession(made.id)
    expect([bare.subtotalCents, bare.hasShipTo, bare.rateIds]).toEqual([1_000, false, []])
    const updated = await store.updateSession(made.id, shippingPart(to('TX'), offers, settings))
    const held = await store.readSession(made.id)
    expect(held.hasShipTo).toBe(true)
    expect(held.rateIds).toEqual(updated.rates.map((rate) => rate.id))
    expect(held.selectedRateId).toBe(updated.rates[0].id)
  })

  test('told update after, Stripe applies the update and then the call fails: the session holds the change', async () => {
    const made = await store.createSession(delivery)
    await control('answer', { update: 'after' })
    await expect(store.updateSession(made.id, linesPart([{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 5, unitCents: 500 }], 'ship', settings))).rejects.toThrow()
    await control('answer', { update: 'ok' })
    expect((await store.readSession(made.id)).subtotalCents).toBe(2_500)
  })

  test('told address refuse, an update that sets an address is refused as an invalid request naming the shipping details; the session is untouched', async () => {
    const made = await store.createSession(delivery)
    await control('answer', { address: 'refuse' })
    const refused = (await store.updateSession(made.id, shippingPart(to('TX'), offers, settings)).catch((error: unknown) => error)) as { type?: string; param?: string }
    expect(refused.type).toBe('StripeInvalidRequestError')
    expect(refused.param).toContain('collected_information[shipping_details]')
    await control('answer', { address: 'ok' })
    expect((await store.readSession(made.id)).hasShipTo).toBe(false)
  })

  test('server_only without an address collection is refused at creation, as Stripe refuses it', async () => {
    await expect(store.createSession({ ...delivery, shipping_address_collection: undefined })).rejects.toThrow()
  })
})

// The fake's own events: what real Stripe was seen to do after an expire (2026-12-15), so a spec can have it happen
describe('its own checkout.session.expired events', () => {
  /** A webhook endpoint of the test's own: it verifies each event with the SDK, as the app does, and keeps it. */
  let endpoint: Server
  let to: string
  let received: StripeEvent[]
  /** Each event's body as it was posted, in step with `received`. */
  let bodies: string[]
  let order: string[]
  const reader = eventReader({ STRIPE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET })!

  beforeAll(async () => {
    endpoint = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => (body += chunk))
      request.on('end', () => {
        try {
          received.push(reader.read(body, String(request.headers['stripe-signature'])))
          bodies.push(body)
          order.push('event')
          response.writeHead(200).end()
        } catch {
          response.writeHead(400).end()
        }
      })
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    to = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/api/stripe/webhook`
  })
  afterAll(() => new Promise<void>((resolve) => endpoint.close(() => resolve())))
  beforeEach(() => {
    received = []
    bodies = []
    order = []
  })

  test('not asked to: an expire sends nothing', async () => {
    const { id } = await stripe.createSession(request)
    await stripe.expireSession(id)
    await stripe.createSession(request)
    expect(((await control('deliver', {})) as { sent: FakeEvent[] }).sent).toEqual([])
    expect(received).toEqual([])
  })

  test('at_create: the event of an expired session is delivered, signed, and answered before the next session is made', async () => {
    await control('events', { to, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'at_create' })
    const old = await stripe.createSession(request)
    expect(await stripe.expireSession(old.id)).toBe('expired')
    // Nothing yet: it lands while the next session is being made
    expect(received).toEqual([])
    await stripe.createSession(request)
    order.push('made')
    expect(order).toEqual(['event', 'made'])
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ type: 'checkout.session.expired', livemode: false })
    // At the API version the app's own calls are made at: the fake reads it off the expire call, and keeps no copy
    expect((JSON.parse(bodies[0]) as { api_version: unknown }).api_version).toBe(STRIPE_API_VERSION)
    expect(received[0].id).toMatch(/^evt_unitFake/)
    // The session as the app's handler reads one: its id, its order by both names, unpaid, in dollars
    expect(received[0].data.object).toMatchObject({ id: old.id, status: 'expired', mode: 'payment', payment_status: 'unpaid', currency: 'usd', client_reference_id: 'order-1', metadata: { order_id: 'order-1' }, payment_intent: null })
    expect(await control('events')).toEqual([{ id: received[0].id, type: 'checkout.session.expired', session: old.id, status: 200 }])
    // Only an open session expires: closing it again, or a paid one, sends nothing more
    await stripe.expireSession(old.id)
    await control('sessions', { id: 'cs_test_e2eInventedPaid', status: 'complete' })
    await stripe.expireSession('cs_test_e2eInventedPaid')
    await stripe.createSession(request)
    expect(received).toHaveLength(1)
  })

  test('held: nothing is delivered until told, then each event in the order the sessions expired; a reset stops it all', async () => {
    await control('events', { to, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'held' })
    const first = await stripe.createSession(request)
    const second = await stripe.createSession(request)
    await stripe.expireSession(first.id)
    await stripe.expireSession(second.id)
    await stripe.createSession(request)
    expect(received).toEqual([])
    const { sent } = (await control('deliver', {})) as { sent: FakeEvent[] }
    expect(sent.map((event) => [event.session, event.status])).toEqual([[first.id, 200], [second.id, 200]])
    expect(received.map((event) => (event.data.object as { id: string }).id)).toEqual([first.id, second.id])
    expect(((await control('deliver', {})) as { sent: FakeEvent[] }).sent).toEqual([])
    expect(await control('sessions')).toEqual(expect.arrayContaining([{ id: first.id, status: 'expired' }, { id: second.id, status: 'expired' }]))

    await control('reset', {})
    const after = await stripe.createSession(request)
    await stripe.expireSession(after.id)
    expect(((await control('deliver', {})) as { sent: FakeEvent[] }).sent).toEqual([])
    expect(await control('events')).toEqual([])
  })

  test('it posts only to this machine, and an endpoint that does not answer is status 0', async () => {
    const refused = await fetch(`${base}/__fake/events`, { method: 'POST', body: JSON.stringify({ to: 'https://example.com/api/stripe/webhook', secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'held' }) })
    expect(refused.status).toBe(400)
    await control('events', { to: 'http://127.0.0.1:1/api/stripe/webhook', secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'held' })
    const { id } = await stripe.createSession(request)
    await stripe.expireSession(id)
    expect(((await control('deliver', {})) as { sent: FakeEvent[] }).sent).toMatchObject([{ session: id, status: 0 }])
  })

  describe('a paid session\'s event is as unkind as Stripe\'s (the spike\'s real shape)', () => {
    async function paid(over: Record<string, unknown> = {}) {
      await control('events', { to, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'held' })
      const { id } = await store.createSession(
        elementsSessionRequest({ kind: 'cart', checkoutId: 'checkout-1', orderId: 'order-1', statusToken: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345', lines: [{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 10, unitCents: 1_000 }], expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000), delivery: 'ship' }, { tax: true, pickupLocation: null }, { siteUrl: 'http://127.0.0.1:3199' }),
      )
      await store.updateSession(id, shippingPart({ name: 'Pat Invented', address: { line1: '1 Invented Way', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' } }, [{ kind: 'carrier', label: 'Standard', amountCents: 1500 }], { tax: true }))
      await control('complete', { id, ...over })
      await control('deliver', {})
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return received[received.length - 1].data.object as Record<string, any>
    }

    test('the customer has no name and an address of country and ZIP; the shipping address has a null line 2; the shipping is taxed; the tax is complete; the event has its API version', async () => {
      const object = await paid()
      expect(object.customer_details).toMatchObject({ name: null, address: { country: 'US', postal_code: '94110' } })
      expect(object.collected_information.shipping_details.address).toMatchObject({ line1: '1 Invented Way', line2: null, city: 'Los Angeles', state: 'CA' })
      expect(object.automatic_tax).toMatchObject({ enabled: true, status: 'complete' })
      expect(object.total_details.amount_tax).toBe(Math.round(11_500 * 0.1025))
      expect(object.shipping_cost.amount_subtotal).toBe(1500)
      expect(object.shipping_cost.amount_tax).toBe(Math.round((object.total_details.amount_tax * 1500) / 11_500))
      expect(object.shipping_cost.amount_total).toBe(1500 + object.shipping_cost.amount_tax)
      expect(object.amount_total - object.total_details.amount_tax).toBe(11_500)
      expect(JSON.parse(bodies[bodies.length - 1]).api_version).toBe(STRIPE_API_VERSION)
    })

    test('parts made unreadable on request, an email taken away, a payment status changed', async () => {
      const object = await paid({ broken: ['total_details', 'shipping_cost', 'collected_information', 'customer_details', 'amount_subtotal'], paymentStatus: 'no_payment_required' })
      for (const key of ['total_details', 'shipping_cost', 'collected_information', 'customer_details', 'amount_subtotal']) expect(object[key]).toBe('broken by the spec')
      expect(object.payment_status).toBe('no_payment_required')
      await control('reset', {})
      expect((await paid({ email: null })).customer_details.email).toBeNull()
      await control('reset', {})
      const core = await paid({ broken: ['amount_total', 'payment_intent'] })
      expect([core.amount_total, core.payment_intent]).toEqual([null, null])
    })

    test('told read error, a session read answers 500', async () => {
      const { id } = await stripe.createSession(request)
      await control('answer', { read: 'error' })
      await expect(stripe.readSession(id)).rejects.toBeDefined()
    })
  })
})

// Discount codes: promotion codes made through the real SDK, and a session a code was applied to
describe('promotion codes', () => {
  const env = () => ({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })
  const asked = (over: Partial<PromotionCodeRequest> = {}): PromotionCodeRequest => ({ code: 'WELCOME10-AAAAAA', coupon: FAKE_COUPON, expiresAt: new Date('2027-01-15T12:00:00Z'), subscriberId: 'subscriber-row-1', ...over })

  test('a code is made under the coupon the fake knows: its id, the text, the expiry and the subscriber id are what was sent, with no limit on its uses', async () => {
    const codes = promotionCodes(env())!
    expect(await codes.createPromotionCode(asked())).toEqual({ kind: 'made', id: 'promo_fake1', code: 'WELCOME10-AAAAAA' })
    const [call] = (await control('requests')) as FakeCall[]
    expect(call.path).toBe('/v1/promotion_codes')
    expect(Object.fromEntries(call.form)).toEqual({
      'promotion[type]': 'coupon', 'promotion[coupon]': FAKE_COUPON, code: 'WELCOME10-AAAAAA', expires_at: String(Date.parse('2027-01-15T12:00:00Z') / 1000), 'metadata[subscriber_id]': 'subscriber-row-1',
    })
    expect((await control('promotions')) as FakePromotion[]).toEqual([{ id: 'promo_fake1', code: 'WELCOME10-AAAAAA', coupon: FAKE_COUPON, expiresAt: Date.parse('2027-01-15T12:00:00Z') / 1000, maxRedemptions: null, active: true, metadata: { subscriber_id: 'subscriber-row-1' } }])
  })

  test('the same text again, in any case, is refused as Stripe refuses it (a 400 with no code and no param), which the app reads as taken; nothing more is asked', async () => {
    const codes = promotionCodes(env())!
    await codes.createPromotionCode(asked())
    expect(await codes.createPromotionCode(asked({ code: 'welcome10-aaaaaa', subscriberId: 'subscriber-row-2' }))).toMatchObject({ kind: 'taken' })
    const calls = (await control('requests')) as FakeCall[]
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /v1/promotion_codes', 'POST /v1/promotion_codes'])
    expect((await control('promotions')) as FakePromotion[]).toHaveLength(1)
    const raw = await fetch(`${base}/v1/promotion_codes`, { method: 'POST', body: new URLSearchParams({ 'promotion[type]': 'coupon', 'promotion[coupon]': FAKE_COUPON, code: 'WELCOME10-AAAAAA' }) })
    expect(raw.status).toBe(400)
    expect(((await raw.json()) as { error: Record<string, unknown> }).error).toMatchObject({ type: 'invalid_request_error', code: null, param: null })
    expect(await codes.createPromotionCode(asked({ code: 'WELCOME10-BBBBBB', subscriberId: 'subscriber-row-2' }))).toMatchObject({ kind: 'made', id: 'promo_fake2' })
  })

  test('a code is switched off by its id: it stays listed, no longer active, and its text can be made anew, as at Stripe', async () => {
    const codes = promotionCodes(env())!
    await codes.createPromotionCode(asked())
    expect(await codes.deactivatePromotionCode('promo_fake1')).toEqual({ kind: 'off' })
    const calls = (await control('requests')) as FakeCall[]
    expect(`${calls[1].method} ${calls[1].path}`).toBe('POST /v1/promotion_codes/promo_fake1')
    expect(Object.fromEntries(calls[1].form)).toEqual({ active: 'false' })
    expect(((await control('promotions')) as FakePromotion[]).map((one) => [one.id, one.active])).toEqual([['promo_fake1', false]])
    // Again: the same answer
    expect(await codes.deactivatePromotionCode('promo_fake1')).toEqual({ kind: 'off' })
    expect(await codes.createPromotionCode(asked({ subscriberId: 'subscriber-row-2' }))).toMatchObject({ kind: 'made', id: 'promo_fake2' })
  })

  test('a code the fake does not hold cannot be switched off (refused as a missing one), and one switched off cannot be switched on', async () => {
    const codes = promotionCodes(env())!
    expect(await codes.deactivatePromotionCode('promo_neverMade1')).toMatchObject({ kind: 'refused' })
    await codes.createPromotionCode(asked())
    await codes.deactivatePromotionCode('promo_fake1')
    const on = await fetch(`${base}/v1/promotion_codes/promo_fake1`, { method: 'POST', body: new URLSearchParams({ active: 'true' }) })
    expect(on.status).toBe(400)
  })

  test('a code held from before (one a spec gives the fake, with its own id) is a code like any other: its text is taken, and it can be switched off', async () => {
    await control('hold', { id: 'promo_e2eHeld1', code: 'WELCOME10-HELD01' })
    const codes = promotionCodes(env())!
    expect(await codes.createPromotionCode(asked({ code: 'WELCOME10-HELD01' }))).toMatchObject({ kind: 'taken' })
    expect(await codes.deactivatePromotionCode('promo_e2eHeld1')).toEqual({ kind: 'off' })
    expect((await control('promotions')) as FakePromotion[]).toEqual([{ id: 'promo_e2eHeld1', code: 'WELCOME10-HELD01', coupon: FAKE_COUPON, expiresAt: null, maxRedemptions: null, active: false, metadata: {} }])
  })

  test('the codes of a text are listed, active or not, in any case, each with the subscriber its metadata names (the import\'s look-up after a 400)', async () => {
    const codes = promotionCodes(env())!
    await codes.createPromotionCode(asked())
    await codes.deactivatePromotionCode('promo_fake1')
    await codes.createPromotionCode(asked({ subscriberId: 'subscriber-row-2' }))
    await control('hold', { id: 'promo_e2eHeld9', code: 'WELCOME10-OTHER9' })
    expect(await codes.findPromotionCodes('welcome10-aaaaaa')).toEqual([
      { id: 'promo_fake1', active: false, subscriberId: 'subscriber-row-1' },
      { id: 'promo_fake2', active: true, subscriberId: 'subscriber-row-2' },
    ])
    expect(await codes.findPromotionCodes('WELCOME10-OTHER9')).toEqual([{ id: 'promo_e2eHeld9', active: true, subscriberId: null }])
    expect(await codes.findPromotionCodes('WELCOME10-NEVER1')).toEqual([])
    const read = ((await control('requests')) as FakeCall[]).find((call) => call.method === 'GET')!
    expect(read.path).toBe('/v1/promotion_codes')
    expect(Object.fromEntries(read.form)).toEqual({ code: 'welcome10-aaaaaa', limit: '100' })
  })

  test('a coupon the fake does not know is refused as Stripe refuses a missing one, and nothing is made', async () => {
    const answer = await promotionCodes(env())!.createPromotionCode(asked({ coupon: 'some-other-coupon' }))
    expect(answer.kind).toBe('refused')
    expect((await control('promotions')) as FakePromotion[]).toEqual([])
    expect(((await control('requests')) as FakeCall[]).map((call) => call.method)).toEqual(['POST'])
  })

  test('told to fail, the create answers 500 and the call throws', async () => {
    await control('answer', { promotion: 'error' })
    await expect(promotionCodes(env())!.createPromotionCode(asked())).rejects.toBeDefined()
    expect((await control('promotions')) as FakePromotion[]).toEqual([])
  })

  test('reset forgets every code', async () => {
    await promotionCodes(env())!.createPromotionCode(asked())
    await control('reset', {})
    expect((await control('promotions')) as FakePromotion[]).toEqual([])
    expect(await promotionCodes(env())!.createPromotionCode(asked())).toMatchObject({ kind: 'made', id: 'promo_fake1' })
  })
})

describe('a session a discount code was applied to', () => {
  let received: StripeEvent[] = []
  let sink: Server
  let to: string
  beforeAll(async () => {
    sink = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        received.push(eventReader({ STRIPE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET })!.read(body, request.headers['stripe-signature'] as string))
        response.writeHead(200).end('{}')
      })
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', () => resolve()))
    to = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/api/stripe/webhook`
  })
  afterAll(() => new Promise<void>((resolve) => sink.close(() => resolve())))
  beforeEach(() => {
    received = []
  })

  const checkout = { checkoutId: 'checkout-1', orderId: 'order-1', statusToken: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345', lines: [{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 10, unitCents: 1_000 }], expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000), delivery: 'ship' as const }
  const CA = { name: 'Pat Invented', address: { line1: '1 Invented Way', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' as const } }
  const made = async (kind: 'cart' | 'link') => (await store.createSession(elementsSessionRequest({ ...checkout, kind }, { tax: true, pickupLocation: null }, { siteUrl: 'http://127.0.0.1:3199' }))).id
  const sessionAt = async (id: string) => (await (await fetch(`${base}/v1/checkout/sessions/${id}`)).json()) as Record<string, never>
  const apply = (body: unknown) => fetch(`${base}/__fake/apply`, { method: 'POST', body: JSON.stringify(body) })

  test("a cart's session takes a code, as the customer applying one on the page: 10% off the lines, nothing off the shipping, the tax on what is left; the update's answer says so", async () => {
    const id = await made('cart')
    expect((await sessionAt(id)).allow_promotion_codes).toBe(true)
    expect((await apply({ id })).status).toBe(200)
    const updated = await store.updateSession(id, shippingPart(CA, [{ kind: 'carrier', label: 'Standard', amountCents: 1500 }], { tax: true }))
    // 10,000 of lines, 1,000 off, 1,500 of shipping: tax on 10,500
    const tax = Math.round(10_500 * 0.1025)
    expect(updated).toMatchObject({ subtotalCents: 10_000, discountCents: 1_000, shippingCents: 1_500, taxCents: tax, totalCents: 10_500 + tax })
    const held = await sessionAt(id)
    expect(held).toMatchObject({ amount_subtotal: 10_000, amount_total: 10_500 + tax, total_details: { amount_discount: 1_000, amount_shipping: 1_500, amount_tax: tax }, discounts: [{ coupon: null, promotion_code: 'promo_fakeApplied' }] })
  })

  test('the paid event of a discounted session carries the discount, the promotion code and the lowered total', async () => {
    await control('events', { to, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitFake', when: 'held' })
    const id = await made('cart')
    await store.updateSession(id, shippingPart({ ...CA, address: { ...CA.address, state: 'TX', city: 'Austin', postal_code: '78701' } }, [{ kind: 'carrier', label: 'Standard', amountCents: 1500 }], { tax: true }))
    await apply({ id, promotion: 'promo_unitGiven1', percentOff: 25 })
    await control('complete', { id })
    await control('deliver', {})
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const object = received[received.length - 1].data.object as Record<string, any>
    expect(object).toMatchObject({ payment_status: 'paid', amount_subtotal: 10_000, amount_total: 9_000, total_details: { amount_discount: 2_500, amount_shipping: 1_500, amount_tax: 0 }, discounts: [{ coupon: null, promotion_code: 'promo_unitGiven1' }] })
    expect(object.shipping_cost.amount_subtotal).toBe(1_500)
  })

  test("a link's session takes none: the apply is refused as Stripe refuses it, and the session stays as it was; told to force it (a session changed outside the app), it is discounted all the same", async () => {
    const id = await made('link')
    expect((await sessionAt(id)).allow_promotion_codes).toBeNull()
    const refused = await apply({ id })
    expect(refused.status).toBe(400)
    expect(await sessionAt(id)).toMatchObject({ amount_total: 10_000, total_details: { amount_discount: 0 }, discounts: [] })
    expect((await apply({ id, force: true })).status).toBe(200)
    expect(await sessionAt(id)).toMatchObject({ amount_total: 9_000, total_details: { amount_discount: 1_000 } })
  })

  test('a code the fake holds that was switched off is refused on the page, as Stripe refuses it; one it does not hold (any other id) is taken as given', async () => {
    await control('hold', { id: 'promo_e2eHeld2', code: 'WELCOME10-HELD02' })
    const first = await made('cart')
    expect((await apply({ id: first, promotion: 'promo_e2eHeld2' })).status).toBe(200)
    await promotionCodes({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!.deactivatePromotionCode('promo_e2eHeld2')
    const second = await made('cart')
    expect((await apply({ id: second, promotion: 'promo_e2eHeld2' })).status).toBe(400)
    expect(await sessionAt(second)).toMatchObject({ total_details: { amount_discount: 0 }, discounts: [] })
    expect((await apply({ id: second, promotion: 'promo_someOther1' })).status).toBe(200)
  })

  test('a session with no code applied says no discount: 0 and an empty list', async () => {
    const id = await made('cart')
    expect(await sessionAt(id)).toMatchObject({ total_details: { amount_discount: 0 }, discounts: [] })
  })

  test('a code is applied only to an open session the fake holds', async () => {
    expect((await apply({ id: 'cs_test_e2eInventedNever' })).status).toBe(404)
    const id = await made('cart')
    await control('sessions', { id, status: 'complete' })
    expect((await apply({ id })).status).toBe(400)
  })
})

describe('refunds', () => {
  const INTENT = 'pi_fakeUnitRefund'
  const refunder = () => refunds({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!
  const ask = (amountCents: number, key: string) => ({ paymentIntentId: INTENT, amountCents, orderId: 'order-1', idempotencyKey: key })
  const made = () => control('refunds') as Promise<FakeRefund[]>
  const hold = (over: Record<string, unknown> = {}) => control('payment', { intent: INTENT, amount: 5000, orderId: 'order-1', ...over })

  test('a refund of a payment it holds is made, once per idempotency key: the same key again is the first answer, replayed', async () => {
    await hold()
    expect(await refunder().refund(ask(1000, 'key-a'))).toEqual({ kind: 'sent', status: 'succeeded', replayed: false })
    expect(await refunder().refund(ask(1000, 'key-a'))).toEqual({ kind: 'sent', status: 'succeeded', replayed: true })
    expect(await made()).toEqual([{ id: expect.stringMatching(/^re_fake/), intent: INTENT, amount: 1000, key: 'key-a', orderId: 'order-1' }])
    // another key is another refund, up to what is left
    expect(await refunder().refund(ask(4000, 'key-b'))).toMatchObject({ kind: 'sent', replayed: false })
    expect((await made()).map((one) => one.amount)).toEqual([1000, 4000])
    const calls = (await control('requests')) as FakeCall[]
    expect(calls.filter((call) => call.path === '/v1/refunds')).toHaveLength(3)
    expect(Object.fromEntries(calls[0].form)).toEqual({ payment_intent: INTENT, amount: '1000', 'metadata[order_id]': 'order-1' })
  })

  test('a payment made with Link refunds as a card does; a bank debit\'s refund is on its way; each sends its charge.refunded', async () => {
    const sent: string[] = []
    const hook = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const event = JSON.parse(body) as { type: string; data: { object: { amount_refunded: number } } }
        sent.push(`${event.type} ${event.data.object.amount_refunded}`)
        response.end('{}')
      })
    })
    await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve))
    try {
      await control('events', { to: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitRefund', when: 'held' })
      for (const [method, status] of [['card', 'succeeded'], ['link', 'succeeded'], ['us_bank_account', 'pending']] as const) {
        const intent = `pi_fakeUnit_${method}`
        await control('payment', { intent, amount: 110, orderId: 'order-1', method })
        expect(await refunder().refund({ paymentIntentId: intent, amountCents: 110, orderId: 'order-1', idempotencyKey: `key-${method}` })).toEqual({ kind: 'sent', status, replayed: false })
      }
      await control('deliver', {})
      expect(sent).toEqual(['charge.refunded 110', 'charge.refunded 110', 'charge.refunded 110'])
      expect((await made()).map((one) => one.amount)).toEqual([110, 110, 110])
    } finally {
      await new Promise((resolve) => hook.close(resolve))
    }
  })

  test('a method it does not know is refused: the payment is not held', async () => {
    const response = await fetch(`${base}/__fake/payment`, { method: 'POST', body: JSON.stringify({ intent: INTENT, amount: 110, method: 'cheque' }) })
    expect(response.status).toBe(400)
    expect(await refunder().refund(ask(110, 'key-m'))).toMatchObject({ kind: 'refused', refusal: 'no_payment' })
  })

  test('refunded in full it refuses as Stripe does, and more than is left is refused on the amount; a refusal is kept for its key too', async () => {
    await hold({ refunded: 4000 })
    expect(await refunder().refund(ask(1001, 'key-c'))).toMatchObject({ kind: 'refused', refusal: 'too_much', replayed: false })
    expect(await refunder().refund(ask(1001, 'key-c'))).toMatchObject({ kind: 'refused', refusal: 'too_much', replayed: true })
    expect(await refunder().refund(ask(1000, 'key-d'))).toMatchObject({ kind: 'sent' })
    expect(await refunder().refund(ask(1, 'key-e'))).toMatchObject({ kind: 'refused', refusal: 'already_refunded', replayed: false })
    expect((await made()).map((one) => one.amount)).toEqual([1000])
  })

  test('a payment it does not hold is missing, and that answer is not kept: held later, the same key goes through', async () => {
    expect(await refunder().refund(ask(500, 'key-f'))).toMatchObject({ kind: 'refused', refusal: 'no_payment', replayed: false })
    await hold()
    expect(await refunder().refund(ask(500, 'key-f'))).toEqual({ kind: 'sent', status: 'succeeded', replayed: false })
  })

  test('told that refunds need approval (an agent-tagged key): the first ask is answered approval_required and waits; the same ask again is told one waits; approved, the refund is made with its charge.refunded; denied, nothing', async () => {
    const sent: string[] = []
    const hook = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const event = JSON.parse(body) as { type: string; data: { object: { amount_refunded: number } } }
        sent.push(`${event.type} ${event.data.object.amount_refunded}`)
        response.end('{}')
      })
    })
    await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve))
    try {
      await hold()
      await control('events', { to: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_unitApproval', when: 'held' })
      await control('answer', { refund: 'approval' })
      // the first ask: no refund, a request waiting
      expect(await refunder().refund(ask(500, 'key-a1'))).toEqual({ kind: 'held', replayed: false })
      expect(await made()).toEqual([])
      expect(await control('approvals')).toEqual([{ intent: INTENT, amount: 500 }])
      // the same ask again, under the same key or another: Stripe files no second request
      expect(await refunder().refund(ask(500, 'key-a1'))).toEqual({ kind: 'held', replayed: false })
      expect(await refunder().refund(ask(500, 'key-a2'))).toEqual({ kind: 'held', replayed: false })
      expect(await control('approvals')).toEqual([{ intent: INTENT, amount: 500 }])
      // another amount is another action
      expect(await refunder().refund(ask(200, 'key-a3'))).toEqual({ kind: 'held', replayed: false })
      expect(await control('approvals')).toEqual([{ intent: INTENT, amount: 500 }, { intent: INTENT, amount: 200 }])
      // denied: nothing is made, nothing waits
      await control('approve', { deny: true })
      expect(await control('approvals')).toEqual([])
      expect(await made()).toEqual([])
      expect(sent).toEqual([])
      // asked again and approved: the action completes by itself, as the first ask sent it
      expect(await refunder().refund(ask(500, 'key-a4'))).toEqual({ kind: 'held', replayed: false })
      await control('approve', {})
      expect(await made()).toEqual([{ id: expect.stringMatching(/^re_fake/), intent: INTENT, amount: 500, key: 'key-a4', orderId: 'order-1' }])
      expect(await control('approvals')).toEqual([])
      await control('deliver', {})
      expect(sent).toEqual(['charge.refunded 500'])
      // a reset forgets the mode and what waited
      expect(await refunder().refund(ask(100, 'key-a5'))).toEqual({ kind: 'held', replayed: false })
      await control('reset', {})
      expect(await control('approvals')).toEqual([])
    } finally {
      await new Promise((resolve) => hook.close(resolve))
    }
  })

  test('told to, it refuses as a disputed payment, a low balance or a key without the permission, fails, or answers a refund on its way', async () => {
    await hold()
    await control('answer', { refund: 'disputed' })
    expect(await refunder().refund(ask(500, 'key-g'))).toMatchObject({ kind: 'refused', refusal: 'disputed', replayed: false })
    await control('answer', { refund: 'balance' })
    expect(await refunder().refund(ask(500, 'key-h'))).toMatchObject({ kind: 'refused', refusal: 'balance' })
    // a key without the permission is refused before anything runs: nothing is kept for the key
    await control('answer', { refund: 'permission' })
    expect(await refunder().refund(ask(500, 'key-i'))).toMatchObject({ kind: 'refused', refusal: 'permission', replayed: false })
    await control('answer', { refund: 'error' })
    expect(await refunder().refund(ask(500, 'key-j'))).toMatchObject({ kind: 'unknown', replayed: false })
    await control('answer', { refund: 'pending' })
    expect(await refunder().refund(ask(500, 'key-k'))).toEqual({ kind: 'sent', status: 'pending', replayed: false })
    // back to normal: the kept answers are repeated (a refusal, a failure), the one not kept goes through
    await control('answer', { refund: 'ok' })
    expect(await refunder().refund(ask(500, 'key-g'))).toMatchObject({ kind: 'refused', refusal: 'disputed', replayed: true })
    expect(await refunder().refund(ask(500, 'key-j'))).toMatchObject({ kind: 'unknown', replayed: true })
    expect(await refunder().refund(ask(500, 'key-i'))).toEqual({ kind: 'sent', status: 'succeeded', replayed: false })
    expect((await made()).map((one) => one.key)).toEqual(['key-k', 'key-i'])
  })

  test('the same key with another amount is an idempotency error, as Stripe answers a key used for something else', async () => {
    await hold()
    expect(await refunder().refund(ask(500, 'key-l'))).toMatchObject({ kind: 'sent' })
    expect(await refunder().refund(ask(600, 'key-l'))).toMatchObject({ kind: 'refused', refusal: 'busy' })
    expect(await made()).toHaveLength(1)
  })

  test('with events set, each refund made queues a charge.refunded for the payment: the charge\'s total refunded so far, and the order it names', async () => {
    const got: { body: string }[] = []
    const endpoint = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        got.push({ body })
        response.writeHead(200).end('{}')
      })
    })
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve))
    try {
      await control('events', { to: `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/hook`, secret: E2E_WEBHOOK_SECRET, prefix: 'evt_fakeUnitRefund', when: 'held' })
      await hold()
      await refunder().refund(ask(1000, 'key-m'))
      await refunder().refund(ask(1000, 'key-m'))
      await refunder().refund(ask(500, 'key-n'))
      expect(got).toEqual([])
      const { sent } = (await control('deliver', {})) as { sent: FakeEvent[] }
      expect(sent.map((one) => [one.type, one.session, one.status])).toEqual([['charge.refunded', INTENT, 200], ['charge.refunded', INTENT, 200]])
      const charges = got.map((one) => (JSON.parse(one.body) as StripeEvent).data.object as Record<string, unknown>)
      expect(charges.map((charge) => [charge.object, charge.payment_intent, charge.amount, charge.amount_refunded, charge.refunded, charge.metadata])).toEqual([
        ['charge', INTENT, 5000, 1000, false, { order_id: 'order-1' }],
        ['charge', INTENT, 5000, 1500, false, { order_id: 'order-1' }],
      ])
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    }
  })
})
