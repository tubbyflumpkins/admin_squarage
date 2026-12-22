// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startFakeShippo } from '../../scripts/fakeShippo'
import { RATE_BUDGET_MS } from './rates'
import { CUSTOMER_PLACEHOLDER_NAME, SHIPPO_TIMEOUT_MS, ShippoError, busyCarriers, failureClass, guardedKey, parseCents, quoteShipment, type Shipment } from './shippo'

const TEST = 'shippo_test_fakekey123'
const LIVE = 'shippo_live_fakekey123'
const from = { name: 'Test Studio', street1: '1 Test St', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }
const to = { street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701' }
const box = { lengthIn: 40, widthIn: 20, heightIn: 8.5, weightLb: 35 }
const shipment: Shipment = { from, to, parcels: [box, box] }

describe('the guard', () => {
  test('outside production a test key is taken; anything else is refused', () => {
    expect(guardedKey({ SHIPPO_API_KEY: TEST })).toBe(TEST)
    expect(guardedKey({ SHIPPO_API_KEY: ` ${TEST} `, VERCEL_ENV: 'preview' })).toBe(TEST)
    for (const key of [LIVE, '', undefined, 'shippo_test_', 'sk_test_abc', 'shippo_test_ a b', 'SHIPPO_TEST_x']) {
      expect(() => guardedKey({ SHIPPO_API_KEY: key })).toThrow(ShippoError)
    }
  })

  test('in production only a live key is taken', () => {
    expect(guardedKey({ SHIPPO_API_KEY: LIVE, VERCEL_ENV: 'production', NODE_ENV: 'production' })).toBe(LIVE)
    expect(() => guardedKey({ SHIPPO_API_KEY: TEST, VERCEL_ENV: 'production', NODE_ENV: 'production' })).toThrow(ShippoError)
    expect(() => guardedKey({ VERCEL_ENV: 'production', NODE_ENV: 'production' })).toThrow(ShippoError)
  })

  // The final review's I1: a settings file pulled from Production carries VERCEL_ENV=production and the live key
  test('production is VERCEL_ENV and NODE_ENV both: under `next dev`, or with one of the two, a live key is refused and no request is made', async () => {
    const spy = vi.fn()
    for (const more of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: 'production', NODE_ENV: 'development' }, { NODE_ENV: 'production' }]) {
      expect(() => guardedKey({ SHIPPO_API_KEY: LIVE, ...more })).toThrow(ShippoError)
      await expect(quoteShipment(shipment, undefined, { env: { SHIPPO_API_KEY: LIVE, ...more }, fetch: spy })).rejects.toMatchObject({ kind: 'refused' })
      // and a test key there is a test key outside production
      expect(guardedKey({ SHIPPO_API_KEY: TEST, ...more })).toBe(TEST)
    }
    expect(spy).not.toHaveBeenCalled()
  })

  test('a refused key makes no request at all', async () => {
    const spy = vi.fn()
    for (const env of [{ SHIPPO_API_KEY: LIVE }, { SHIPPO_API_KEY: TEST, VERCEL_ENV: 'production', NODE_ENV: 'production' }, {}]) {
      await expect(quoteShipment(shipment, undefined, { env, fetch: spy })).rejects.toMatchObject({ kind: 'refused' })
    }
    expect(spy).not.toHaveBeenCalled()
  })
})

test('Shippo gets 5 seconds, well under the checkout\'s 8', () => {
  expect(SHIPPO_TIMEOUT_MS).toBe(5_000)
  // Shippo must give up before the checkout does, or a slow carrier costs a local customer the local offer
  expect(SHIPPO_TIMEOUT_MS).toBeLessThan(RATE_BUDGET_MS)
})

describe('cents', () => {
  test('parsed from the text, exactly', () => {
    expect(parseCents('12.10')).toBe(1210)
    expect(parseCents('12.1')).toBe(1210)
    expect(parseCents('12')).toBe(1200)
    expect(parseCents('0.07')).toBe(7)
    expect(parseCents('1.15')).toBe(115) // 1.15 * 100 is 114.99999999999999 as a float
    expect(parseCents('8.20')).toBe(820)
    expect(parseCents('12.100')).toBe(1210)
    expect(parseCents('0')).toBe(0)
    expect(parseCents('99999.99')).toBe(9_999_999)
  })

  test('anything else is not cents', () => {
    for (const bad of ['', ' 12.10', '12.10 ', '12.', '.5', '-1.00', '+1.00', '1e2', '12.105', '12.999', '1,200.00', 'abc', '12.1.1', '123456789.00', 12.1, null, undefined, {}]) {
      expect(parseCents(bad)).toBeNull()
    }
  })
})

describe('the carriers that could not say', () => {
  const said = (source: unknown, code: unknown, text: unknown) => ({ source, code, text })
  test('UPS\'s 10429, by its code or by its words, and a time-out', () => {
    expect(busyCarriers([said('UPS', '10429', 'Hard: Too Many Requests')])).toEqual(['UPS'])
    expect(busyCarriers([said('UPS', 10429, '')])).toEqual(['UPS'])
    expect(busyCarriers([said('UPS', '', 'too many requests')])).toEqual(['UPS'])
    expect(busyCarriers([said('USPS', '', 'USPS: The request timed out.'), said('UPS', '10429', 'Hard: Too Many Requests'), said('UPS', '10429', 'Hard: Too Many Requests')])).toEqual(['USPS', 'UPS'])
  })

  test('a message that says why there is no rate names no one: an account that does not serve the shipment, a refused option, a notice', () => {
    expect(busyCarriers([
      said('Shippo', '', "Carrier account shippo_x_account doesn't support one or more shipment options"),
      said('UPS', '', 'Shipment origin is out of service area for UPS Master account from CA'),
      said('UPS', '111261', 'Hard: The requested option is unavailable with the selected service.'),
      said('UPS', '119070', 'RatedShipmentAlert: A Large Package indicator has automatically been set on applicable package(s).'),
      said('USPS', '', 'An error occurred while processing the request: Bad Request'),
    ])).toEqual([])
  })

  test('what is not a list of messages, a message with no carrier, and a carrier whose name is not a plain short word, name no one', () => {
    expect(busyCarriers(undefined)).toEqual([])
    expect(busyCarriers('Too Many Requests')).toEqual([])
    expect(busyCarriers([null, 'Too Many Requests', said(undefined, '10429', 'Too Many Requests'), said('1 Test St, Austin', '10429', 'Too Many Requests'), said('x'.repeat(40), '10429', '')])).toEqual([])
  })
})

describe('a quote, against the fake Shippo', () => {
  let server: Server
  let env: { [name: string]: string }
  const control = (path: string, body?: unknown) =>
    fetch(`${env.SHIPPO_API_BASE}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
  beforeAll(async () => {
    server = await startFakeShippo(0)
    env = { SHIPPO_API_KEY: TEST, SHIPPO_API_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
  beforeEach(() => control('reset', {}))

  test('rates come back mapped: carrier, service, token, cents, days', async () => {
    const { rates, messages } = await quoteShipment(shipment, undefined, { env })
    expect(messages).toBe(0)
    expect(rates).toEqual([
      { carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 2420, currency: 'USD', estimatedDays: 5 },
      { carrier: 'UPS', service: 'Second Day Air', serviceToken: 'ups_second_day_air', amountCents: 6960, currency: 'USD', estimatedDays: 2 },
      { carrier: 'USPS', service: 'Priority Mail', serviceToken: 'usps_priority', amountCents: 5310, currency: 'USD', estimatedDays: 3 },
    ])
  })

  test('what is sent: the token header, both addresses, the parcels; the customer is only a placeholder, with no phone or email', async () => {
    await quoteShipment(shipment, undefined, { env })
    const [sent] = (await control('requests')) as { auth: string; body: Record<string, Record<string, unknown> & unknown[]> }[]
    expect(sent.auth).toBe(`ShippoToken ${TEST}`)
    expect(sent.body.address_to).toEqual({ name: CUSTOMER_PLACEHOLDER_NAME, street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701', country: 'US', is_residential: true })
    expect(sent.body.address_from).toMatchObject({ name: 'Test Studio', street1: '1 Test St', zip: '90012', country: 'US' })
    expect(sent.body.parcels).toEqual([
      { length: '40', width: '20', height: '8.5', distance_unit: 'in', weight: '35', mass_unit: 'lb' },
      { length: '40', width: '20', height: '8.5', distance_unit: 'in', weight: '35', mass_unit: 'lb' },
    ])
    expect(sent.body.async).toBe(false)
    expect(JSON.stringify(sent.body.address_to)).not.toMatch(/phone|email/)
  })

  test('rates that cannot be used are dropped one by one: not USD, not cents, no service', async () => {
    await control('answer', { mode: 'mixed' })
    const { rates } = await quoteShipment(shipment, undefined, { env })
    expect(rates.map((rate) => `${rate.carrier} ${rate.service}`)).toEqual(['UPS Ground', 'UPS Second Day Air', 'USPS Priority Mail'])
    await control('answer', { mode: 'nonusd' })
    expect((await quoteShipment(shipment, undefined, { env })).rates.map((rate) => rate.service)).toEqual(['Second Day Air', 'Priority Mail'])
  })

  test('no rates is an empty list, not an error', async () => {
    await control('answer', { mode: 'norates' })
    expect(await quoteShipment(shipment, undefined, { env })).toEqual({ rates: [], messages: 0, busy: [] })
    // Shippo's messages (why a carrier gave no rate) are counted, never kept: their text is not in the answer.
    // A carrier that timed out is named busy: it could not say, which is not "no rate for this address"
    await control('answer', { mode: 'noratesbusy' })
    const slow = await quoteShipment(shipment, undefined, { env })
    expect(slow).toEqual({ rates: [], messages: 1, busy: ['UPS'] })
    expect(JSON.stringify(slow)).not.toMatch(/timed/)
  })

  // Seen on Shippo's test key, 2026-12-22: status SUCCESS, no rates, and among 14 messages two of UPS's with code
  // 10429, "Hard: Too Many Requests". The next quote for the same boxes and address priced.
  test('a carrier that answers "too many requests" in place of rates is named busy, once, and its words are not kept', async () => {
    await control('answer', { mode: 'noratestoomany' })
    const answer = await quoteShipment(shipment, undefined, { env })
    expect(answer).toEqual({ rates: [], messages: 4, busy: ['UPS'] })
    expect(JSON.stringify(answer)).not.toMatch(/Too Many|10429|out of service|support/)
  })

  test.each([
    ['error', 'server', 500],
    ['ratelimit', 'rate_limited', 429],
    ['unauthorized', 'unauthorized', 401],
    ['rejected', 'rejected', 400],
    ['malformed', 'malformed', 200],
    ['notjson', 'malformed', 200],
  ] as const)('%s is classed %s', async (mode, kind, status) => {
    await control('answer', { mode })
    const error = await quoteShipment(shipment, undefined, { env }).catch((e) => e)
    expect(error).toBeInstanceOf(ShippoError)
    expect(error).toMatchObject({ kind, status })
    // The class and the status are all that is said: no text of Shippo's, no key, no address
    expect(failureClass(error)).toBe(`Shippo: ${kind} (${status})`)
    expect(JSON.stringify(error) + String(error.message) + String(error.stack).split('\n')[0]).not.toMatch(/fake|Test St|Austin|shippo_test/)
  })

  test('a slow answer is a timeout; a caller who gives up is aborted', async () => {
    await control('answer', { mode: 'ok', delayMs: 400 })
    await expect(quoteShipment(shipment, undefined, { env, timeoutMs: 50 })).rejects.toMatchObject({ kind: 'timeout' })
    const gone = new AbortController()
    const asked = quoteShipment(shipment, gone.signal, { env })
    setTimeout(() => gone.abort(), 30)
    await expect(asked).rejects.toMatchObject({ kind: 'aborted' })
    const already = AbortSignal.abort()
    await expect(quoteShipment(shipment, already, { env })).rejects.toMatchObject({ kind: 'aborted' })
  })

  test('no one answering is a network failure', async () => {
    await expect(quoteShipment(shipment, undefined, { env: { SHIPPO_API_KEY: TEST, SHIPPO_API_BASE: 'http://127.0.0.1:1' } })).rejects.toMatchObject({ kind: 'network' })
  })

  test('the fake is used only with a test key outside production: otherwise the call goes to Shippo itself', async () => {
    const spy = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ rates: [] }), { status: 200 }))
    await quoteShipment(shipment, undefined, { env: { SHIPPO_API_KEY: LIVE, VERCEL_ENV: 'production', NODE_ENV: 'production', SHIPPO_API_BASE: env.SHIPPO_API_BASE }, fetch: spy })
    await quoteShipment(shipment, undefined, { env: { SHIPPO_API_KEY: TEST, SHIPPO_API_BASE: 'https://evil.example/' }, fetch: spy })
    expect(spy.mock.calls.map((call) => call[0])).toEqual(['https://api.goshippo.com/shipments/', 'https://api.goshippo.com/shipments/'])
  })
})
