// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startFakeShippo } from '../../scripts/fakeShippo'
import type { ShippingSettings } from '@/settings/shippingValues'
import { priceShipping } from './priceShipping'
import type { RateAddress } from './rates'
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
  const result = await priceShipping({ lines, address: hostile, settings: settings(), quote: real(), log: (text) => logged.push(text) })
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
  const result = await priceShipping({ lines, address: pasadena, settings: local, quote: real(60), log: (text) => logged.push(text) })
  expect(result).toEqual([{ kind: 'local_delivery', label: 'Local delivery', amountCents: 2500 }])
  expect(logged).toEqual(['Shipping rates: the carrier could not be asked: Shippo: timeout'])
  // Outside the radius the same slow carrier is no_rates
  const austin: RateAddress = { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
  expect(await priceShipping({ lines, address: austin, settings: local, quote: real(60) })).toBe('no_rates')
})
