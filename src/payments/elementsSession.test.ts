// @vitest-environment node
import { elementsFingerprint, elementsFingerprinted, FINGERPRINT_KEY } from './fingerprint'
import { linesHash } from '@/store/linesHash'
import { elementsLineItems, elementsSessionRequest, linesPart, returnUrl, shippingOption, shippingPart, type ElementsCheckout } from './elementsSession'
import { INTEGRATION_IDENTIFIER, PRODUCT_NAME_MAX } from './session'

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'
const SITE = 'https://www.example.com'
const EXPIRES = new Date('2026-12-16T14:00:00Z')
const LOCATION = 'taxloc_studio'
const on = { tax: true, pickupLocation: LOCATION }
const off = { tax: false, pickupLocation: LOCATION }

const checkout: ElementsCheckout = {
  kind: 'cart',
  checkoutId: 'checkout-1',
  orderId: 'order-1',
  statusToken: TOKEN,
  delivery: 'ship',
  lines: [
    { variantId: 'variant-1', productId: 'product-1', title: 'Side table', variantTitle: 'Oak / Large', quantity: 2, unitCents: 12_000 },
    { variantId: 'variant-2', productId: 'product-2', title: 'Stool', variantTitle: 'Default Title', quantity: 1, unitCents: 4_500 },
  ],
  expiresAt: EXPIRES,
}
const pickup: ElementsCheckout = { ...checkout, delivery: 'pickup' }
const at = { siteUrl: SITE }

test('a delivery with tax on, field by field: the design\'s shape, with no shipping option at creation', () => {
  expect(elementsSessionRequest(checkout, on, at)).toEqual({
    mode: 'payment',
    ui_mode: 'elements',
    integration_identifier: INTEGRATION_IDENTIFIER,
    line_items: [
      { price_data: { currency: 'usd', unit_amount: 12_000, tax_behavior: 'exclusive', product_data: { name: 'Side table, Oak / Large', tax_code: 'txcd_99999999' } }, quantity: 2 },
      { price_data: { currency: 'usd', unit_amount: 4_500, tax_behavior: 'exclusive', product_data: { name: 'Stool', tax_code: 'txcd_99999999' } }, quantity: 1 },
    ],
    automatic_tax: { enabled: true },
    adaptive_pricing: { enabled: false },
    allow_promotion_codes: true,
    shipping_address_collection: { allowed_countries: ['US'] },
    permissions: { update_shipping_details: 'server_only' },
    excluded_payment_method_types: ['us_bank_account'],
    wallet_options: { link: { display: 'never' } },
    return_url: `https://www.example.com/checkout/done?t=${TOKEN}`,
    client_reference_id: 'order-1',
    metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: linesHash(checkout.lines) },
    payment_intent_data: { metadata: { order_id: 'order-1', checkout_id: 'checkout-1' } },
    expires_at: Math.floor(EXPIRES.getTime() / 1000),
  })
})

test('a delivery with tax off: no automatic tax, no tax code, no tax behaviour; everything else the same', () => {
  const request = elementsSessionRequest(checkout, off, at)
  expect(request.automatic_tax).toBeUndefined()
  expect(request.line_items).toEqual([
    { price_data: { currency: 'usd', unit_amount: 12_000, product_data: { name: 'Side table, Oak / Large' } }, quantity: 2 },
    { price_data: { currency: 'usd', unit_amount: 4_500, product_data: { name: 'Stool' } }, quantity: 1 },
  ])
  expect({ ...request, line_items: [] }).toEqual({ ...elementsSessionRequest(checkout, on, at), line_items: [], automatic_tax: undefined })
})

test('a pickup with tax on, field by field: no address, no permissions, one $0 Pickup option, each line taxed at the studio', () => {
  expect(elementsSessionRequest(pickup, on, at)).toEqual({
    mode: 'payment',
    ui_mode: 'elements',
    integration_identifier: INTEGRATION_IDENTIFIER,
    line_items: [
      { price_data: { currency: 'usd', unit_amount: 12_000, tax_behavior: 'exclusive', product_data: { name: 'Side table, Oak / Large', tax_details: { tax_code: 'txcd_99999999', performance_location: LOCATION } } }, quantity: 2 },
      { price_data: { currency: 'usd', unit_amount: 4_500, tax_behavior: 'exclusive', product_data: { name: 'Stool', tax_details: { tax_code: 'txcd_99999999', performance_location: LOCATION } } }, quantity: 1 },
    ],
    automatic_tax: { enabled: true },
    adaptive_pricing: { enabled: false },
    allow_promotion_codes: true,
    shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', display_name: 'Pickup', fixed_amount: { amount: 0, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010000' } }],
    excluded_payment_method_types: ['us_bank_account'],
    wallet_options: { link: { display: 'never' } },
    return_url: `https://www.example.com/checkout/done?t=${TOKEN}`,
    client_reference_id: 'order-1',
    metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: linesHash(checkout.lines) },
    payment_intent_data: { metadata: { order_id: 'order-1', checkout_id: 'checkout-1' } },
    expires_at: Math.floor(EXPIRES.getTime() / 1000),
  })
})

test('a pickup with tax off: the Pickup option and the lines carry no tax field', () => {
  const request = elementsSessionRequest(pickup, off, at)
  expect(request.automatic_tax).toBeUndefined()
  expect(request.shipping_options).toEqual([{ shipping_rate_data: { type: 'fixed_amount', display_name: 'Pickup', fixed_amount: { amount: 0, currency: 'usd' } } }])
  expect(request.line_items[0]).toEqual({ price_data: { currency: 'usd', unit_amount: 12_000, product_data: { name: 'Side table, Oak / Large' } }, quantity: 2 })
  expect(request.shipping_address_collection).toBeUndefined()
  expect(request.permissions).toBeUndefined()
})

test('Adaptive Pricing is switched off on every shape, so the Dashboard never decides the currency a customer pays in', () => {
  for (const settings of [on, off]) {
    for (const shape of [checkout, pickup]) {
      // Sent, and false: left out, Stripe falls back to the Dashboard's setting
      expect(elementsSessionRequest(shape, settings, at).adaptive_pricing).toEqual({ enabled: false })
    }
  }
})

test('never in any shape: a list of payment methods, a receipt email, a customer email, or a shipping option on a delivery', () => {
  for (const settings of [on, off]) {
    for (const shape of [checkout, pickup]) {
      const request = elementsSessionRequest(shape, settings, at) as unknown as Record<string, unknown>
      expect(request).not.toHaveProperty('payment_method_types')
      expect(request).not.toHaveProperty('customer_email')
      expect(request.payment_intent_data).not.toHaveProperty('receipt_email')
      expect(Object.keys(request.payment_intent_data as object)).toEqual(['metadata'])
      if (shape.delivery === 'ship') expect(request).not.toHaveProperty('shipping_options')
      // an embedded-only field would be refused in this mode
      expect(request).not.toHaveProperty('branding_settings')
    }
  }
})

test('it throws, and sends nothing, for no line, a bad token, a bad site address, a long id, and a taxed pickup with no location', () => {
  expect(() => elementsSessionRequest({ ...checkout, lines: [] }, on, at)).toThrow('needs a line')
  expect(() => elementsSessionRequest({ ...checkout, statusToken: 'short' }, on, at)).toThrow('Not a status token')
  expect(() => elementsSessionRequest(checkout, on, { siteUrl: 'ftp://www.example.com' })).toThrow('not http(s)')
  expect(() => elementsSessionRequest(checkout, on, { siteUrl: 'not an address' })).toThrow()
  expect(() => elementsSessionRequest({ ...checkout, orderId: 'x'.repeat(201) }, on, at)).toThrow('too long')
  expect(() => elementsSessionRequest(pickup, { tax: true, pickupLocation: null }, at)).toThrow('tax location')
  // tax off: the location is not read
  expect(elementsSessionRequest(pickup, { tax: false, pickupLocation: null }, at).line_items).toHaveLength(2)
})

test('the return address is the site\'s origin, the done page and the token, whatever path the site address carries', () => {
  expect(returnUrl('http://127.0.0.1:3000/', TOKEN)).toBe(`http://127.0.0.1:3000/checkout/done?t=${TOKEN}`)
  expect(returnUrl('https://www.example.com/some/path?x=1', TOKEN)).toBe(`https://www.example.com/checkout/done?t=${TOKEN}`)
})

test('a long name is cut to what Stripe takes', () => {
  const [line] = elementsLineItems([{ title: 'x'.repeat(PRODUCT_NAME_MAX + 10), variantTitle: 'Default Title', quantity: 1, unitCents: 100 }], 'ship', on)
  expect(line.price_data.product_data.name).toHaveLength(PRODUCT_NAME_MAX)
})

test('a shipping option\'s tax code, by what the charge is: a carrier\'s price at cost is not taxed, every other delivery charge is', () => {
  const code = (draft: Parameters<typeof shippingOption>[0]) => shippingOption(draft, { tax: true }).shipping_rate_data.tax_code
  expect(code({ kind: 'carrier', label: 'UPS Ground', amountCents: 6_200, handlingCents: 0 })).toBe('txcd_92010001')
  expect(code({ kind: 'carrier', label: 'UPS Ground', amountCents: 6_925, handlingCents: 725 })).toBe('txcd_92010000')
  // the dev-only flat test rate says nothing of handling: taxed
  expect(code({ kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1_500 })).toBe('txcd_92010000')
  expect(code({ kind: 'local_delivery', label: 'Local delivery', amountCents: 2_000 })).toBe('txcd_92010000')
  expect(code({ kind: 'local_delivery', label: 'Local delivery', amountCents: 0 })).toBe('txcd_92010000')
  expect(code({ kind: 'freight', label: 'Freight delivery', amountCents: 30_000 })).toBe('txcd_92010000')
  expect(code({ kind: 'fixed', label: 'Shipping', amountCents: 4_000 })).toBe('txcd_92010000')
  expect(code({ kind: 'free', label: 'Free shipping', amountCents: 0 })).toBe('txcd_92010000')
  expect(code({ kind: 'pickup', label: 'Pickup', amountCents: 0 })).toBe('txcd_92010000')
  // tax off: no code and no behaviour, whatever the kind
  for (const kind of ['carrier', 'local_delivery', 'freight', 'fixed', 'free', 'pickup'] as const) {
    const rate = shippingOption({ kind, label: 'x', amountCents: 100, handlingCents: 0 }, { tax: false }).shipping_rate_data
    expect(rate).not.toHaveProperty('tax_code')
    expect(rate).not.toHaveProperty('tax_behavior')
  }
  // the handling amount is read, never sent
  expect(JSON.stringify(shippingOption({ kind: 'carrier', label: 'UPS Ground', amountCents: 6_200, handlingCents: 0 }, { tax: true }))).not.toContain('handling')
})

test('a shipping option: the label, the amount, the shipping tax code only with tax on, the days only when known', () => {
  expect(shippingOption({ kind: 'carrier', label: 'UPS Ground', amountCents: 6_200, minDays: 3, maxDays: 5 }, { tax: true })).toEqual({
    shipping_rate_data: {
      type: 'fixed_amount', display_name: 'UPS Ground', fixed_amount: { amount: 6_200, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010000',
      delivery_estimate: { minimum: { unit: 'business_day', value: 3 }, maximum: { unit: 'business_day', value: 5 } },
    },
  })
  expect(shippingOption({ kind: 'local_delivery', label: 'Local delivery', amountCents: 4_500 }, { tax: false })).toEqual({
    shipping_rate_data: { type: 'fixed_amount', display_name: 'Local delivery', fixed_amount: { amount: 4_500, currency: 'usd' } },
  })
  expect(shippingOption({ kind: 'carrier', label: 'Post', amountCents: 1, maxDays: 7 }, { tax: false }).shipping_rate_data.delivery_estimate).toEqual({ maximum: { unit: 'business_day', value: 7 } })
})

const to = { name: 'Test Person', address: { line1: '1 Test St', line2: '', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' as const } }

test('the shipping update carries the address and the offers together, in the order given', () => {
  const part = shippingPart(to, [{ kind: 'local_delivery', label: 'Local delivery', amountCents: 4_500 }, { kind: 'carrier', label: 'Ground', amountCents: 6_200, handlingCents: 0 }], { tax: true })
  expect(part).toEqual({
    // an empty second line is left out
    collected_information: { shipping_details: { name: 'Test Person', address: { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } },
    shipping_options: [
      { shipping_rate_data: { type: 'fixed_amount', display_name: 'Local delivery', fixed_amount: { amount: 4_500, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010000' } },
      // each offer its own code: the carrier's price at cost is not taxed, local delivery is
      { shipping_rate_data: { type: 'fixed_amount', display_name: 'Ground', fixed_amount: { amount: 6_200, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010001' } },
    ],
  })
  expect(shippingPart({ ...to, address: { ...to.address, line2: 'Unit 4' } }, [{ kind: 'carrier', label: 'Ground', amountCents: 1 }], { tax: false }).collected_information.shipping_details.address.line2).toBe('Unit 4')
})

test('an address is never built without an offer, nor with more than Stripe takes', () => {
  expect(() => shippingPart(to, [], { tax: true })).toThrow('never sent without an offer')
  const six = Array.from({ length: 6 }, (_, n) => ({ kind: 'carrier' as const, label: `Rate ${n}`, amountCents: n }))
  expect(() => shippingPart(to, six, { tax: true })).toThrow('at most five')
})

describe('the lines\' hash', () => {
  test('is in the session\'s metadata at creation, for the lines it is made with, on both shapes; never in the payment\'s', () => {
    for (const one of [checkout, pickup]) {
      const request = elementsSessionRequest(one, on, at)
      expect(request.metadata.lines_hash).toBe(linesHash(one.lines))
      expect(request.metadata.lines_hash).toMatch(/^[0-9a-f]{64}$/)
      expect(request.payment_intent_data.metadata).toEqual({ order_id: 'order-1', checkout_id: 'checkout-1' })
    }
    const other = { ...checkout, lines: [{ ...checkout.lines[0], variantId: 'variant-other' }, checkout.lines[1]] }
    expect(elementsSessionRequest(other, on, at).metadata.lines_hash).not.toBe(elementsSessionRequest(checkout, on, at).metadata.lines_hash)
  })

  test('an update of the lines is the lines and their hash together (linesPart): the same line items the session is made with', () => {
    const part = linesPart(checkout.lines, 'ship', on)
    expect(Object.keys(part).sort()).toEqual(['line_items', 'metadata'])
    expect(part.line_items).toEqual(elementsSessionRequest(checkout, on, at).line_items)
    expect(part.metadata).toEqual({ lines_hash: linesHash(checkout.lines) })
    expect(linesPart(pickup.lines, 'pickup', on).line_items).toEqual(elementsSessionRequest(pickup, on, at).line_items)
  })

  test('is not in the fingerprint: it moves with the lines, which are updated in place', () => {
    const V = '2026-11-18.endive'
    const other = { ...checkout, lines: [{ variantId: 'variant-9', productId: 'product-9', title: 'Lamp', variantTitle: 'Red', quantity: 9, unitCents: 1 }] }
    expect(elementsSessionRequest(other, on, at).metadata.lines_hash).not.toBe(elementsSessionRequest(checkout, on, at).metadata.lines_hash)
    expect(elementsFingerprint(elementsSessionRequest(other, on, at), V)).toBe(elementsFingerprint(elementsSessionRequest(checkout, on, at), V))
  })
})

describe('the fingerprint', () => {
  const V = '2026-11-18.endive'
  const base = elementsFingerprint(elementsSessionRequest(checkout, on, at), V)

  test('is the same whatever the lines, their prices and quantities, and the clock', () => {
    const other = { ...checkout, lines: [{ variantId: 'variant-9', productId: 'product-9', title: 'Lamp', variantTitle: 'Red', quantity: 9, unitCents: 1 }], expiresAt: new Date('2027-01-01T00:00:00Z') }
    expect(elementsFingerprint(elementsSessionRequest(other, on, at), V)).toBe(base)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
  })

  test('differs with the delivery shape, the return address, the tax switch, the pickup location, the API version, and the ids', () => {
    const differing = [
      elementsFingerprint(elementsSessionRequest(pickup, on, at), V),
      elementsFingerprint(elementsSessionRequest(checkout, on, { siteUrl: 'https://other.example.com' }), V),
      elementsFingerprint(elementsSessionRequest({ ...checkout, statusToken: TOKEN.replace('A', 'B') }, on, at), V),
      elementsFingerprint(elementsSessionRequest(checkout, off, at), V),
      elementsFingerprint(elementsSessionRequest(checkout, on, at), '2027-01-01.other'),
      elementsFingerprint(elementsSessionRequest({ ...checkout, orderId: 'order-2' }, on, at), V),
    ]
    for (const print of differing) expect(print).not.toBe(base)
    expect(new Set(differing).size).toBe(differing.length)
    const here = elementsFingerprint(elementsSessionRequest(pickup, on, at), V)
    expect(elementsFingerprint(elementsSessionRequest(pickup, { tax: true, pickupLocation: 'taxloc_other' }, at), V)).not.toBe(here)
  })

  test('goes into the session\'s metadata only, and does not change itself', () => {
    const request = elementsSessionRequest(checkout, on, at)
    const sent = elementsFingerprinted(request, V)
    expect(sent.metadata).toEqual({ order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: linesHash(checkout.lines), [FINGERPRINT_KEY]: base })
    expect(sent.payment_intent_data.metadata).toEqual({ order_id: 'order-1', checkout_id: 'checkout-1' })
    expect(elementsFingerprint(sent, V)).toBe(base)
  })
})

describe('discount codes', () => {
  const V = '2026-11-18.endive'
  const link: ElementsCheckout = { ...checkout, kind: 'link' }
  const pickupLink: ElementsCheckout = { ...pickup, kind: 'link' }

  test("a cart's session takes promotion codes, delivery and pickup alike, tax on or off: the page applies a code with Stripe.js", () => {
    for (const settings of [on, off]) {
      for (const shape of [checkout, pickup]) expect(elementsSessionRequest(shape, settings, at).allow_promotion_codes).toBe(true)
    }
  })

  test("a link's session never does: the key is not sent at all, so Stripe refuses a code applied to it", () => {
    for (const settings of [on, off]) {
      for (const shape of [link, pickupLink]) expect(elementsSessionRequest(shape, settings, at)).not.toHaveProperty('allow_promotion_codes')
    }
    // Everything else of a link's session is a cart's
    expect({ ...elementsSessionRequest(link, on, at), allow_promotion_codes: true }).toEqual(elementsSessionRequest(checkout, on, at))
  })

  test('no session carries a discount of its own: a code is only ever applied on the page', () => {
    for (const shape of [checkout, pickup, link, pickupLink]) expect(elementsSessionRequest(shape, on, at)).not.toHaveProperty('discounts')
  })

  test('the flag is in the fingerprint: a session made without it is not reused for a cart, nor a cart\'s for a link', () => {
    const cart = elementsFingerprint(elementsSessionRequest(checkout, on, at), V)
    expect(elementsFingerprint(elementsSessionRequest(link, on, at), V)).not.toBe(cart)
    // A session made before discount codes had no flag: its fingerprint is a link's of today, never a cart's
    const before = { ...elementsSessionRequest(checkout, on, at), allow_promotion_codes: undefined }
    expect(elementsFingerprint(before, V)).toBe(elementsFingerprint(elementsSessionRequest(link, on, at), V))
    expect(elementsFingerprint(before, V)).not.toBe(cart)
  })
})
