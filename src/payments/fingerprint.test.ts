// @vitest-environment node
import { FINGERPRINT_KEY, fingerprinted, requestFingerprint } from './fingerprint'
import { sessionRequest, type SessionOrder } from './session'

const order: SessionOrder = {
  id: 'order-1',
  customerEmail: '',
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 0,
  items: [{ title: 'Tiled side table', quantity: 2, unitCents: 45_000 }],
}
const at = { baseUrl: 'https://admin.example.com', token: 'AbCdEfGhIjKlMnOpQrStUv', now: new Date('2026-12-14T18:00:00Z') }
/** The Stripe API version the requests here are made with (invented). */
const VERSION = '2026-11-18.unitInvented'
const request = (over: Partial<SessionOrder> = {}, settings: { tax: boolean; pickupLocation?: string | null } = { tax: true }) => sessionRequest({ ...order, ...over }, settings, at)

test('the same request, built again at another time, has the same fingerprint: expires_at is left out', () => {
  const later = sessionRequest(order, { tax: true }, { ...at, now: new Date('2026-12-15T09:30:00Z') })
  expect(requestFingerprint(later, VERSION)).toBe(requestFingerprint(request(), VERSION))
  expect(requestFingerprint(request(), VERSION)).toMatch(/^[0-9a-f]{64}$/)
})

test('key order does not matter: the fingerprint is of the request\'s content', () => {
  const built = request()
  const reordered = Object.fromEntries(Object.entries(built).reverse()) as typeof built
  expect(requestFingerprint(reordered, VERSION)).toBe(requestFingerprint(built, VERSION))
})

test('anything else that changes changes it: a line, the shipping, the delivery, the tax switch, a code, the pickup location', () => {
  const base = requestFingerprint(request(), VERSION)
  expect(requestFingerprint(request({ items: [{ title: 'Tiled side table', quantity: 3, unitCents: 45_000 }] }), VERSION)).not.toBe(base)
  expect(requestFingerprint(request({ shippingCents: 12_600 }), VERSION)).not.toBe(base)
  expect(requestFingerprint(request({ delivery: 'local_delivery' }), VERSION)).not.toBe(base)
  expect(requestFingerprint(request({}, { tax: false }), VERSION)).not.toBe(base)
  const built = request()
  const otherCode = { ...built, shipping_options: [{ shipping_rate_data: { ...built.shipping_options![0].shipping_rate_data, tax_code: 'txcd_92010001' } }] }
  expect(requestFingerprint(otherCode, VERSION)).not.toBe(base)
  const pickup = (place: string) => requestFingerprint(request({ delivery: 'pickup' }, { tax: true, pickupLocation: place }), VERSION)
  expect(pickup('taxloc_' + 'unitInventedOne')).not.toBe(pickup('taxloc_' + 'unitInventedTwo'))
})

test('fingerprinted: the fingerprint in the session metadata under its one key; order_id and the payment intent metadata untouched; its own key is not part of what it hashes', () => {
  const built = request()
  const sent = fingerprinted(built, VERSION)
  expect(FINGERPRINT_KEY).toBe('request_fingerprint')
  expect(sent.metadata).toEqual({ order_id: 'order-1', request_fingerprint: requestFingerprint(built, VERSION) })
  expect(sent.payment_intent_data).toEqual({ metadata: { order_id: 'order-1' } })
  expect(requestFingerprint(sent, VERSION)).toBe(requestFingerprint(built, VERSION))
  expect({ ...sent, metadata: built.metadata }).toEqual(built)
})

test('the Stripe API version the request is made with is part of it: a version bump alone changes the fingerprint', () => {
  const built = request()
  expect(requestFingerprint(built, '2026-11-18.endive')).toBe(requestFingerprint(built, '2026-11-18.endive'))
  expect(requestFingerprint(built, '2027-01-27.later')).not.toBe(requestFingerprint(built, '2026-11-18.endive'))
  expect(fingerprinted(built, '2027-01-27.later').metadata.request_fingerprint).not.toBe(fingerprinted(built, '2026-11-18.endive').metadata.request_fingerprint)
  // The version is not sent as part of the request: only the fingerprint differs
  expect({ ...fingerprinted(built, '2027-01-27.later'), metadata: built.metadata }).toEqual(built)
})
