import type { TaxSettings } from './elementsSession'
import { requestFingerprint } from './fingerprint'
import { CARRIER_SHIPPING_TAX_CODE, SESSION_SECONDS, TAXED_DELIVERY_TAX_CODE, sessionRequest, type SessionOrder } from './session'
import { ORDER_RETURN_KIND, orderReturnUrl, orderSessionRequest, orderShippingPart } from './orderSession'

// Every id, token and address here is invented
const STATUS = 'unitInventedStatusTokenAAAAAAAAA'
const SITE = 'https://www.site.test'
const NOW = new Date('2026-12-21T18:00:00Z')
const AT = { siteUrl: SITE, statusToken: STATUS, now: NOW }
const TO = { name: 'Test Customer', address: { line1: '1 Test St', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' as const } }

const order: SessionOrder = {
  id: 'order-1',
  customerEmail: 'typed@example.test',
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 4_180,
  items: [
    { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
    { title: 'Custom shelf', quantity: 1, unitCents: 120_000 },
  ],
}
const OFF: TaxSettings = { tax: false, pickupLocation: null }
const ON: TaxSettings = { tax: true, pickupLocation: 'taxloc_unit' }

describe('orderSessionRequest', () => {
  it("is the website's own-page kind of session, named for the order and never for a checkout", () => {
    const request = orderSessionRequest(order, OFF, AT)
    expect(request.mode).toBe('payment')
    expect(request.ui_mode).toBe('elements')
    expect(request.client_reference_id).toBe('order-1')
    // No `checkout_id`: that key sends a session's events down the website checkout's path, which makes an order
    expect(request.metadata).toEqual({ order_id: 'order-1', delivery_cents: '12500' })
    expect(request.payment_intent_data).toEqual({ metadata: { order_id: 'order-1' } })
    expect(JSON.stringify(request)).not.toContain('checkout_id')
    expect(request.adaptive_pricing).toEqual({ enabled: false })
  })

  it("charges the order's lines exactly as the pay page does, with the tax switch off, on, and on for a pickup", () => {
    const pay = { baseUrl: 'https://admin.example.com', token: 'e2eInventedPayTokenAAA', now: NOW }
    for (const settings of [OFF, ON]) {
      for (const delivery of ['shipping', 'local_delivery', 'pickup'] as const) {
        const one = { ...order, delivery }
        expect(orderSessionRequest(one, settings, AT).line_items).toEqual(sessionRequest(one, settings, pay).line_items)
      }
    }
  })

  it('with the tax switch off the typed tax is a last line named Sales tax, and none when there is no tax', () => {
    const lines = orderSessionRequest(order, OFF, AT).line_items
    expect(lines).toHaveLength(3)
    expect(lines[2]).toEqual({ price_data: { currency: 'usd', unit_amount: 4_180, product_data: { name: 'Sales tax' } }, quantity: 1 })
    expect(orderSessionRequest({ ...order, taxCents: 0 }, OFF, AT).line_items).toHaveLength(2)
    expect(orderSessionRequest(order, OFF, AT).automatic_tax).toBeUndefined()
  })

  it('with the tax switch on Stripe works the tax out and the typed tax is not charged', () => {
    const request = orderSessionRequest(order, ON, AT)
    expect(request.automatic_tax).toEqual({ enabled: true })
    expect(request.line_items).toHaveLength(2)
  })

  it('a delivery is made with no option and an address only this server can set, so it cannot be paid before the shipping call', () => {
    for (const delivery of ['shipping', 'local_delivery'] as const) {
      const request = orderSessionRequest({ ...order, delivery }, OFF, AT)
      expect(request.shipping_options).toBeUndefined()
      expect(request.shipping_address_collection).toEqual({ allowed_countries: ['US'] })
      expect(request.permissions).toEqual({ update_shipping_details: 'server_only' })
    }
  })

  it("a pickup takes no address and has one option, Pickup, at the order's own amount", () => {
    const request = orderSessionRequest({ ...order, delivery: 'pickup', shippingCents: 0 }, ON, AT)
    expect(request.shipping_address_collection).toBeUndefined()
    expect(request.permissions).toBeUndefined()
    expect(request.shipping_options).toEqual([
      { shipping_rate_data: { type: 'fixed_amount', display_name: 'Pickup', fixed_amount: { amount: 0, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: TAXED_DELIVERY_TAX_CODE } },
    ])
    const charged = orderSessionRequest({ ...order, delivery: 'pickup', shippingCents: 2_500 }, OFF, AT)
    expect(charged.shipping_options?.[0].shipping_rate_data.fixed_amount.amount).toBe(2_500)
  })

  // Seen on real Stripe (the proof of 2026-12-22): as an option, a pickup's typed amount was taxed by the card's
  // billing ZIP, not at the studio. A line can name the studio's tax location; an option cannot
  it("a pickup's typed amount, with the tax switch on, is a last line named Pickup taxed at the studio, and there is no option", () => {
    const typed = { ...order, delivery: 'pickup' as const, shippingCents: 2_500 }
    const request = orderSessionRequest(typed, ON, AT)
    expect(request.line_items).toHaveLength(3)
    expect(request.line_items[2]).toEqual({
      price_data: { currency: 'usd', unit_amount: 2_500, product_data: { name: 'Pickup', tax_details: { tax_code: TAXED_DELIVERY_TAX_CODE, performance_location: 'taxloc_unit' } }, tax_behavior: 'exclusive' },
      quantity: 1,
    })
    // Every line of the session names the studio: nothing of a pickup is left to the card's address
    for (const line of request.line_items) expect(line.price_data.product_data.tax_details?.performance_location).toBe('taxloc_unit')
    // No option, no address, nothing only this server may set: a plain session whose lines are all of it
    expect(request).not.toHaveProperty('shipping_options')
    expect(request).not.toHaveProperty('shipping_address_collection')
    expect(request).not.toHaveProperty('permissions')
    // The typed amount is still named for the fingerprint, so a changed amount is a new session
    expect(request.metadata.delivery_cents).toBe('2500')
    // And it is the pay page's own lines, as every other order's are
    expect(request.line_items).toEqual(sessionRequest(typed, ON, { baseUrl: 'https://admin.example.com', token: 'e2eInventedPayTokenAAA', now: NOW }).line_items)
  })

  it('with the tax switch off, or at no charge, a pickup is as it was: the amount is the option, and no line is added', () => {
    const off = orderSessionRequest({ ...order, delivery: 'pickup', shippingCents: 2_500 }, OFF, AT)
    expect(off.shipping_options?.[0].shipping_rate_data.fixed_amount.amount).toBe(2_500)
    expect(off.line_items.map((line) => line.price_data.product_data.name)).toEqual(['Tiled side table', 'Custom shelf', 'Sales tax'])
    const free = orderSessionRequest({ ...order, delivery: 'pickup', shippingCents: 0 }, ON, AT)
    expect(free.line_items).toHaveLength(2)
    expect(free.shipping_options?.[0].shipping_rate_data.fixed_amount.amount).toBe(0)
  })

  it('a pickup with the tax switch on and no tax location is never built', () => {
    expect(() => orderSessionRequest({ ...order, delivery: 'pickup' }, { tax: true, pickupLocation: null }, AT)).toThrow('A pickup needs the tax location.')
  })

  it('takes no discount code, leaves bank debit to the account as the pay page does, and keeps Link off', () => {
    const request = orderSessionRequest(order, ON, AT) as Record<string, unknown>
    expect(request.allow_promotion_codes).toBeUndefined()
    expect(request.discounts).toBeUndefined()
    expect(request.excluded_payment_method_types).toBeUndefined()
    expect(request.payment_method_types).toBeUndefined()
    expect(request.wallet_options).toEqual({ link: { display: 'never' } })
  })

  it("puts no email on the session, even when the office typed one: the page asks for it", () => {
    const request = orderSessionRequest(order, OFF, AT)
    expect(JSON.stringify(request)).not.toContain('typed@example.test')
    expect((request as Record<string, unknown>).customer_email).toBeUndefined()
  })

  it("returns the customer to the site's done page by the order's status token, with the word order", () => {
    const request = orderSessionRequest(order, OFF, AT)
    expect(request.return_url).toBe(`${SITE}/checkout/done?t=${STATUS}&kind=order`)
    expect(ORDER_RETURN_KIND).toBe('order')
    expect(orderReturnUrl('http://127.0.0.1:3000/', STATUS)).toBe(`http://127.0.0.1:3000/checkout/done?t=${STATUS}&kind=order`)
  })

  it("names every amount the customer pays, so the request's fingerprint moves with any of them: a line, the typed tax, the delivery amount", () => {
    const print = (one: SessionOrder, settings = OFF) => requestFingerprint(orderSessionRequest(one, settings, AT), '2026-11-18.unit')
    const base = print(order)
    expect(print({ ...order })).toBe(base)
    // A delivery's session holds no shipping option when it is made: the amount is in its metadata
    expect(print({ ...order, shippingCents: 12_501 })).not.toBe(base)
    expect(print({ ...order, taxCents: 4_181 })).not.toBe(base)
    expect(print({ ...order, items: [{ ...order.items[0], unitCents: 45_001 }, order.items[1]] })).not.toBe(base)
    expect(print({ ...order, items: [{ ...order.items[0], quantity: 3 }, order.items[1]] })).not.toBe(base)
    expect(print({ ...order, delivery: 'local_delivery' })).toBe(base)
    expect(print({ ...order, delivery: 'pickup' })).not.toBe(base)
    expect(print(order, ON)).not.toBe(base)
    expect(requestFingerprint(orderSessionRequest(order, OFF, { ...AT, statusToken: 'unitInventedStatusTokenBBBBBBBBB' }), '2026-11-18.unit')).not.toBe(base)
    // The clock is not content
    expect(requestFingerprint(orderSessionRequest(order, OFF, { ...AT, now: new Date(NOW.getTime() + 60_000) }), '2026-11-18.unit')).toBe(base)
  })

  it('lasts 23 hours, as a pay page session', () => {
    expect(orderSessionRequest(order, OFF, AT).expires_at).toBe(NOW.getTime() / 1000 + SESSION_SECONDS)
  })

  it('throws, so nothing is sent, for a bad status token, a site address that is not http(s), no line, or more lines than Stripe takes', () => {
    expect(() => orderSessionRequest(order, OFF, { ...AT, statusToken: 'short' })).toThrow('Not a status token.')
    expect(() => orderSessionRequest(order, OFF, { ...AT, siteUrl: 'ftp://site.test' })).toThrow('The site address is not http(s).')
    expect(() => orderSessionRequest({ ...order, items: [] }, OFF, AT)).toThrow('An order needs a line.')
    const many = Array.from({ length: 100 }, (_, at) => ({ title: `Line ${at}`, quantity: 1, unitCents: 100 }))
    expect(() => orderSessionRequest({ ...order, items: many }, OFF, AT)).toThrow('Stripe takes at most 100 lines.')
    expect(() => orderSessionRequest({ ...order, items: many }, ON, AT)).not.toThrow()
  })
})

describe('orderShippingPart', () => {
  it("sends the address with exactly one option: the order's typed amount under its delivery's name", () => {
    const part = orderShippingPart(order, TO, OFF)
    expect(part.collected_information.shipping_details).toEqual({ name: 'Test Customer', address: { line1: '1 Test St', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' } })
    expect(part.shipping_options).toEqual([{ shipping_rate_data: { type: 'fixed_amount', display_name: 'Shipping', fixed_amount: { amount: 12_500, currency: 'usd' } } }])
  })

  it('names a local delivery so, and sends a $0 amount as $0', () => {
    const part = orderShippingPart({ ...order, delivery: 'local_delivery', shippingCents: 0 }, TO, OFF)
    expect(part.shipping_options[0].shipping_rate_data.display_name).toBe('Local delivery')
    expect(part.shipping_options[0].shipping_rate_data.fixed_amount.amount).toBe(0)
  })

  it("with the tax switch on the charge carries the taxed code, never the carrier's: the office typed the amount", () => {
    for (const delivery of ['shipping', 'local_delivery'] as const) {
      const [option] = orderShippingPart({ ...order, delivery }, TO, ON).shipping_options
      expect(option.shipping_rate_data.tax_code).toBe(TAXED_DELIVERY_TAX_CODE)
      expect(option.shipping_rate_data.tax_code).not.toBe(CARRIER_SHIPPING_TAX_CODE)
      expect(option.shipping_rate_data.tax_behavior).toBe('exclusive')
    }
  })

  it('is never built for a pickup: a pickup takes no address', () => {
    expect(() => orderShippingPart({ ...order, delivery: 'pickup' }, TO, OFF)).toThrow('A pickup takes no address.')
  })
})
