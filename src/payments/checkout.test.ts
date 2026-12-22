import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { checkout, REUSE_MIN_SECONDS, type CheckoutDeps } from './checkout'
import { fingerprinted, requestFingerprint } from './fingerprint'
import type { PayRead } from './queries'
import { sessionRequest } from './session'
import type { Payments, StoredSession } from './stripe'
import type { PayOrder } from './view'

vi.mock('@/db', () => ({ db: null }))
vi.mock('@/settings/queries', () => ({ getStripeSettings: vi.fn() }))
vi.mock('./queries', () => ({ readPayOrder: vi.fn() }))
// The API version is invented: the checkout must take whatever stripe.ts makes its requests at
vi.mock('./stripe', () => ({ payments: vi.fn(), publishableKeyProblem: vi.fn(), taxPickupLocation: vi.fn(), STRIPE_API_VERSION: '2026-11-18.unitInvented' }))

// Every token, session id, secret and address here is invented
const TOKEN = 'e2eInventedPayTokenAAA'
const STORED = 'cs_test_e2eInventedStoredSession'
const MADE = 'cs_test_e2eInventedMadeSession'
const SECRET_OF_MADE = `${MADE}_secret_e2eInventedMade`
const SECRET_OF_STORED = `${STORED}_secret_e2eInventedStored`
const MARKER = '2026-12-14 17:00:00.123456+00'
const NOW = new Date('2026-12-14T18:00:00Z')
const NOW_SECONDS = NOW.getTime() / 1000
const BASE = 'https://admin.example.com'
const RETURN = `${BASE}/pay/${TOKEN}?note=back`
const REFUSAL = { words: 'Too many tries. Try again in an hour.', retryAfterSeconds: 1200 }

const order: PayOrder = {
  id: 'order-1',
  number: 1042,
  customerEmail: '',
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 4_180,
  paidDay: null,
  paidVia: null,
  cancelled: false,
  paymentPendingAt: null,
  stripePaidCents: null,
  refundedCents: null,
  items: [{ title: 'Tiled side table', quantity: 2, unitCents: 45_000 }],
}

/** What the checkout builds for `order` now (tax off, no pickup location), and its fingerprint. */
const requestNow = () => sessionRequest(order, { tax: false }, { baseUrl: BASE, token: TOKEN, now: NOW })
/** The mocked stripe.ts's API version, and one from before a bump. */
const API_VERSION = '2026-11-18.unitInvented'
const OLDER_API_VERSION = '2026-06-24.unitInventedOlder'
const FINGERPRINT_NOW = requestFingerprint(requestNow(), API_VERSION)

/** The stored session as Stripe has it: open, embedded, made from the request the order makes now, 20 hours left. */
const openStored = (over: Partial<StoredSession> = {}): StoredSession => ({
  status: 'open', clientSecret: SECRET_OF_STORED, returnUrl: RETURN, automaticTax: false, expiresAt: NOW_SECONDS + 20 * 3600, fingerprint: FINGERPRINT_NOW, ...over,
})

type StandIn = Payments & { createSession: ReturnType<typeof vi.fn>; expireSession: ReturnType<typeof vi.fn>; readSession: ReturnType<typeof vi.fn> }
function standIn(): StandIn {
  return {
    createSession: vi.fn(async () => ({ id: MADE, clientSecret: SECRET_OF_MADE })),
    expireSession: vi.fn(async () => 'expired' as const),
    readSession: vi.fn(async () => openStored()),
  }
}

let stripe: StandIn
let stored: SQL[]
let deps: CheckoutDeps
let logged: ReturnType<typeof vi.spyOn>

function readAs(read: (Omit<Partial<PayRead>, 'order'> & { order?: Partial<PayOrder> }) | null) {
  deps.read = vi.fn(async () => (read === null ? null : { marker: MARKER, sessionId: null, statusToken: null, ...read, order: { ...order, ...read.order } }))
}

beforeEach(() => {
  stripe = standIn()
  stored = []
  deps = {
    payments: stripe,
    read: vi.fn(),
    settings: vi.fn(async () => ({ tax: false, pickupLocation: null })),
    store: vi.fn(async (statement: SQL) => {
      stored.push(statement)
      return [{ id: order.id }]
    }),
    baseUrl: BASE,
    mayMakeSession: vi.fn(() => null),
    now: NOW,
  }
  readAs({})
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  // Nothing logged ever holds the token, a client secret or a session's whole id
  for (const [line] of logged.mock.calls) {
    expect(String(line)).not.toContain(TOKEN)
    expect(String(line)).not.toContain('_secret_')
    expect(String(line)).not.toContain(MADE)
  }
  vi.restoreAllMocks()
})

const query = (statement: SQL) => new PgDialect().sqlToQuery(statement)

test('an open order with no session: one made from the order, counted against the link, kept by the marker, its client secret answered', async () => {
  expect(await checkout(TOKEN, deps)).toEqual({ clientSecret: SECRET_OF_MADE, reused: false })
  expect(deps.read).toHaveBeenCalledWith(TOKEN)
  expect(deps.mayMakeSession).toHaveBeenCalledTimes(1)
  expect(stripe.readSession).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
  // The request as sessionRequest builds it, with its fingerprint in the session's metadata
  expect(stripe.createSession.mock.calls).toEqual([[fingerprinted(requestNow(), API_VERSION)]])
  expect(stored).toHaveLength(1)
  const kept = query(stored[0])
  expect(kept.sql).toContain('update orders o set stripe_session_id = $1')
  expect(kept.sql).toContain('o.updated_at = $4::timestamptz')
  // The order holds no session, or the one read (here none): never another checkout's
  expect(kept.sql).toContain('(o.stripe_session_id is null or o.stripe_session_id = $5::text)')
  expect(kept.params).toEqual([MADE, 'order-1', TOKEN, MARKER, null])
})

test('the stored session still open and made for the order as it is: handed back again; nothing made, closed, written or counted', async () => {
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ clientSecret: SECRET_OF_STORED, reused: true })
  expect(stripe.readSession.mock.calls).toEqual([[STORED]])
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(deps.mayMakeSession).not.toHaveBeenCalled()
  // One read, the same compare storeSession makes: the order still holds that session, at the marker read
  expect(stored).toHaveLength(1)
  const still = query(stored[0])
  expect(still.sql).toMatch(/^\s*select o\.id from orders o/)
  expect(still.sql).toContain('o.updated_at = $3::timestamptz')
  expect(still.sql).toContain('o.stripe_session_id = $4')
  expect(still.params).toEqual(['order-1', TOKEN, MARKER, STORED])
})

test('the order changed while Stripe was asked (the compare finds nothing): no secret, try again; nothing made', async () => {
  readAs({ sessionId: STORED })
  deps.store = vi.fn(async () => [])
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(stripe.createSession).not.toHaveBeenCalled()
})

test('a stored session not fit to hand back is closed and a new one made in its place', async () => {
  const unfit: [string, Partial<StoredSession>, { tax: boolean }?][] = [
    ['expired', { status: 'expired', clientSecret: null }],
    ['gone at Stripe', { status: 'gone', clientSecret: null }],
    ['an old hosted session (no client secret)', { clientSecret: null }],
    ['another return address (the link base changed)', { returnUrl: 'https://www.example.com/pay/x?note=back' }],
    ['made with Stripe Tax off, the switch now on', {}, { tax: true }],
    ['made with Stripe Tax on, the switch now off', { automaticTax: true }],
    ['about to expire', { expiresAt: NOW_SECONDS + REUSE_MIN_SECONDS - 1 }],
  ]
  for (const [why, over, settings] of unfit) {
    stripe = standIn()
    stripe.readSession.mockResolvedValue(openStored(over))
    deps.payments = stripe
    deps.settings = vi.fn(async () => ({ tax: settings?.tax ?? false, pickupLocation: null }))
    stored = []
    readAs({ sessionId: STORED })
    expect(await checkout(TOKEN, deps), why).toEqual({ clientSecret: SECRET_OF_MADE, reused: false })
    expect(stripe.expireSession.mock.calls, why).toEqual([[STORED]])
    expect(query(stored[0]).params, why).toEqual([MADE, 'order-1', TOKEN, MARKER, STORED])
  }
})

test('a stored session is handed back only when it was built from the request the order makes now (its fingerprint)', async () => {
  const otherCode = requestNow()
  otherCode.shipping_options![0].shipping_rate_data.tax_code = 'txcd_92010001'
  const unfit: [string, string | null][] = [
    ['made before fingerprints (none in its metadata)', null],
    ['made under another shipping tax code (a deploy changed sessionRequest)', requestFingerprint(otherCode, API_VERSION)],
    ['made with another pickup location', requestFingerprint(sessionRequest({ ...order, delivery: 'pickup' }, { tax: true, pickupLocation: 'taxloc_' + 'unitInventedOld' }, { baseUrl: BASE, token: TOKEN, now: NOW }), API_VERSION)],
    ['made before a line changed', requestFingerprint(sessionRequest({ ...order, items: [{ ...order.items[0], quantity: 3 }] }, { tax: false }, { baseUrl: BASE, token: TOKEN, now: NOW }), API_VERSION)],
    ['made from the very same request at another Stripe API version (a version bump alone)', requestFingerprint(requestNow(), OLDER_API_VERSION)],
  ]
  for (const [why, fingerprint] of unfit) {
    stripe = standIn()
    stripe.readSession.mockResolvedValue(openStored({ fingerprint }))
    deps.payments = stripe
    stored = []
    readAs({ sessionId: STORED })
    expect(await checkout(TOKEN, deps), why).toEqual({ clientSecret: SECRET_OF_MADE, reused: false })
    // Closed and replaced, as an order change would be
    expect(stripe.expireSession.mock.calls, why).toEqual([[STORED]])
    expect(stripe.createSession.mock.calls[0][0].metadata.request_fingerprint, why).toBe(FINGERPRINT_NOW)
  }
  // The same request: handed back
  stripe = standIn()
  deps.payments = stripe
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ clientSecret: SECRET_OF_STORED, reused: true })
})

test('the stored session is complete (someone is paying): confirming; nothing made, closed, kept or counted', async () => {
  stripe.readSession.mockResolvedValue(openStored({ status: 'complete', clientSecret: null }))
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'confirming' })
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(deps.mayMakeSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
})

test('completed between the read and the close: confirming, nothing made', async () => {
  stripe.readSession.mockResolvedValue(openStored({ clientSecret: null }))
  stripe.expireSession.mockResolvedValue('complete')
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'confirming' })
  expect(stripe.createSession).not.toHaveBeenCalled()
})

test("over the link's hourly limit of new sessions: refused before anything is closed or made; a reuse is never refused", async () => {
  deps.mayMakeSession = vi.fn(() => REFUSAL)
  readAs({ sessionId: STORED })
  stripe.readSession.mockResolvedValue(openStored({ status: 'expired', clientSecret: null }))
  expect(await checkout(TOKEN, deps)).toEqual({ refused: REFUSAL })
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(stripe.createSession).not.toHaveBeenCalled()
  stripe.readSession.mockResolvedValue(openStored())
  expect(await checkout(TOKEN, deps)).toEqual({ clientSecret: SECRET_OF_STORED, reused: true })
})

test('Stripe does not answer when asked about the stored session, or when closing it: try again, nothing made', async () => {
  readAs({ sessionId: STORED })
  stripe.readSession.mockRejectedValue(new Error('socket hang up'))
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  stripe.readSession.mockResolvedValue(openStored({ status: 'expired', clientSecret: null }))
  stripe.expireSession.mockRejectedValue(new Error('socket hang up'))
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
  expect(logged.mock.calls.map(([line]: unknown[]) => line)).toEqual([
    'Pay: order #1042: Stripe did not answer for session …ession: Error',
    'Pay: order #1042: Stripe did not close session …ession: Error',
  ])
})

test('a session Stripe refuses is logged by the refusal\'s kind, code, param and HTTP status, never its message', async () => {
  const refused = Object.assign(new Error('You must have a valid head office address: someone@example.com'), {
    type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', code: 'parameter_missing', param: 'automatic_tax', statusCode: 400,
  })
  stripe.createSession.mockRejectedValue(refused)
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(logged.mock.calls).toEqual([
    ['Pay: order #1042: no Stripe session was made: StripeInvalidRequestError (type invalid_request_error, code parameter_missing, param automatic_tax, HTTP 400)'],
  ])
  expect(deps.store).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
})

test("a pickup with tax on: the session is made with the studio's tax location from the settings", async () => {
  const place = 'taxloc_' + 'unitInventedStudio'
  deps.settings = vi.fn(async () => ({ tax: true, pickupLocation: place }))
  readAs({ order: { delivery: 'pickup' } })
  expect(await checkout(TOKEN, deps)).toEqual({ clientSecret: SECRET_OF_MADE, reused: false })
  const [[sent]] = stripe.createSession.mock.calls as [[{ line_items: { price_data: { product_data: unknown } }[] }]]
  expect(sent.line_items[0].price_data.product_data).toEqual({ name: 'Tiled side table', tax_details: { tax_code: 'txcd_99999999', performance_location: place } })
})

test('the order changed after it was read (the keep takes nothing): the new session is expired, try again', async () => {
  deps.store = vi.fn(async () => [])
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(stripe.expireSession.mock.calls).toEqual([[MADE]])
})

test('the keep fails or its answer is lost: the new session is expired all the same, try again', async () => {
  deps.store = vi.fn(async () => {
    throw new Error('fetch failed')
  })
  stripe.expireSession.mockRejectedValue(new Error('down'))
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(stripe.expireSession.mock.calls).toEqual([[MADE]])
})

test('payments off, no order for the token, or an order that may not be paid by link: closed, Stripe never asked', async () => {
  deps.payments = null
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'closed' })
  deps.payments = stripe
  readAs(null)
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'closed' })
  const changes: Partial<PayOrder>[] = [{ cancelled: true }, { paidDay: '2026-12-01', paidVia: 'cash' }, { paymentPendingAt: new Date() }, { items: [] }]
  for (const changed of changes) {
    readAs({ sessionId: STORED, order: changed })
    expect(await checkout(TOKEN, deps)).toEqual({ problem: 'closed' })
  }
  expect(stripe.readSession).not.toHaveBeenCalled()
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
})

test('no base to come back to: nothing is asked or made, try again', async () => {
  deps.baseUrl = undefined
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ problem: 'retry' })
  expect(stripe.readSession).not.toHaveBeenCalled()
  expect(stripe.createSession).not.toHaveBeenCalled()
})
