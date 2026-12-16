// @vitest-environment node
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fingerprinted } from '@/payments/fingerprint'
import { sessionRequest } from '@/payments/session'
import { eventReader, payments, STRIPE_API_VERSION, taxReadiness, type Payments, type StripeEvent } from '@/payments/stripe'
import { E2E_STRIPE_KEY, E2E_WEBHOOK_SECRET } from './e2eEnv'
import { startFakeStripe, type FakeCall, type FakeEvent } from './fakeStripe'

vi.mock('@/db', () => ({ db: null }))

// The real SDK, through src/payments/stripe.ts, against the browser tests' fake: what the e2e run relies on
let server: Server
let base: string
let stripe: Payments

const control = (path: string, body?: unknown) =>
  fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())

beforeAll(async () => {
  server = await startFakeStripe(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  stripe = payments({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!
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
})
