import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { checkout, isCheckoutAddress, type CheckoutDeps } from './checkout'
import type { PayRead } from './queries'
import { sessionRequest } from './session'
import type { Payments } from './stripe'
import type { PayOrder } from './view'

vi.mock('@/db', () => ({ db: null }))
vi.mock('@/settings/queries', () => ({ getStripeSettings: vi.fn() }))
vi.mock('./queries', () => ({ readPayOrder: vi.fn() }))
vi.mock('./stripe', () => ({ payments: vi.fn() }))

// Every token, session id and address here is invented
const TOKEN = 'e2eInventedPayTokenAAA'
const STORED = 'cs_test_e2eInventedStoredSession'
const MADE = 'cs_test_e2eInventedMadeSession'
const URL_OF_MADE = `https://checkout.stripe.com/c/pay/${MADE}`
const MARKER = '2026-12-14 17:00:00.123456+00'
const NOW = new Date('2026-12-14T18:00:00Z')
const BASE = 'https://admin.example.com'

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

type StandIn = Payments & { createSession: ReturnType<typeof vi.fn>; expireSession: ReturnType<typeof vi.fn> }
function standIn(): StandIn {
  return {
    createSession: vi.fn(async () => ({ id: MADE, url: URL_OF_MADE })),
    expireSession: vi.fn(async () => 'expired' as const),
  }
}

let stripe: StandIn
let stored: SQL[]
let deps: CheckoutDeps
let logged: ReturnType<typeof vi.spyOn>

function readAs(read: (Omit<Partial<PayRead>, 'order'> & { order?: Partial<PayOrder> }) | null) {
  deps.read = vi.fn(async () => (read === null ? null : { marker: MARKER, sessionId: null, ...read, order: { ...order, ...read.order } }))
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
    now: NOW,
  }
  readAs({})
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  // Nothing logged ever holds the token or a session's address
  for (const [line] of logged.mock.calls) {
    expect(String(line)).not.toContain(TOKEN)
    expect(String(line)).not.toContain('checkout.stripe.com')
    expect(String(line)).not.toContain(MADE)
  }
  vi.restoreAllMocks()
})

const query = (statement: SQL) => new PgDialect().sqlToQuery(statement)

test('a session Stripe refuses is logged by the refusal\'s kind, code, param and HTTP status, never its message', async () => {
  const refused = Object.assign(new Error('You must have a valid head office address: someone@example.com'), {
    type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', code: 'parameter_missing', param: 'automatic_tax', statusCode: 400,
  })
  stripe.createSession.mockRejectedValue(refused)
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(logged.mock.calls).toEqual([
    ['Pay: order #1042: no Stripe session was made: StripeInvalidRequestError (type invalid_request_error, code parameter_missing, param automatic_tax, HTTP 400)'],
  ])
  stripe.createSession.mockRejectedValue(new Error('socket hang up'))
  logged.mockClear()
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(logged.mock.calls).toEqual([['Pay: order #1042: no Stripe session was made: Error']])
})

test("a pickup with tax on: the session is made with the studio's tax location from the settings", async () => {
  const place = 'taxloc_' + 'unitInventedStudio'
  deps.settings = vi.fn(async () => ({ tax: true, pickupLocation: place }))
  readAs({ order: { delivery: 'pickup' } })
  expect(await checkout(TOKEN, deps)).toEqual({ stripe: URL_OF_MADE })
  const [[sent]] = stripe.createSession.mock.calls as [[{ line_items: { price_data: { product_data: unknown } }[] }]]
  expect(sent.line_items[0].price_data.product_data).toEqual({ name: 'Tiled side table', tax_details: { tax_code: 'txcd_99999999', performance_location: place } })
})

test('an open order with no session: one made from the order, kept by the marker, and the customer sent to it', async () => {
  expect(await checkout(TOKEN, deps)).toEqual({ stripe: URL_OF_MADE })
  expect(deps.read).toHaveBeenCalledWith(TOKEN)
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(stripe.createSession.mock.calls).toEqual([[sessionRequest(order, { tax: false }, { baseUrl: BASE, token: TOKEN, now: NOW })]])
  expect(stored).toHaveLength(1)
  const kept = query(stored[0])
  expect(kept.sql).toContain('update orders o set stripe_session_id = $1')
  expect(kept.sql).toContain('o.updated_at = $4::timestamptz')
  expect(kept.sql).toContain('o.stripe_session_id is not distinct from $5::text')
  expect(kept.params).toEqual([MADE, 'order-1', TOKEN, MARKER, null])
})

test('the stored session is closed first, and the new one is kept only while that one is still stored', async () => {
  for (const answer of ['expired', 'gone'] as const) {
    stripe.expireSession.mockResolvedValueOnce(answer)
    stored = []
    readAs({ sessionId: STORED })
    expect(await checkout(TOKEN, deps)).toEqual({ stripe: URL_OF_MADE })
    expect(stripe.expireSession).toHaveBeenLastCalledWith(STORED)
    expect(query(stored[0]).params).toEqual([MADE, 'order-1', TOKEN, MARKER, STORED])
  }
})

test('the stored session is complete (someone is paying): back to the page to say so; nothing made, nothing kept', async () => {
  stripe.expireSession.mockResolvedValue('complete')
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'back' })
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
})

test('Stripe does not answer when closing the stored session: back to try again, nothing made', async () => {
  stripe.expireSession.mockRejectedValue(new Error('socket hang up'))
  readAs({ sessionId: STORED })
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
  expect(logged.mock.calls.map(([line]: unknown[]) => line)).toEqual(['Pay: order #1042: Stripe did not close session …ession: Error'])
})

test('a session whose making fails leaves the order unchanged: nothing is written, back to try again', async () => {
  stripe.createSession.mockRejectedValue(new Error(`Stripe refused ${URL_OF_MADE}`))
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(deps.store).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
})

test('a session whose address is not Stripe\'s Checkout is never followed: expired, nothing kept, back to try again', async () => {
  for (const url of ['https://evil.example/c/pay', 'http://checkout.stripe.com/c/pay', 'https://checkout.stripe.com.evil.example/c', 'https://user@checkout.stripe.com/c', 'https://checkout.stripe.com:8443/c', 'javascript:alert(1)', '']) {
    stripe.createSession.mockResolvedValueOnce({ id: MADE, url })
    stripe.expireSession.mockClear()
    expect(await checkout(TOKEN, deps), url).toEqual({ page: 'retry' })
    expect(stripe.expireSession.mock.calls).toEqual([[MADE]])
  }
  expect(deps.store).not.toHaveBeenCalled()
})

test('the order changed after it was read (the keep takes nothing): the new session is expired, back to press Pay again', async () => {
  deps.store = vi.fn(async () => [])
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(stripe.expireSession.mock.calls).toEqual([[MADE]])
})

test('the keep fails or its answer is lost: the new session is expired all the same, back to try again', async () => {
  deps.store = vi.fn(async () => {
    throw new Error('fetch failed')
  })
  stripe.expireSession.mockRejectedValue(new Error('down'))
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(stripe.expireSession.mock.calls).toEqual([[MADE]])
})

test('payments off, no order for the token, or an order that may not be paid by link: back to the page, Stripe never asked', async () => {
  deps.payments = null
  expect(await checkout(TOKEN, deps)).toEqual({ page: null })
  deps.payments = stripe
  readAs(null)
  expect(await checkout(TOKEN, deps)).toEqual({ page: null })
  const changes: Partial<PayOrder>[] = [{ cancelled: true }, { paidDay: '2026-12-01', paidVia: 'cash' }, { paymentPendingAt: new Date() }, { items: [] }]
  for (const changed of changes) {
    readAs({ sessionId: STORED, order: changed })
    expect(await checkout(TOKEN, deps)).toEqual({ page: null })
  }
  expect(stripe.createSession).not.toHaveBeenCalled()
  expect(stripe.expireSession).not.toHaveBeenCalled()
  expect(stored).toEqual([])
})

test('no address of this site to come back to: nothing is made, back to try again', async () => {
  deps.baseUrl = undefined
  expect(await checkout(TOKEN, deps)).toEqual({ page: 'retry' })
  expect(stripe.createSession).not.toHaveBeenCalled()
})

test.each([
  ['https://checkout.stripe.com/c/pay/cs_test_a#fid', true],
  ['https://checkout.stripe.com/', true],
  ['https://CHECKOUT.stripe.com/c', true],
  ['http://checkout.stripe.com/c', false],
  ['https://checkout.stripe.com.evil.example/c', false],
  ['https://evil.example/checkout.stripe.com', false],
  ['https://pay.stripe.com/c', false],
  ['not a url', false],
])('isCheckoutAddress(%j) is %s', (url, ok) => expect(isCheckoutAddress(url)).toBe(ok))
