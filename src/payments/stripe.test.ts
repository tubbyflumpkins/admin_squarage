// @vitest-environment node
import { createHmac } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { orderSessionRequest } from './orderSession'
import { sessionRequest } from './session'
import { refusalOf } from './refusal'
import { elementsSessionRequest, linesPart, shippingPart, type ElementsUpdate } from './elementsSession'
import { BadSignature, LinesHashNotKept, PROMOTION_RETRIES, PROMOTION_TIMEOUT_MS, SessionNotOpen, checkoutPayments, orderPayments, STRIPE_API_VERSION, STRIPE_RETRIES, STRIPE_TIMEOUT_MS, TAX_READ_RETRIES, TAX_READ_TIMEOUT_MS, clientOptions, embeddedStandIn, eventReader, payments, paymentsMode, promotionCodes, publishableKey, publishableKeyProblem, refunds, taxReadiness, testSignatureHeader, taxPickupLocation, welcomeCoupon } from './stripe'

// Nothing here reaches Stripe: the SDK is pointed at a server on 127.0.0.1 this file starts (the STRIPE_API_BASE
// hook), which records each request and answers as the create and expire pages document.

const TEST_KEY = 'sk_test_unit'
/** Every client's limits: 10 seconds a request, one more try. */
const LIMITS = { timeout: 10_000, maxNetworkRetries: 1 }
type Seen = { method: string; path: string; version: string | undefined; body: string; idempotencyKey?: string }
let server: Server
let base: string
let seen: Seen[] = []
let answer: (request: Seen) => { status: number; body: unknown; headers?: Record<string, string> }

beforeAll(async () => {
  server = createServer((request: IncomingMessage, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const one = { method: request.method ?? '', path: request.url ?? '', version: request.headers['stripe-version'] as string | undefined, body, idempotencyKey: request.headers['idempotency-key'] as string | undefined }
      seen.push(one)
      const { status, body: reply, headers } = answer(one)
      response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_unit', ...headers })
      response.end(JSON.stringify(reply))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(() => {
  seen = []
  answer = () => ({ status: 500, body: { error: { type: 'api_error', message: 'unexpected' } } })
})

const env = (more: Record<string, string | undefined> = {}) => ({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_API_BASE: base, ...more })
const SECRET_OF = 'cs_test_abc123_secret_unitInvented'
/** A session as Stripe answers it: embedded, so no url, and a client secret. */
const session = (status: string, over: Record<string, unknown> = {}) => ({
  id: 'cs_test_abc123', object: 'checkout.session', status, ui_mode: 'embedded_page', url: null, client_secret: SECRET_OF,
  return_url: 'https://admin.example.com/pay/AbCdEfGhIjKlMnOpQrStUv?note=back', automatic_tax: { enabled: false, status: null }, expires_at: 1_765_800_000,
  metadata: { order_id: 'order-1', request_fingerprint: 'f'.repeat(64) }, ...over,
})
const missing = { status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout.session' } } }
const notExpirable = { status: 400, body: { error: { type: 'invalid_request_error', message: 'Only Checkout Sessions with a status of open can be expired.' } } }

describe('mode and key', () => {
  test('no key: payments are off and there is no client', () => {
    expect(paymentsMode({})).toBe('off')
    expect(paymentsMode({ STRIPE_SECRET_KEY: '' })).toBe('off')
    expect(payments({})).toBeNull()
    expect(payments({ STRIPE_SECRET_KEY: '  ' })).toBeNull()
  })

  test('the mode is the key’s prefix: test for sk_test_ and rk_test_, live for sk_live_ and rk_live_, invalid for anything else', () => {
    expect(paymentsMode({ STRIPE_SECRET_KEY: 'sk_test_x' })).toBe('test')
    expect(paymentsMode({ STRIPE_SECRET_KEY: 'rk_test_x' })).toBe('test')
    expect(paymentsMode({ STRIPE_SECRET_KEY: 'sk_live_x' })).toBe('live')
    expect(paymentsMode({ STRIPE_SECRET_KEY: 'rk_live_x' })).toBe('live')
    for (const key of ['pk_test_x', 'pk_live_x', 'whatever', 'sk_x', 'SK_TEST_x', 'whsec_x']) {
      expect(paymentsMode({ STRIPE_SECRET_KEY: key })).toBe('invalid')
      expect(paymentsMode({ STRIPE_SECRET_KEY: key, VERCEL_ENV: 'production', NODE_ENV: 'production' })).toBe('invalid')
    }
  })

  test("the pickup tax location: STRIPE_TAX_PICKUP_LOCATION, trimmed, only when it looks like a tax location's id", () => {
    const place = 'taxloc_' + 'unitInventedStudio'
    expect(taxPickupLocation({ STRIPE_TAX_PICKUP_LOCATION: place })).toBe(place)
    expect(taxPickupLocation({ STRIPE_TAX_PICKUP_LOCATION: `  ${place}\n` })).toBe(place)
    for (const value of [undefined, '', '   ', 'taxloc_', 'loc_123', 'TAXLOC_abc', 'taxloc_has space', 'txr_abc', `x${place}`]) {
      expect(taxPickupLocation({ STRIPE_TAX_PICKUP_LOCATION: value })).toBeNull()
    }
  })

  test('a key that does not look like one is off everywhere: no client, in production too', () => {
    for (const key of ['pk_test_x', 'pk_live_x', 'whatever']) {
      expect(payments({ STRIPE_SECRET_KEY: key })).toBeNull()
      expect(payments({ STRIPE_SECRET_KEY: key, VERCEL_ENV: 'production', NODE_ENV: 'production' })).toBeNull()
    }
  })

  test('outside production a key that is not a test key throws before any call', async () => {
    for (const key of ['sk_live_x', 'rk_live_x']) {
      for (const VERCEL_ENV of [undefined, 'preview', 'development']) {
        expect(() => clientOptions({ STRIPE_SECRET_KEY: key, VERCEL_ENV })).toThrow('Only a Stripe test key is used outside production.')
        const client = payments({ STRIPE_SECRET_KEY: key, VERCEL_ENV, STRIPE_API_BASE: base })!
        await expect(client.createSession(sessionRequest(order, settings, at))).rejects.toThrow('Only a Stripe test key')
        await expect(client.expireSession('cs_test_abc123')).rejects.toThrow('Only a Stripe test key')
      }
    }
    expect(seen).toEqual([])
  })

  // The final review's I1: `vercel env pull` (or the `vercel link` trap) writes Production's file, live keys and all
  test('production is VERCEL_ENV and NODE_ENV both: a settings file pulled from Production, run under `next dev` or by a script, is not production, so its live key throws before any call', async () => {
    for (const key of ['sk_live_x', 'rk_live_x']) {
      for (const NODE_ENV of [undefined, 'development', 'test']) {
        expect(() => clientOptions({ STRIPE_SECRET_KEY: key, VERCEL_ENV: 'production', NODE_ENV })).toThrow('Only a Stripe test key is used outside production.')
        await expect(payments({ STRIPE_SECRET_KEY: key, VERCEL_ENV: 'production', NODE_ENV, STRIPE_API_BASE: base })!.expireSession('cs_test_abc123')).rejects.toThrow('Only a Stripe test key')
      }
      expect(() => clientOptions({ STRIPE_SECRET_KEY: key, NODE_ENV: 'production' })).toThrow('Only a Stripe test key is used outside production.')
    }
    expect(seen).toEqual([])
    // a test key there is a test key outside production, as on any laptop: the tests' fake is honoured
    expect(clientOptions({ STRIPE_SECRET_KEY: TEST_KEY, VERCEL_ENV: 'production', NODE_ENV: 'development', STRIPE_API_BASE: 'http://127.0.0.1:4242' }).options).toMatchObject({ host: '127.0.0.1', port: 4242 })
  })

  // The final review's M6: a test key on Production would send real customers' details to the sandbox and take no money
  test('in production a key that is not a live key throws before any call, as Shippo\'s guard does', async () => {
    const production = { VERCEL_ENV: 'production', NODE_ENV: 'production' }
    for (const key of [TEST_KEY, 'sk_test_x', 'rk_test_x']) {
      expect(() => clientOptions({ STRIPE_SECRET_KEY: key, ...production })).toThrow('Only a live Stripe key is used in production.')
      const client = payments({ STRIPE_SECRET_KEY: key, ...production, STRIPE_API_BASE: base })!
      await expect(client.createSession(sessionRequest(order, settings, at))).rejects.toThrow('Only a live Stripe key is used in production.')
      await expect(client.expireSession('cs_test_abc123')).rejects.toThrow('Only a live Stripe key is used in production.')
    }
    // anything else that is not a live key, asked of clientOptions directly (payments() is off for it already)
    for (const key of ['', 'pk_live_x', 'whatever']) expect(() => clientOptions({ STRIPE_SECRET_KEY: key, ...production })).toThrow('Only a live Stripe key is used in production.')
    expect(seen).toEqual([])
    // the words never hold the key
    try {
      clientOptions({ STRIPE_SECRET_KEY: `${TEST_KEY}Unsaid`, ...production })
      throw new Error('not refused')
    } catch (error) {
      expect(String(error)).toBe('Error: Only a live Stripe key is used in production.')
    }
  })

  test('in production a live key is taken, and the API version is pinned', () => {
    expect(clientOptions({ STRIPE_SECRET_KEY: 'sk_live_x', VERCEL_ENV: 'production', NODE_ENV: 'production' })).toEqual({ key: 'sk_live_x', options: { apiVersion: STRIPE_API_VERSION, ...LIMITS } })
    expect(clientOptions({ STRIPE_SECRET_KEY: 'rk_live_x', VERCEL_ENV: 'production', NODE_ENV: 'production' }).key).toBe('rk_live_x')
    expect(clientOptions({ STRIPE_SECRET_KEY: TEST_KEY })).toEqual({ key: TEST_KEY, options: { apiVersion: STRIPE_API_VERSION, ...LIMITS } })
    expect(STRIPE_API_VERSION).toBe('2026-11-18.endive')
  })
})

describe('STRIPE_API_BASE, the browser tests’ stand-in', () => {
  test('with a test key outside production, an http://127.0.0.1:<port> address points the SDK there', () => {
    expect(clientOptions({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_API_BASE: 'http://127.0.0.1:4242' }).options).toEqual({
      apiVersion: STRIPE_API_VERSION,
      ...LIMITS,
      host: '127.0.0.1',
      port: 4242,
      protocol: 'http',
    })
    expect(clientOptions({ STRIPE_SECRET_KEY: 'rk_test_x', STRIPE_API_BASE: 'http://127.0.0.1:4242/', VERCEL_ENV: 'preview' }).options).toMatchObject({ host: '127.0.0.1' })
  })

  test('ignored in production, with a live key, and for any other address', () => {
    const ignored = (more: Record<string, string>) => expect(clientOptions({ STRIPE_SECRET_KEY: TEST_KEY, ...more }).options).toEqual({ apiVersion: STRIPE_API_VERSION, ...LIMITS })
    // (a test key in production is refused whole, above: the base address is never reached)
    expect(() => clientOptions({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_API_BASE: 'http://127.0.0.1:4242', VERCEL_ENV: 'production', NODE_ENV: 'production' })).toThrow('Only a live Stripe key')
    expect(clientOptions({ STRIPE_SECRET_KEY: 'sk_live_x', VERCEL_ENV: 'production', NODE_ENV: 'production', STRIPE_API_BASE: 'http://127.0.0.1:4242' }).options).toEqual({ apiVersion: STRIPE_API_VERSION, ...LIMITS })
    for (const STRIPE_API_BASE of ['', 'https://127.0.0.1:4242', 'http://localhost:4242', 'http://evil.example:80', 'http://127.0.0.1', 'http://127.0.0.1:4242/v1', 'http://127.0.0.1:99999', 'http://user@127.0.0.1:4242']) {
      ignored({ STRIPE_API_BASE })
    }
  })
})

const order = { id: 'order-1', customerEmail: '', delivery: 'pickup' as const, shippingCents: 0, taxCents: 0, items: [{ title: 'Stool', quantity: 1, unitCents: 9_000 }] }
const settings = { tax: false }
const at = { baseUrl: 'https://admin.example.com', token: 'AbCdEfGhIjKlMnOpQrStUv', now: new Date('2026-12-14T18:00:00Z') }

describe('createSession', () => {
  test('posts the embedded request at the pinned version and hands back the id and the client secret', async () => {
    answer = () => ({ status: 200, body: session('open') })
    const made = await payments(env())!.createSession(sessionRequest(order, settings, at))
    expect(made).toEqual({ id: 'cs_test_abc123', clientSecret: SECRET_OF })
    const [post] = seen
    expect(post).toMatchObject({ method: 'POST', path: '/v1/checkout/sessions', version: STRIPE_API_VERSION })
    const form = new URLSearchParams(post.body)
    expect(form.get('mode')).toBe('payment')
    expect(form.get('ui_mode')).toBe('embedded_page')
    expect(form.get('return_url')).toBe('https://admin.example.com/pay/AbCdEfGhIjKlMnOpQrStUv?note=back')
    expect(form.has('success_url')).toBe(false)
    expect(form.has('cancel_url')).toBe(false)
    expect(form.has('redirect_on_completion')).toBe(false)
    expect(form.get('branding_settings[background_color]')).toBe('#fffaf4')
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('9000')
    // No list of payment methods: the account's settings decide
    expect([...form.keys()].filter((key) => /payment_method_(types|configuration|options)/.test(key))).toEqual([])
    expect(form.get('metadata[order_id]')).toBe('order-1')
    expect(form.get('payment_intent_data[metadata][order_id]')).toBe('order-1')
    // Adaptive Pricing off, as Stripe reads it on the wire: the Dashboard's switch never decides the currency
    expect(form.get('adaptive_pricing[enabled]')).toBe('false')
  })

  test('a session with no client secret is an error, not a form that cannot mount', async () => {
    answer = () => ({ status: 200, body: session('open', { client_secret: null }) })
    await expect(payments(env())!.createSession(sessionRequest(order, settings, at))).rejects.toThrow('no client secret')
    // Let go at once, not left open for 23 hours
    expect(seen.map((r) => [r.method, r.path])).toEqual([['POST', '/v1/checkout/sessions'], ['POST', '/v1/checkout/sessions/cs_test_abc123/expire']])
  })
})

describe("an office order's session on the website's page: what Stripe made is handed back with it", () => {
  const made = (over: Record<string, unknown> = {}) =>
    session('open', {
      ui_mode: 'elements', amount_subtotal: 9_000, amount_total: 11_500, total_details: { amount_discount: 0, amount_shipping: 2_500, amount_tax: 0 },
      shipping_options: [{ shipping_amount: 2_500, shipping_rate: 'shr_unit1' }], shipping_cost: { amount_subtotal: 2_500, amount_tax: 0, amount_total: 2_500, shipping_rate: 'shr_unit1' }, ...over,
    })
  const request = () => orderSessionRequest({ ...order, delivery: 'pickup', shippingCents: 2_500, taxCents: 0 }, { tax: false, pickupLocation: null }, { siteUrl: 'https://www.squarage.test', statusToken: 'S'.repeat(32), now: at.now })

  test("the amounts of the create answer: the subtotal, the delivery charge, the total, the option and the one selected", async () => {
    answer = () => ({ status: 200, body: made() })
    expect(await orderPayments(env())!.createSession(request())).toEqual({
      id: 'cs_test_abc123',
      clientSecret: SECRET_OF,
      amounts: { subtotalCents: 9_000, discountCents: 0, shippingCents: 2_500, taxCents: 0, totalCents: 11_500, rates: [{ id: 'shr_unit1', amountCents: 2_500 }], selectedRateId: 'shr_unit1' },
    })
    const form = new URLSearchParams(seen[0].body)
    expect(form.get('ui_mode')).toBe('elements')
    expect(form.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]')).toBe('2500')
  })

  test('an option Stripe did not put on the total is told as it is: no charge, none selected', async () => {
    answer = () => ({ status: 200, body: made({ amount_total: 9_000, total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 }, shipping_cost: null }) })
    const { amounts } = await orderPayments(env())!.createSession(request())
    expect(amounts).toMatchObject({ shippingCents: 0, totalCents: 9_000, selectedRateId: null })
  })

  test('an answer with no totals, or an option with no id, has no amounts to trust: null, never a guess', async () => {
    for (const over of [{ amount_total: null }, { amount_subtotal: undefined }, { shipping_options: [{ shipping_amount: 2_500, shipping_rate: null }] }]) {
      answer = () => ({ status: 200, body: made(over) })
      expect((await orderPayments(env())!.createSession(request())).amounts).toBeNull()
    }
  })

  test("the pay page's own session is handed back as before: its id and client secret, nothing more", async () => {
    answer = () => ({ status: 200, body: made({ ui_mode: 'embedded_page' }) })
    expect(await payments(env())!.createSession(sessionRequest(order, settings, at))).toEqual({ id: 'cs_test_abc123', clientSecret: SECRET_OF })
  })
})

describe('readSession', () => {
  test('reads the session (GET) and hands back what the reuse rule needs', async () => {
    answer = () => ({ status: 200, body: session('open', { automatic_tax: { enabled: true, status: 'requires_location_inputs' } }) })
    expect(await payments(env())!.readSession('cs_test_abc123')).toEqual({
      status: 'open', clientSecret: SECRET_OF, returnUrl: 'https://admin.example.com/pay/AbCdEfGhIjKlMnOpQrStUv?note=back', automaticTax: true, expiresAt: 1_765_800_000, fingerprint: 'f'.repeat(64),
    })
    expect(seen.map((r) => [r.method, r.path, r.version])).toEqual([['GET', '/v1/checkout/sessions/cs_test_abc123', STRIPE_API_VERSION]])
  })

  test('complete and expired say so; a hosted session (an old one) has no client secret to reuse', async () => {
    answer = () => ({ status: 200, body: session('complete') })
    expect((await payments(env())!.readSession('cs_test_abc123')).status).toBe('complete')
    answer = () => ({ status: 200, body: session('open', { ui_mode: 'hosted_page', client_secret: null, url: 'https://checkout.stripe.com/c/pay/cs_test_abc123' }) })
    expect(await payments(env())!.readSession('cs_test_abc123')).toMatchObject({ status: 'open', clientSecret: null })
    // A session made before fingerprints: none
    answer = () => ({ status: 200, body: session('open', { metadata: { order_id: 'order-1' } }) })
    expect((await payments(env())!.readSession('cs_test_abc123')).fingerprint).toBeNull()
  })

  test('one Stripe has never heard of is gone; Stripe failing throws; anything but a session id is refused before a request', async () => {
    answer = () => missing
    expect(await payments(env())!.readSession('cs_test_nope')).toEqual({ status: 'gone', clientSecret: null, returnUrl: null, automaticTax: false, expiresAt: null, fingerprint: null })
    answer = () => ({ status: 401, body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } } })
    await expect(payments(env())!.readSession('cs_test_abc123')).rejects.toThrow()
    seen = []
    await expect(payments(env())!.readSession('cs_test_a/../../v1/x')).rejects.toThrow('Not a Checkout Session id.')
    expect(seen).toEqual([])
  })
})

describe('the publishable key', () => {
  const PK_TEST = 'pk_test_' + 'unitInventedPublishable'
  const PK_LIVE = 'pk_live_' + 'unitInventedPublishable'

  test('right when set, shaped as one, and of the secret key\'s mode; it is then the key the page mounts the form with', () => {
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ` ${PK_TEST} ` })).toBeNull()
    expect(publishableKey({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ` ${PK_TEST} ` })).toBe(PK_TEST)
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'rk_live_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: PK_LIVE })).toBeNull()
  })

  test('missing when unset or blank; mismatch for the other mode or anything not a publishable key; no key there is null', () => {
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_test_x' })).toBe('missing')
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: '  ' })).toBe('missing')
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: PK_LIVE })).toBe('mismatch')
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_live_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: PK_TEST })).toBe('mismatch')
    for (const wrong of ['sk_test_x', 'pk_test_', 'pk_test_a b', 'whatever']) {
      expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: wrong }), wrong).toBe('mismatch')
      expect(publishableKey({ STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: wrong })).toBeNull()
    }
    expect(publishableKeyProblem({})).toBeNull()
    expect(publishableKeyProblem({ STRIPE_SECRET_KEY: 'nonsense' })).toBeNull()
    expect(publishableKey({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: PK_TEST })).toBeNull()
  })
})

describe("the browser tests' stand-in", () => {
  test('on only where STRIPE_API_BASE is honoured: a test key, a 127.0.0.1 address, outside production', () => {
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_API_BASE: 'http://127.0.0.1:3102' })).toBe(true)
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_test_x' })).toBe(false)
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_API_BASE: 'http://localhost:3102' })).toBe(false)
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_API_BASE: 'https://api.stripe.com' })).toBe(false)
  })

  test('never with a live key, and never on Vercel Production, whatever else is set', () => {
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_API_BASE: 'http://127.0.0.1:3102' })).toBe(false)
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'rk_live_x', STRIPE_API_BASE: 'http://127.0.0.1:3102' })).toBe(false)
    expect(embeddedStandIn({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_API_BASE: 'http://127.0.0.1:3102', VERCEL_ENV: 'production', NODE_ENV: 'production' })).toBe(false)
    expect(embeddedStandIn({ STRIPE_API_BASE: 'http://127.0.0.1:3102' })).toBe(false)
  })

  test('it follows clientOptions exactly: VERCEL_ENV alone is not production (isProduction), so there the fake is honoured and the stand-in is on', () => {
    const laptop = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_API_BASE: 'http://127.0.0.1:3102', VERCEL_ENV: 'production', NODE_ENV: 'development' }
    expect(embeddedStandIn(laptop)).toBe(true)
    expect(clientOptions(laptop).options).toMatchObject({ port: 3102 })
  })
})

describe('a session Stripe refuses', () => {
  test('the refusal is told by its kind, code, param and HTTP status, never by Stripe\'s message', async () => {
    answer = () => ({ status: 400, body: { error: { type: 'invalid_request_error', code: 'parameter_invalid_empty', param: 'customer_email', message: 'You passed an empty string for customer_email: someone@example.com' } } })
    const error = await payments(env())!.createSession(sessionRequest(order, settings, at)).catch((thrown: unknown) => thrown)
    const said = refusalOf(error)
    expect(said).toBe('StripeInvalidRequestError (type invalid_request_error, code parameter_invalid_empty, param customer_email, HTTP 400)')
    expect(said).not.toContain('someone@example.com')
    expect(said).not.toContain('empty string')
  })

  test('the real refusal of the proof (automatic tax with no head office): no code, no param', async () => {
    answer = () => ({ status: 400, body: { error: { type: 'invalid_request_error', message: 'You must have a valid head office address to enable automatic tax calculation in test mode.' } } })
    const error = await payments(env())!.createSession(sessionRequest(order, settings, at)).catch((thrown: unknown) => thrown)
    expect(refusalOf(error)).toBe('StripeInvalidRequestError (type invalid_request_error, HTTP 400)')
  })
})

describe('taxReadiness', () => {
  const taxSettings = (status: string) => ({ status: 200, body: { object: 'tax.settings', status, head_office: null, livemode: false, defaults: { tax_code: 'txcd_10000000' }, status_details: {} } })
  const registrations = (n: number) => ({
    status: 200,
    body: { object: 'list', url: '/v1/tax/registrations', has_more: false, data: Array.from({ length: n }, (_, i) => ({ id: `taxreg_unit${i}`, object: 'tax.registration', country: 'US', status: 'active' })) },
  })
  const stripeTax = (status: string, active: number) => (request: Seen) => (request.path.startsWith('/v1/tax/settings') ? taxSettings(status) : registrations(active))

  test('reads the tax settings and the active registrations, at the pinned version', async () => {
    answer = stripeTax('active', 1)
    expect(await taxReadiness(env())).toBe('ready')
    expect(seen.map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /v1/tax/registrations?status=active&limit=1', 'GET /v1/tax/settings'])
    for (const request of seen) expect(request.version).toBe(STRIPE_API_VERSION)
  })

  test('settings not active: not set up, whatever the registrations; active with none: no registration', async () => {
    answer = stripeTax('pending', 0)
    expect(await taxReadiness(env())).toBe('not_set_up')
    answer = stripeTax('pending', 1)
    expect(await taxReadiness(env())).toBe('not_set_up')
    answer = stripeTax('active', 0)
    expect(await taxReadiness(env())).toBe('no_registration')
  })

  test('a read that fails is its own answer, never a throw', async () => {
    answer = () => ({ status: 500, body: { error: { type: 'api_error', message: 'down' } } })
    expect(await taxReadiness(env())).toBe('unknown')
    answer = (request) => (request.path.startsWith('/v1/tax/settings') ? taxSettings('active') : { status: 403, body: { error: { type: 'invalid_request_error', message: 'restricted key' } } })
    expect(await taxReadiness(env())).toBe('unknown')
    // A live key outside production: the key guard throws before any call, and that is unknown too
    seen = []
    expect(await taxReadiness({ STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_API_BASE: base })).toBe('unknown')
    expect(seen).toEqual([])
  })

  test('the two reads wait 3 seconds each and are not tried again: a silent Stripe holds Settings about 3 seconds', async () => {
    expect([TAX_READ_TIMEOUT_MS, TAX_READ_RETRIES]).toEqual([3_000, 0])
    // A server that never answers: each read times out once, with no second try
    const silent = createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    let tries = 0
    silent.on('request', () => (tries += 1))
    try {
      const started = Date.now()
      expect(await taxReadiness(env({ STRIPE_API_BASE: `http://127.0.0.1:${(silent.address() as AddressInfo).port}` }))).toBe('unknown')
      const took = Date.now() - started
      expect(took).toBeGreaterThanOrEqual(2_900)
      expect(took).toBeLessThan(STRIPE_TIMEOUT_MS)
      expect(tries).toBe(2)
    } finally {
      silent.closeAllConnections()
      await new Promise<void>((resolve) => silent.close(() => resolve()))
    }
  }, 15_000)

  test('no key, or one that is not a key: nothing to read (null)', async () => {
    expect(await taxReadiness({})).toBeNull()
    expect(await taxReadiness({ STRIPE_SECRET_KEY: 'pk_test_x' })).toBeNull()
    expect(seen).toEqual([])
  })
})

describe('expireSession', () => {
  test('an open session is expired', async () => {
    answer = () => ({ status: 200, body: session('expired') })
    expect(await payments(env())!.expireSession('cs_test_abc123')).toBe('expired')
    expect(seen.map((r) => [r.method, r.path])).toEqual([['POST', '/v1/checkout/sessions/cs_test_abc123/expire']])
  })

  test('one Stripe will not expire is looked up: complete says so, already expired is expired', async () => {
    for (const [status, outcome] of [['complete', 'complete'], ['expired', 'expired']] as const) {
      seen = []
      answer = (r) => (r.method === 'POST' ? notExpirable : { status: 200, body: session(status) })
      expect(await payments(env())!.expireSession('cs_test_abc123')).toBe(outcome)
      expect(seen.map((r) => [r.method, r.path])).toEqual([
        ['POST', '/v1/checkout/sessions/cs_test_abc123/expire'],
        ['GET', '/v1/checkout/sessions/cs_test_abc123'],
      ])
    }
  })

  test('a session Stripe has never heard of is gone', async () => {
    answer = () => missing
    expect(await payments(env())!.expireSession('cs_test_nope')).toBe('gone')
  })

  test('still open after refusing, or Stripe failing: it throws, so the change waits', async () => {
    answer = (r) => (r.method === 'POST' ? notExpirable : { status: 200, body: session('open') })
    await expect(payments(env())!.expireSession('cs_test_abc123')).rejects.toThrow()
    answer = () => ({ status: 401, body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } } })
    await expect(payments(env())!.expireSession('cs_test_abc123')).rejects.toThrow()
  })

  test('anything but a Checkout Session id is refused before a request', async () => {
    for (const id of ['cs_test_a/../../v1/x', 'pi_123', '', 'cs_test_a?x=1', `cs_${'a'.repeat(256)}`]) {
      await expect(payments(env())!.expireSession(id)).rejects.toThrow('Not a Checkout Session id.')
    }
    expect(seen).toEqual([])
  })
})

describe('a Stripe that does not answer', () => {
  test('the client waits 10 seconds a request and tries once more, not the SDK\'s 80 seconds and twice more', () => {
    expect([STRIPE_TIMEOUT_MS, STRIPE_RETRIES]).toEqual([10_000, 1])
    expect(clientOptions(env()).options).toMatchObject(LIMITS)
  })

  test('a request that ends with no answer (as a timed-out one does) throws after one more try, from create and expire alike', async () => {
    // A server that drops every connection: the SDK's StripeConnectionError, the error its timeout gives too
    const dropping = createServer((request) => request.socket.destroy())
    await new Promise<void>((resolve) => dropping.listen(0, '127.0.0.1', resolve))
    let tries = 0
    dropping.on('request', () => (tries += 1))
    const there = env({ STRIPE_API_BASE: `http://127.0.0.1:${(dropping.address() as AddressInfo).port}` })
    try {
      await expect(payments(there)!.expireSession('cs_test_abc123')).rejects.toMatchObject({ type: 'StripeConnectionError' })
      expect(tries).toBe(1 + STRIPE_RETRIES)
      await expect(payments(there)!.createSession(sessionRequest(order, settings, at))).rejects.toMatchObject({ type: 'StripeConnectionError' })
    } finally {
      await new Promise<void>((resolve) => dropping.close(() => resolve()))
    }
  }, 15_000)
})

describe('eventReader', () => {
  const SECRET = 'whsec_unit_secret'
  const event = { id: 'evt_123456', object: 'event', type: 'checkout.session.completed', created: 1_765_000_000, livemode: false, data: { object: { id: 'cs_test_abc123' } } }
  const body = JSON.stringify(event)
  // Stripe's scheme (docs.stripe.com/webhooks, "verify manually"): t=<seconds>,v1=<HMAC-SHA256 of "t.body">
  const sign = (payload: string, secret = SECRET, at = Math.floor(Date.now() / 1000)) =>
    `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${payload}`).digest('hex')}`
  const reader = () => eventReader({ STRIPE_WEBHOOK_SECRET: SECRET })!

  test('a signed event is read, from the signing secret alone: no API key is needed', () => {
    expect(reader().read(body, sign(body))).toEqual({ id: 'evt_123456', type: 'checkout.session.completed', created: 1_765_000_000, livemode: false, apiVersion: null, data: { object: { id: 'cs_test_abc123' } } })
    expect(eventReader({ STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: 'sk_live_x' })!.read(body, sign(body)).id).toBe('evt_123456')
  })

  test('the API version an event was rendered at is handed on (api_version), or null when it names none', () => {
    for (const [sent, read] of [['2026-11-18.endive', '2026-11-18.endive'], ['2020-08-27', '2020-08-27'], [null, null], ['', null], [7, null]] as const) {
      const versioned = JSON.stringify({ ...event, api_version: sent })
      expect(reader().read(versioned, sign(versioned)).apiVersion, JSON.stringify(sent)).toBe(read)
    }
  })

  test('a live event says so', () => {
    const live = JSON.stringify({ ...event, livemode: true })
    expect(reader().read(live, sign(live)).livemode).toBe(true)
  })

  test("the SDK's own test signature is one it reads, now and at a time given", () => {
    expect(reader().read(body, testSignatureHeader(body, SECRET)).id).toBe('evt_123456')
    const at = Math.floor(Date.now() / 1000) - 10
    expect(testSignatureHeader(body, SECRET, at)).toBe(sign(body, SECRET, at))
  })

  test.each([
    ['another secret', () => [body, sign(body, 'whsec_other')]],
    ['a changed body', () => [body.replace('evt_123456', 'evt_654321'), sign(body)]],
    ['an old signature (past the 300 seconds the SDK allows)', () => [body, sign(body, SECRET, Math.floor(Date.now() / 1000) - 301)]],
    ['no signature', () => [body, '']],
    ['nonsense', () => [body, 'not a signature']],
  ])('refused as BadSignature: %s', (_, make) => {
    const [payload, header] = make()
    expect(() => reader().read(payload, header)).toThrow(BadSignature)
  })

  test('signed, but not an event: BadSignature too', () => {
    const notEvents = ['not json', JSON.stringify({ object: 'event' }), JSON.stringify({ id: 'evt_1', type: 'x', created: 1, livemode: false }), JSON.stringify({ ...event, livemode: 'no' })]
    for (const payload of notEvents) expect(() => reader().read(payload, sign(payload))).toThrow(BadSignature)
  })

  test('with no signing secret there is no reader', () => {
    expect(eventReader({})).toBeNull()
    expect(eventReader({ STRIPE_WEBHOOK_SECRET: '  ', STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull()
  })

  test('payments() no longer reads events: there is one way, eventReader', () => {
    expect(Object.keys(payments({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET })!).sort()).toEqual(['createSession', 'expireSession', 'readSession'])
  })
})

describe("the website checkout's Stripe (own-page sessions)", () => {
  const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'
  const PIN = [{ variantId: 'variant-1', productId: 'product-1', title: 'Pin', variantTitle: 'Default Title', quantity: 2, unitCents: 500 }]
  const request = elementsSessionRequest(
    { kind: 'cart', checkoutId: 'checkout-1', orderId: 'order-1', statusToken: TOKEN, delivery: 'ship', lines: PIN, expiresAt: new Date('2026-12-16T14:00:00Z') },
    { tax: true, pickupLocation: null },
    { siteUrl: 'https://www.example.com' },
  )
  const to = { name: 'Unit Person', address: { line1: '1 Unit St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' as const } }
  const offers = [{ kind: 'local_delivery' as const, label: 'Local delivery', amountCents: 4_500 }, { kind: 'carrier' as const, label: 'Ground', amountCents: 6_200 }]
  const SECRET = 'cs_test_abc123_secret_unitElements'
  const elements = (status: string, over: Record<string, unknown> = {}) => ({
    id: 'cs_test_abc123', object: 'checkout.session', status, ui_mode: 'elements', url: null, client_secret: SECRET, expires_at: 1_765_800_000,
    metadata: { order_id: 'order-1', checkout_id: 'checkout-1', request_fingerprint: 'e'.repeat(64) }, shipping_cost: null, ...over,
  })
  const updated = {
    amount_subtotal: 1_000, amount_total: 6_064, total_details: { amount_discount: 0, amount_shipping: 4_500, amount_tax: 564 },
    shipping_options: [{ shipping_amount: 4_500, shipping_rate: 'shr_one' }, { shipping_amount: 6_200, shipping_rate: 'shr_two' }],
    shipping_cost: { amount_subtotal: 4_500, amount_tax: 0, amount_total: 4_500, shipping_rate: 'shr_one' },
  }

  /** Stripe's answer to an update of the lines, as Stripe merges metadata: what the session held, and the hash it was sent. */
  const kept = (hash: string, over: Record<string, unknown> = {}) => elements('open', { ...updated, metadata: { order_id: 'order-1', checkout_id: 'checkout-1', request_fingerprint: 'e'.repeat(64), lines_hash: hash }, ...over })

  test('no key, or one that is not a key: there is none', () => {
    expect(checkoutPayments({})).toBeNull()
    expect(checkoutPayments({ STRIPE_SECRET_KEY: 'pk_test_x' })).toBeNull()
  })

  test('createSession posts the own-page request at the pinned version: no payment method list, no receipt email, no shipping option', async () => {
    answer = () => ({ status: 200, body: elements('open') })
    expect(await checkoutPayments(env())!.createSession(request)).toEqual({ id: 'cs_test_abc123', clientSecret: SECRET })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/checkout/sessions', version: STRIPE_API_VERSION })
    const form = Object.fromEntries(new URLSearchParams(seen[0].body))
    expect(form).toMatchObject({
      mode: 'payment', ui_mode: 'elements', 'permissions[update_shipping_details]': 'server_only', 'shipping_address_collection[allowed_countries][0]': 'US',
      'excluded_payment_method_types[0]': 'us_bank_account', 'wallet_options[link][display]': 'never', 'automatic_tax[enabled]': 'true', 'adaptive_pricing[enabled]': 'false',
      return_url: `https://www.example.com/checkout/done?t=${TOKEN}`, client_reference_id: 'order-1',
      'metadata[order_id]': 'order-1', 'metadata[checkout_id]': 'checkout-1', 'metadata[lines_hash]': request.metadata.lines_hash, 'payment_intent_data[metadata][order_id]': 'order-1', 'payment_intent_data[metadata][checkout_id]': 'checkout-1',
      'line_items[0][price_data][unit_amount]': '500', 'line_items[0][quantity]': '2', 'line_items[0][price_data][product_data][tax_code]': 'txcd_99999999',
    })
    const keys = Object.keys(form)
    expect(keys.filter((key) => key.startsWith('payment_method_types') || key.startsWith('shipping_options') || key.includes('receipt_email') || key.startsWith('customer_email'))).toEqual([])
  })

  test('a session made with no client secret is let go and is an error', async () => {
    answer = (one) => ({ status: 200, body: one.path.endsWith('/expire') ? elements('expired') : elements('open', { client_secret: null }) })
    await expect(checkoutPayments(env())!.createSession(request)).rejects.toThrow('no client secret')
    expect(seen.map((one) => one.path)).toEqual(['/v1/checkout/sessions', '/v1/checkout/sessions/cs_test_abc123/expire'])
  })

  test('readSession hands back what the reuse rule needs; an embedded session has no client secret here; one unknown is gone', async () => {
    answer = () => ({ status: 200, body: elements('open', { shipping_cost: { shipping_rate: 'shr_one' } }) })
    expect(await checkoutPayments(env())!.readSession('cs_test_abc123')).toEqual({ status: 'open', clientSecret: SECRET, fingerprint: 'e'.repeat(64), linesHash: null, selectedRateId: 'shr_one', subtotalCents: null, hasShipTo: false, rateIds: [] })
    // The hash of its lines, from its metadata (a session made before the hash was written has none); anything that is not a hash is none
    answer = () => ({ status: 200, body: elements('open', { metadata: { order_id: 'order-1', checkout_id: 'checkout-1', request_fingerprint: 'e'.repeat(64), lines_hash: 'a'.repeat(64) } }) })
    expect(await checkoutPayments(env())!.readSession('cs_test_abc123')).toMatchObject({ fingerprint: 'e'.repeat(64), linesHash: 'a'.repeat(64) })
    answer = () => ({ status: 200, body: elements('open', { metadata: { lines_hash: 'not a hash' } }) })
    expect((await checkoutPayments(env())!.readSession('cs_test_abc123')).linesHash).toBeNull()
    // The session's subtotal, whether an address is on it, and its rate ids in order: what a row is checked against
    answer = () => ({ status: 200, body: elements('open', { ...updated, collected_information: { shipping_details: { name: 'N', address: {} } } }) })
    expect(await checkoutPayments(env())!.readSession('cs_test_abc123')).toMatchObject({ subtotalCents: 1_000, hasShipTo: true, rateIds: ['shr_one', 'shr_two'] })
    answer = () => ({ status: 200, body: elements('complete', { ui_mode: 'embedded_page' }) })
    expect(await checkoutPayments(env())!.readSession('cs_test_abc123')).toMatchObject({ status: 'complete', clientSecret: null, selectedRateId: null })
    answer = () => missing
    expect((await checkoutPayments(env())!.readSession('cs_test_abc123')).status).toBe('gone')
    await expect(checkoutPayments(env())!.readSession('not-a-session')).rejects.toThrow('Not a Checkout Session id')
  })

  test('updateSession sends the address and the offers in ONE call and answers Stripe\'s numbers and the rate ids in order', async () => {
    answer = () => ({ status: 200, body: elements('open', updated) })
    const result = await checkoutPayments(env())!.updateSession('cs_test_abc123', shippingPart(to, offers, { tax: true }))
    expect(result).toEqual({ subtotalCents: 1_000, discountCents: 0, shippingCents: 4_500, taxCents: 564, totalCents: 6_064, rates: [{ id: 'shr_one', amountCents: 4_500 }, { id: 'shr_two', amountCents: 6_200 }], selectedRateId: 'shr_one' })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/checkout/sessions/cs_test_abc123', version: STRIPE_API_VERSION })
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toMatchObject({
      'collected_information[shipping_details][name]': 'Unit Person',
      'collected_information[shipping_details][address][line1]': '1 Unit St',
      'collected_information[shipping_details][address][state]': 'TX',
      'collected_information[shipping_details][address][postal_code]': '78701',
      'collected_information[shipping_details][address][country]': 'US',
      'shipping_options[0][shipping_rate_data][display_name]': 'Local delivery',
      'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '4500',
      'shipping_options[0][shipping_rate_data][tax_code]': 'txcd_92010000',
      'shipping_options[1][shipping_rate_data][display_name]': 'Ground',
    })
  })

  test('an update of the lines posts them with their hash in the session\'s metadata, in ONE call (metadata[lines_hash], merged by Stripe into what the session holds)', async () => {
    const part = linesPart(PIN, 'ship', { tax: true, pickupLocation: null })
    answer = () => ({ status: 200, body: kept(part.metadata.lines_hash) })
    await checkoutPayments(env())!.updateSession('cs_test_abc123', part)
    expect(seen).toHaveLength(1)
    const form = Object.fromEntries(new URLSearchParams(seen[0].body))
    expect(form).toMatchObject({ 'line_items[0][price_data][unit_amount]': '500', 'line_items[0][quantity]': '2', 'metadata[lines_hash]': part.metadata.lines_hash })
    // Only the hash: no other metadata key is posted, so none is overwritten or unset
    expect(Object.keys(form).filter((key) => key.startsWith('metadata'))).toEqual(['metadata[lines_hash]'])
    // With an address: all of it in the same call
    seen.length = 0
    await checkoutPayments(env())!.updateSession('cs_test_abc123', { ...part, ...shippingPart(to, offers, { tax: true }) })
    expect(seen).toHaveLength(1)
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toMatchObject({ 'metadata[lines_hash]': part.metadata.lines_hash, 'line_items[0][quantity]': '2', 'collected_information[shipping_details][address][state]': 'TX', 'shipping_options[0][shipping_rate_data][display_name]': 'Local delivery' })
  })

  test('an address with no offer is refused before any call, however the update was built', async () => {
    const part = shippingPart(to, offers, { tax: true })
    const stripe = checkoutPayments(env())!
    for (const bad of [{ collected_information: part.collected_information }, { collected_information: part.collected_information, shipping_options: [] }]) {
      await expect(stripe.updateSession('cs_test_abc123', bad as unknown as ElementsUpdate)).rejects.toThrow('never sent without an offer')
    }
    expect(seen).toEqual([])
  })

  test('an update Stripe refuses is looked up: paid, expired and gone are SessionNotOpen; still open, the refusal itself', async () => {
    const refused = { status: 400, body: { error: { type: 'invalid_request_error', message: 'whatever Stripe says' } } }
    const lines = linesPart(PIN, 'ship', { tax: true, pickupLocation: null })
    for (const [status, expected] of [['complete', 'complete'], ['expired', 'expired']] as const) {
      answer = (one) => (one.method === 'POST' ? refused : { status: 200, body: elements(status) })
      const failure = await checkoutPayments(env())!.updateSession('cs_test_abc123', lines).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(SessionNotOpen)
      expect((failure as SessionNotOpen).status).toBe(expected)
    }
    answer = () => missing
    expect(((await checkoutPayments(env())!.updateSession('cs_test_abc123', lines).catch((error: unknown) => error)) as SessionNotOpen).status).toBe('gone')
    answer = (one) => (one.method === 'POST' ? refused : { status: 200, body: elements('open') })
    const open = await checkoutPayments(env())!.updateSession('cs_test_abc123', lines).catch((error: unknown) => error)
    expect(open).not.toBeInstanceOf(SessionNotOpen)
    expect(refusalOf(open)).toBe('StripeInvalidRequestError (type invalid_request_error, HTTP 400)')
  })

  test('an answer with no totals, or an option with no id, is an error: nothing to store', async () => {
    const part = linesPart(PIN, 'ship', { tax: true, pickupLocation: null })
    answer = () => ({ status: 200, body: kept(part.metadata.lines_hash, { amount_total: null }) })
    await expect(checkoutPayments(env())!.updateSession('cs_test_abc123', part)).rejects.toThrow('no totals')
    answer = () => ({ status: 200, body: kept(part.metadata.lines_hash, { shipping_options: [{ shipping_amount: 1, shipping_rate: null }] }) })
    await expect(checkoutPayments(env())!.updateSession('cs_test_abc123', part)).rejects.toThrow('no id')
  })

  test('an update that sent the lines\' hash and is answered without it (the old hash, none, or not a hash) is a failed update, LinesHashNotKept; an update that sent none is not checked', async () => {
    const part = linesPart(PIN, 'ship', { tax: true, pickupLocation: null })
    const stripe = checkoutPayments(env())!
    for (const metadata of [
      // Stripe took the lines and kept the hash the session had before
      { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: 'a'.repeat(64) },
      // or holds none at all
      { order_id: 'order-1', checkout_id: 'checkout-1' },
      { lines_hash: 'not a hash' },
      null,
    ]) {
      answer = () => ({ status: 200, body: elements('open', { ...updated, metadata }) })
      await expect(stripe.updateSession('cs_test_abc123', part)).rejects.toBeInstanceOf(LinesHashNotKept)
    }
    expect(part.metadata.lines_hash).not.toBe('a'.repeat(64))
    // The update went to Stripe once each time: the check is of the answer, never a second call
    expect(seen).toHaveLength(4)
    // The very hash sent: the update stands
    answer = () => ({ status: 200, body: kept(part.metadata.lines_hash) })
    await expect(stripe.updateSession('cs_test_abc123', part)).resolves.toMatchObject({ subtotalCents: 1_000 })
    // An address and offers alone carry no hash: the answer's metadata is not looked at
    answer = () => ({ status: 200, body: elements('open', { ...updated, metadata: null }) })
    await expect(stripe.updateSession('cs_test_abc123', shippingPart(to, offers, { tax: true }))).resolves.toMatchObject({ subtotalCents: 1_000 })
  })
})

describe('promotion codes (the welcome discount)', () => {
  const CODE = 'WELCOME10-UNIT01'
  const COUPON = 'unit-welcome-10'
  const EXPIRES = new Date('2027-01-07T18:00:00.000Z')
  const asked = { code: CODE, coupon: COUPON, expiresAt: EXPIRES, subscriberId: 'subscriber-row-1' }
  const promotion = (over: Record<string, unknown> = {}) => ({ id: 'promo_unit1', object: 'promotion_code', active: true, code: CODE, expires_at: 1_799_344_800, max_redemptions: null, metadata: { subscriber_id: 'subscriber-row-1' }, promotion: { type: 'coupon', coupon: COUPON }, times_redeemed: 0, ...over })
  // As Stripe answers a text that is already an active code (seen on the sandbox, 2026-12-20): 400, no code, no param, only words
  const invalid = (over: Record<string, unknown> = {}) => ({ status: 400, body: { error: { type: 'invalid_request_error', code: null, param: null, message: `An active promotion code with \`code: ${CODE}\` already exists.`, ...over } } })

  test('no key, or one that is not a key: there is none', () => {
    expect(promotionCodes({})).toBeNull()
    expect(promotionCodes({ STRIPE_SECRET_KEY: 'pk_test_x' })).toBeNull()
  })

  test('outside production a live key throws before any call, as every other call', async () => {
    await expect(promotionCodes({ STRIPE_SECRET_KEY: 'sk_live_x' })!.createPromotionCode(asked)).rejects.toThrow('Only a Stripe test key')
    expect(seen).toEqual([])
  })

  test('one code under the coupon: its text, its expiry in seconds, no limit on its uses (admin switches its own code off once an order is paid with it), and only the subscriber row\'s id as metadata', async () => {
    answer = () => ({ status: 200, body: promotion() })
    expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'made', id: 'promo_unit1', code: CODE })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/promotion_codes', version: STRIPE_API_VERSION })
    // The whole form, key by key: nothing else is sent (no customer, no restrictions, no email)
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toEqual({
      'promotion[type]': 'coupon',
      'promotion[coupon]': COUPON,
      code: CODE,
      expires_at: String(Math.floor(EXPIRES.getTime() / 1000)),
      'metadata[subscriber_id]': 'subscriber-row-1',
    })
  })

  test('a 400 with no code and no param is `taken` (try another text): the shape Stripe gives a text that is already active, told by that shape and never by its words; nothing more is asked', async () => {
    const why = 'StripeInvalidRequestError (type invalid_request_error, HTTP 400)'
    answer = () => invalid()
    expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'taken', why })
    expect(seen.map((one) => one.method)).toEqual(['POST'])
    // Whatever the words say, and with the two keys absent as well as null
    for (const over of [{ message: 'Something else entirely.' }, { message: undefined }, { code: undefined, param: undefined }]) {
      seen = []
      answer = () => invalid(over)
      expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'taken', why })
      expect(seen).toHaveLength(1)
    }
  })

  test('a 400 that names a code or a param is `refused` at once, with both in the reason: another text would not help, and the log says why', async () => {
    for (const [over, why] of [
      [{ param: 'expires_at' }, 'StripeInvalidRequestError (type invalid_request_error, param expires_at, HTTP 400)'],
      [{ code: 'parameter_invalid_integer', param: 'expires_at' }, 'StripeInvalidRequestError (type invalid_request_error, code parameter_invalid_integer, param expires_at, HTTP 400)'],
      [{ code: 'coupon_expired' }, 'StripeInvalidRequestError (type invalid_request_error, code coupon_expired, HTTP 400)'],
    ] as const) {
      seen = []
      answer = () => invalid(over)
      expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'refused', why })
      expect(seen).toHaveLength(1)
    }
  })

  test('a coupon Stripe does not know is `refused`, with its kind for a log line and never Stripe\'s message: another text would not help', async () => {
    for (const status of [400, 404]) {
      seen = []
      answer = () => ({ status, body: { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'promotion[coupon]', message: `No such coupon: ${COUPON}` } } })
      expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'refused', why: `StripeInvalidRequestError (type invalid_request_error, code resource_missing, param promotion[coupon], HTTP ${status})` })
      expect(seen).toHaveLength(1)
    }
  })

  test('an answer that is not the code asked for (another text, not active, no id) is `refused`: nothing to mail', async () => {
    for (const over of [{ code: 'WELCOME10-OTHER1' }, { active: false }, { id: 'not-a-promotion' }, { id: null }]) {
      answer = () => ({ status: 200, body: promotion(over) })
      expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'refused', why: 'the answer is not the code asked for' })
    }
    // Stripe matches codes without regard to case: an answer in another case is the same code, and Stripe's text is the one kept
    answer = () => ({ status: 200, body: promotion({ code: CODE.toLowerCase() }) })
    expect(await promotionCodes(env())!.createPromotionCode(asked)).toEqual({ kind: 'made', id: 'promo_unit1', code: CODE.toLowerCase() })
  })

  test('Stripe failing, or a key without the permission, throws: the caller stores PENDING', async () => {
    answer = () => ({ status: 500, body: { error: { type: 'api_error', message: 'unexpected' } } })
    await expect(promotionCodes(env())!.createPromotionCode(asked)).rejects.toMatchObject({ type: 'StripeAPIError' })
    answer = () => ({ status: 403, body: { error: { type: 'invalid_request_error', message: 'The provided key does not have the required permissions' } } })
    await expect(promotionCodes(env())!.createPromotionCode(asked)).rejects.toMatchObject({ type: 'StripePermissionError' })
  })

  test('a request that is not one is refused before any call', async () => {
    for (const bad of [{ code: '' }, { code: 'has space' }, { coupon: '' }, { subscriberId: '' }, { expiresAt: new Date(Number.NaN) }]) {
      await expect(promotionCodes(env())!.createPromotionCode({ ...asked, ...bad })).rejects.toThrow('Not a promotion code request')
    }
    expect(seen).toEqual([])
  })

  describe('finding the codes of a text (the one-time import, after a 400)', () => {
    const list = (data: unknown[], more = false) => ({ status: 200, body: { object: 'list', url: '/v1/promotion_codes', has_more: more, data } })

    test('one list by the text, active or not: each code\'s id, whether it is active, and the subscriber row it names', async () => {
      answer = () => list([promotion({ id: 'promo_old1', active: false, metadata: { subscriber_id: 'subscriber-row-0' } }), promotion(), promotion({ id: 'promo_hand1', metadata: {} }), promotion({ id: 'promo_hand2', metadata: null })])
      expect(await promotionCodes(env())!.findPromotionCodes(CODE)).toEqual([
        { id: 'promo_old1', active: false, subscriberId: 'subscriber-row-0' },
        { id: 'promo_unit1', active: true, subscriberId: 'subscriber-row-1' },
        { id: 'promo_hand1', active: true, subscriberId: null },
        { id: 'promo_hand2', active: true, subscriberId: null },
      ])
      expect(seen).toHaveLength(1)
      const read = new URL(seen[0].path, 'http://stripe.test')
      expect([seen[0].method, read.pathname]).toEqual(['GET', '/v1/promotion_codes'])
      // No `active`: a code switched off is listed too
      expect(Object.fromEntries(read.searchParams)).toEqual({ code: CODE, limit: '100' })
    })

    test('none is an empty list; a code of another text or with no id in the answer is left out', async () => {
      answer = () => list([])
      expect(await promotionCodes(env())!.findPromotionCodes(CODE)).toEqual([])
      answer = () => list([promotion({ code: 'WELCOME10-OTHER1' }), promotion({ id: null }), promotion({ code: CODE.toLowerCase(), id: 'promo_lower1' })])
      expect(await promotionCodes(env())!.findPromotionCodes(CODE)).toEqual([{ id: 'promo_lower1', active: true, subscriberId: 'subscriber-row-1' }])
    })

    test('more than one page of them, Stripe failing, or a text that is not a code: it throws (nothing is decided from part of an answer)', async () => {
      answer = () => list([promotion()], true)
      await expect(promotionCodes(env())!.findPromotionCodes(CODE)).rejects.toThrow('More promotion codes than one page')
      answer = () => ({ status: 500, body: { error: { type: 'api_error', message: 'unexpected' } } })
      await expect(promotionCodes(env())!.findPromotionCodes(CODE)).rejects.toMatchObject({ type: 'StripeAPIError' })
      seen = []
      await expect(promotionCodes(env())!.findPromotionCodes('has space')).rejects.toThrow('Not a promotion code text')
      expect(seen).toEqual([])
    })
  })

  describe('switching a code off (after an order was paid with it)', () => {
    test('one update of that code, `active: false` and nothing else', async () => {
      answer = () => ({ status: 200, body: promotion({ active: false }) })
      expect(await promotionCodes(env())!.deactivatePromotionCode('promo_unit1')).toEqual({ kind: 'off' })
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/promotion_codes/promo_unit1', version: STRIPE_API_VERSION })
      expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toEqual({ active: 'false' })
    })

    test('Stripe refusing (no such code), or answering a code still active, is `refused`, with the kind of refusal and never Stripe\'s message', async () => {
      answer = () => ({ status: 404, body: { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'promotion_code', message: 'No such promotion code: promo_unit1' } } })
      expect(await promotionCodes(env())!.deactivatePromotionCode('promo_unit1')).toEqual({ kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, code resource_missing, param promotion_code, HTTP 404)' })
      answer = () => ({ status: 200, body: promotion({ active: true }) })
      expect(await promotionCodes(env())!.deactivatePromotionCode('promo_unit1')).toEqual({ kind: 'refused', why: 'the answer is a code still active' })
    })

    test('Stripe failing throws (the caller tries once more); an id that is not a promotion code\'s is refused before any call', async () => {
      answer = () => ({ status: 500, body: { error: { type: 'api_error', message: 'unexpected' } } })
      await expect(promotionCodes(env())!.deactivatePromotionCode('promo_unit1')).rejects.toMatchObject({ type: 'StripeAPIError' })
      seen = []
      for (const bad of ['', 'WELCOME10-UNIT01', 'promo_', 'promo_a/b', 'cs_test_1']) await expect(promotionCodes(env())!.deactivatePromotionCode(bad)).rejects.toThrow('Not a promotion code id')
      expect(seen).toEqual([])
    })

    test('outside production a live key throws before any call', async () => {
      await expect(promotionCodes({ STRIPE_SECRET_KEY: 'sk_live_x' })!.deactivatePromotionCode('promo_unit1')).rejects.toThrow('Only a Stripe test key')
      expect(seen).toEqual([])
    })
  })

  test('each call waits 5 seconds and is not tried again, so three tries fit the subscribe call\'s 15 seconds', () => {
    expect([PROMOTION_TIMEOUT_MS, PROMOTION_RETRIES]).toEqual([5_000, 0])
  })

  test('a Stripe that drops the connection throws; the SDK asks a closed connection once more whatever the setting, under one idempotency key, so no second code is made', async () => {
    const dropping = createServer((request) => request.socket.destroy())
    await new Promise<void>((resolve) => dropping.listen(0, '127.0.0.1', resolve))
    let tries = 0
    const keys = new Set<string>()
    dropping.on('request', (request: IncomingMessage) => {
      tries += 1
      keys.add(String(request.headers['idempotency-key']))
    })
    try {
      await expect(promotionCodes(env({ STRIPE_API_BASE: `http://127.0.0.1:${(dropping.address() as AddressInfo).port}` }))!.createPromotionCode(asked)).rejects.toMatchObject({ type: 'StripeConnectionError' })
      expect(tries).toBeLessThanOrEqual(2)
      expect(keys.size).toBe(1)
      expect([...keys][0]).not.toBe('undefined')
    } finally {
      await new Promise<void>((resolve) => dropping.close(() => resolve()))
    }
  })

  test("the coupon: STRIPE_WELCOME_COUPON, trimmed, only when it looks like a coupon's id", () => {
    expect(welcomeCoupon({ STRIPE_WELCOME_COUPON: 'squarage-welcome-10' })).toBe('squarage-welcome-10')
    expect(welcomeCoupon({ STRIPE_WELCOME_COUPON: '  Zx81_abc\n' })).toBe('Zx81_abc')
    for (const value of [undefined, '', '   ', 'has space', 'a/b', 'x'.repeat(201), 'né']) expect(welcomeCoupon({ STRIPE_WELCOME_COUPON: value })).toBeNull()
  })
})

describe('an update\'s answer with a discount on the session', () => {
  test('the discount is read from total_details.amount_discount, and the totals are Stripe\'s own', async () => {
    const to = { name: 'Unit Person', address: { line1: '1 Unit St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' as const } }
    const body = {
      id: 'cs_test_abc123', object: 'checkout.session', status: 'open', ui_mode: 'elements', client_secret: 'cs_test_abc123_secret_unitElements', metadata: {},
      amount_subtotal: 10_000, amount_total: 14_500, total_details: { amount_discount: 1_000, amount_shipping: 4_500, amount_tax: 1_000 },
      shipping_options: [{ shipping_amount: 4_500, shipping_rate: 'shr_one' }], shipping_cost: { amount_subtotal: 4_500, shipping_rate: 'shr_one' },
    }
    answer = () => ({ status: 200, body })
    const result = await checkoutPayments(env())!.updateSession('cs_test_abc123', shippingPart(to, [{ kind: 'carrier', label: 'Ground', amountCents: 4_500 }], { tax: true }))
    expect(result).toMatchObject({ subtotalCents: 10_000, discountCents: 1_000, shippingCents: 4_500, taxCents: 1_000, totalCents: 14_500 })
    // An answer with no total_details, or a discount that is not a whole number of cents: none
    answer = () => ({ status: 200, body: { ...body, total_details: null } })
    expect((await checkoutPayments(env())!.updateSession('cs_test_abc123', shippingPart(to, [{ kind: 'carrier', label: 'Ground', amountCents: 4_500 }], { tax: true }))).discountCents).toBe(0)
  })
})

describe('refunds (asked for from an order)', () => {
  const ask = { paymentIntentId: 'pi_test_unit123', amountCents: 110, orderId: 'order-1', idempotencyKey: 'admin-refund:pi_test_unit123:0:110:0' }
  const refund = (over: Record<string, unknown> = {}) => ({ id: 're_test_unit', object: 'refund', amount: 110, currency: 'usd', payment_intent: 'pi_test_unit123', charge: 'ch_test_unit', status: 'succeeded', metadata: { order_id: 'order-1' }, ...over })
  const refused = (status: number, error: Record<string, unknown>, headers?: Record<string, string>) => ({ status, body: { error: { message: 'Words that may quote what was sent.', ...error } }, headers })

  test('no key: there is no client', () => {
    expect(refunds({})).toBeNull()
    expect(refunds({ STRIPE_SECRET_KEY: 'pk_test_x' })).toBeNull()
  })

  test('one POST to /v1/refunds: the payment, the amount in cents, the order in its metadata, and the key as the Idempotency-Key header', async () => {
    answer = () => ({ status: 200, body: refund() })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'sent', status: 'succeeded', replayed: false })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ method: 'POST', path: '/v1/refunds', version: STRIPE_API_VERSION, idempotencyKey: ask.idempotencyKey })
    expect(Object.fromEntries(new URLSearchParams(seen[0].body))).toEqual({ payment_intent: 'pi_test_unit123', amount: '110', 'metadata[order_id]': 'order-1' })
  })

  test('a refund still on its way (a bank payment\'s) is sent too; an answer Stripe replays says so', async () => {
    answer = () => ({ status: 200, body: refund({ status: 'pending' }), headers: { 'idempotent-replayed': 'true' } })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'sent', status: 'pending', replayed: true })
  })

  test.each(['failed', 'canceled', 'requires_action', null])('a refund Stripe made with status %s did not go through', async (status) => {
    answer = () => ({ status: 200, body: refund({ status }) })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'not_through', replayed: false })
  })

  test('a refusal is answered, never thrown: which it was, its kind for a log line (never the message), and whether Stripe only repeated it', async () => {
    answer = () => refused(400, { type: 'invalid_request_error', code: 'charge_already_refunded' })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'refused', refusal: 'already_refunded', why: 'StripeInvalidRequestError (type invalid_request_error, code charge_already_refunded, HTTP 400)', replayed: false })
    answer = () => refused(400, { type: 'invalid_request_error', code: 'charge_disputed' }, { 'idempotent-replayed': 'true' })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'refused', refusal: 'disputed', replayed: true })
    answer = () => refused(403, { type: 'invalid_request_error' })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'refused', refusal: 'permission', replayed: false })
    answer = () => refused(400, { type: 'invalid_request_error', param: 'amount' })
    const answered = await refunds(env())!.refund(ask)
    expect(answered).toMatchObject({ kind: 'refused', refusal: 'too_much' })
    expect(JSON.stringify(answered)).not.toContain('Words that may quote')
  })

  test('a refund Stripe holds for approval is neither sent nor refused: held, in both forms Stripe says it', async () => {
    // the first ask: the code, on the 403 the live key got
    answer = () => refused(403, { type: 'invalid_request_error', code: 'approval_required' })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'held', replayed: false })
    answer = () => refused(403, { type: 'invalid_request_error', code: 'approval_required' }, { 'idempotent-replayed': 'true' })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'held', replayed: true })
    // a second identical ask while one waits: a 400 with no code, and Stripe's words
    answer = () => ({ status: 400, body: { error: { type: 'invalid_request_error', message: 'There is already an approval request waiting to be reviewed by an administrator for this action.' } } })
    expect(await refunds(env())!.refund(ask)).toEqual({ kind: 'held', replayed: false })
    // a 403 without the code is still the key's missing permission
    answer = () => refused(403, { type: 'invalid_request_error' })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'refused', refusal: 'permission' })
  })

  test('a failure of Stripe is not a refusal: nobody knows, and it says whether Stripe only repeated an old answer', async () => {
    answer = () => refused(500, { type: 'api_error' }, { 'stripe-should-retry': 'false' })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'unknown', replayed: false })
    answer = () => refused(500, { type: 'api_error' }, { 'stripe-should-retry': 'false', 'idempotent-replayed': 'true' })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'unknown', replayed: true })
  })

  test('a try made again by the SDK carries the same key', async () => {
    let calls = 0
    answer = () => (++calls === 1 ? refused(500, { type: 'api_error' }, { 'stripe-should-retry': 'true' }) : { status: 200, body: refund() })
    expect(await refunds(env())!.refund(ask)).toMatchObject({ kind: 'sent' })
    expect(seen.map((one) => one.idempotencyKey)).toEqual([ask.idempotencyKey, ask.idempotencyKey])
  })

  test('what is not a refund request is never sent', async () => {
    const bad = [
      { ...ask, paymentIntentId: 'cs_test_abc' }, { ...ask, paymentIntentId: '' }, { ...ask, amountCents: 0 }, { ...ask, amountCents: -5 }, { ...ask, amountCents: 1.5 },
      { ...ask, amountCents: 100_000_000 }, { ...ask, orderId: '' }, { ...ask, idempotencyKey: '' }, { ...ask, idempotencyKey: 'k'.repeat(256) },
    ]
    for (const one of bad) await expect(refunds(env())!.refund(one)).rejects.toThrow('Not a refund request.')
    expect(seen).toEqual([])
  })

  test('outside production a live key throws before any call', async () => {
    await expect(refunds({ STRIPE_SECRET_KEY: 'sk_live_unit', STRIPE_API_BASE: base })!.refund(ask)).rejects.toThrow('Only a Stripe test key is used outside production.')
    expect(seen).toEqual([])
  })
})
