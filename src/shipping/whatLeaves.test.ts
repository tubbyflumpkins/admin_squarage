// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startFakeShippo } from '../../scripts/fakeShippo'
import type { ShippingSettings } from '@/settings/shippingValues'
import { priceShipping } from './priceShipping'
import { BUSY_WAIT_MS, RatesUnknown, type RateAddress } from './rates'
import { quoteShipment, type ShippoQuote } from './shippo'

// The rule with the real quoteShipment, against the fake Shippo

const box = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const lines = [{ quantity: 1, shipping: { kind: 'parcel' as const, boxes: [box, box] } }]
const shipFrom = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }
const settings = (over: Partial<ShippingSettings> = {}): ShippingSettings => ({ shipFrom, localDelivery: null, handling: { cents: 0 }, ...over })

let server: Server
let base: string
const env = () => ({ SHIPPO_API_KEY: 'shippo_test_fakekey123', SHIPPO_API_BASE: base })
const control = (path: string, body?: unknown) => fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const real = (timeoutMs?: number): ShippoQuote => (shipment, signal) => quoteShipment(shipment, signal, { env: env(), timeoutMs })

beforeAll(async () => {
  server = await startFakeShippo(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(() => control('reset', {}))

test('a hostile address object: the recorded request holds only the allowed fields and no name, email or phone of the customer', async () => {
  const hostile = {
    line1: '2 Test Ave', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US',
    name: 'Pat Q. Customer', email: 'pat@example.com', phone: '555 0199', company: 'Pat Co', metadata: 'pat@example.com',
    address: { name: 'Pat Q. Customer' }, shipTo: { name: 'Pat Q. Customer', phone: '555 0199' }, customer_email: 'pat@example.com',
  } as unknown as RateAddress
  const logged: string[] = []
  const result = await priceShipping({ lines, subtotalCents: 50_000, address: hostile, settings: settings(), quote: real(), log: (text) => logged.push(text) })
  expect(result).not.toBe('no_rates')

  const [recorded, ...more] = (await control('requests')) as { auth: string; body: Record<string, unknown> }[]
  expect(more).toEqual([])
  const body = recorded.body as { address_from: Record<string, unknown>; address_to: Record<string, unknown>; parcels: Record<string, unknown>[]; async: boolean }
  expect(Object.keys(body).sort()).toEqual(['address_from', 'address_to', 'async', 'parcels'])
  expect(body.address_to).toEqual({ name: 'Customer', street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701', country: 'US', is_residential: true })
  expect(Object.keys(body.address_from).sort()).toEqual(['city', 'country', 'name', 'phone', 'state', 'street1', 'zip'])
  for (const parcel of body.parcels) expect(Object.keys(parcel).sort()).toEqual(['distance_unit', 'height', 'length', 'mass_unit', 'weight', 'width'])
  // Only the studio's own phone is anywhere in what was sent
  const sent = JSON.stringify(recorded.body)
  for (const private_ of ['Pat', 'pat@', 'example.com', '555 0199', 'Pat Co', 'email', 'metadata']) expect(sent).not.toContain(private_)
  expect(sent.match(/555/g)).toHaveLength(1)
  expect(logged).toEqual([])
})

test('a slow Shippo (past its own timeout) costs no one the local offer', async () => {
  await control('answer', { mode: 'ok', delayMs: 500 })
  const local = settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 2500 } })
  const pasadena: RateAddress = { line1: '1 Test St', city: 'Pasadena', state: 'CA', postal_code: '91101', country: 'US' }
  const logged: string[] = []
  const result = await priceShipping({ lines, subtotalCents: 50_000, address: pasadena, settings: local, quote: real(60), log: (text) => logged.push(text) })
  expect(result).toEqual([{ kind: 'local_delivery', label: 'Local delivery', amountCents: 2500 }])
  expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 1). Try 1: the carrier could not be asked: Shippo: timeout.'])
  // Outside the radius the same slow carrier leaves the rates not known: never no_rates, which would blame the address
  const austin: RateAddress = { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
  await expect(priceShipping({ lines, subtotalCents: 50_000, address: austin, settings: local, quote: real(60) })).rejects.toBeInstanceOf(RatesUnknown)
})

// The second try, with the real quoteShipment against the fake Shippo: how many requests leave, and what is written
test('a carrier with nothing to offer is asked twice and never three times; a 5xx too; a 4xx once; the line holds counts only', async () => {
  const austin: RateAddress = { line1: '2 Test Ave', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
  const budget = { leftMs: () => 8_000 }
  const asked = async (mode: string) => {
    await control('reset', {})
    await control('answer', { mode })
    const logged: string[] = []
    const waits: number[] = []
    const result = await priceShipping({ lines, subtotalCents: 50_000, address: austin, settings: settings(), quote: real(), budget, wait: async (ms) => { waits.push(ms) }, log: (text) => logged.push(text) }).catch((error: unknown) => (error instanceof RatesUnknown ? 'unknown' : Promise.reject(error)))
    return { result, logged, waits, requests: ((await control('requests')) as unknown[]).length }
  }
  // Shippo answers with no rates and nothing said: two requests at once, and it is no_rates
  const none = await asked('norates')
  expect(none).toMatchObject({ result: 'no_rates', requests: 2, waits: [] })
  expect(none.logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages 0. Try 2: rates none, messages 0.'])
  // Shippo answers with no rates and a carrier's message that it timed out, or that it is asked too often: two
  // requests with a wait between, the message counted and not read, and the rates are not known
  for (const [mode, messages] of [['noratesbusy', 1], ['noratestoomany', 4]] as const) {
    const busy = await asked(mode)
    expect(busy, mode).toMatchObject({ result: 'unknown', requests: 2, waits: [BUSY_WAIT_MS] })
    expect(busy.logged).toEqual([`Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages ${messages}, the carrier was busy. Try 2: rates none, messages ${messages}, the carrier was busy.`])
    expect(busy.logged[0]).not.toMatch(/timed|Too Many|10429|Test Ave|Apt|Austin|78701|TX|shp_|rate_/)
  }
  const down = await asked('error')
  expect(down).toMatchObject({ result: 'unknown', requests: 2, waits: [] })
  expect(down.logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: the carrier could not be asked: Shippo: server (500). Try 2: the carrier could not be asked: Shippo: server (500).'])
  for (const mode of ['rejected', 'unauthorized']) expect(await asked(mode), mode).toMatchObject({ result: 'no_rates', requests: 1 })
  expect(await asked('ratelimit')).toMatchObject({ result: 'unknown', requests: 1, waits: [] })
  // and with rates on the first answer, one request
  const fine = await asked('ok')
  expect(fine.result).not.toBe('no_rates')
  expect(fine).toMatchObject({ requests: 1, logged: [] })
})
