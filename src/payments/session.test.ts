// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { totalsOf } from '@/orders/money'
import { BRANDING, INTEGRATION_IDENTIFIER, CARRIER_SHIPPING_TAX_CODE, PRODUCT_NAME_MAX, STRIPE_LINES_MAX, TAXED_DELIVERY_TAX_CODE, UI_MODE, deliveryTaxCode, pickupChargeIsLine, sessionRequest, stripeLineCount, type SessionOrder } from './session'

const NOW = new Date('2026-12-14T18:00:00Z')
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUv'
const BASE = 'https://admin.example.com'
const off = { tax: false }

const order: SessionOrder = {
  id: 'order-1',
  customerEmail: '',
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 4_180,
  items: [
    { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
    { title: 'Warped shelf', quantity: 1, unitCents: 185_050 },
  ],
}

const at = { baseUrl: BASE, token: TOKEN, now: NOW }

/** What Stripe would charge for a request: every line times its quantity, and the one shipping rate. */
function charged(request: ReturnType<typeof sessionRequest>): number {
  const lines = request.line_items.reduce((sum, line) => sum + line.price_data.unit_amount * line.quantity, 0)
  return lines + (request.shipping_options ?? []).reduce((sum, option) => sum + option.shipping_rate_data.fixed_amount.amount, 0)
}

test('tax off: the lines, the shipping and a last Sales tax line add up to the order total', () => {
  const request = sessionRequest(order, off, at)
  expect(charged(request)).toBe(totalsOf(order).totalCents)
  expect(request.mode).toBe('payment')
  expect(request.line_items).toEqual([
    { price_data: { currency: 'usd', unit_amount: 45_000, product_data: { name: 'Tiled side table' } }, quantity: 2 },
    { price_data: { currency: 'usd', unit_amount: 185_050, product_data: { name: 'Warped shelf' } }, quantity: 1 },
    { price_data: { currency: 'usd', unit_amount: 4_180, product_data: { name: 'Sales tax' } }, quantity: 1 },
  ])
  expect(request.shipping_options).toEqual([
    { shipping_rate_data: { type: 'fixed_amount', display_name: 'Shipping', fixed_amount: { amount: 12_500, currency: 'usd' } } },
  ])
  expect(request.automatic_tax).toBeUndefined()
})

test('tax off with no tax typed: no tax line', () => {
  const request = sessionRequest({ ...order, taxCents: 0 }, off, at)
  expect(request.line_items.map((line) => line.price_data.product_data.name)).toEqual(['Tiled side table', 'Warped shelf'])
  expect(charged(request)).toBe(totalsOf({ ...order, taxCents: 0 }).totalCents)
})

test('tax on: Stripe works it out, so no tax line, and the typed prices are before tax', () => {
  const request = sessionRequest(order, { tax: true }, at)
  expect(request.automatic_tax).toEqual({ enabled: true })
  expect(request.line_items.map((line) => line.price_data.product_data.name)).toEqual(['Tiled side table', 'Warped shelf'])
  for (const line of request.line_items) expect(line.price_data.tax_behavior).toBe('exclusive')
  expect(request.shipping_options![0].shipping_rate_data).toMatchObject({ tax_behavior: 'exclusive', tax_code: 'txcd_92010000' })
  expect(charged(request)).toBe(totalsOf({ ...order, taxCents: 0 }).totalCents)
})

test('tax on: every product line carries Stripe\'s code for general tangible goods; the shipping rate its own taxable one', () => {
  const request = sessionRequest(order, { tax: true }, at)
  expect(request.line_items.map((line) => line.price_data.product_data)).toEqual([
    { name: 'Tiled side table', tax_code: 'txcd_99999999' },
    { name: 'Warped shelf', tax_code: 'txcd_99999999' },
  ])
  expect(request.shipping_options![0].shipping_rate_data.tax_code).toBe(TAXED_DELIVERY_TAX_CODE)
})

describe('which tax code a delivery charge carries (ruled 2026-12-21 from CDTFA Publication 100)', () => {
  test('the two codes: Shipping, which California exempts, and Shipping and Handling Combined Charge, which it taxes', () => {
    expect(CARRIER_SHIPPING_TAX_CODE).toBe('txcd_92010001')
    expect(TAXED_DELIVERY_TAX_CODE).toBe('txcd_92010000')
  })

  test('a carrier\'s price with no handling added is the carrier\'s charge at cost: not taxed', () => {
    expect(deliveryTaxCode({ kind: 'carrier', handlingCents: 0 })).toBe('txcd_92010001')
  })

  test('a carrier\'s price with handling added is taxed, whatever the amount', () => {
    expect(deliveryTaxCode({ kind: 'carrier', handlingCents: 1 })).toBe('txcd_92010000')
    expect(deliveryTaxCode({ kind: 'carrier', handlingCents: 725 })).toBe('txcd_92010000')
  })

  test('a carrier offer that does not say what handling is in it cannot be told from a marked-up one: taxed', () => {
    expect(deliveryTaxCode({ kind: 'carrier' })).toBe('txcd_92010000')
    expect(deliveryTaxCode({ kind: 'carrier', handlingCents: undefined })).toBe('txcd_92010000')
  })

  test('local delivery (the studio\'s own vehicle), freight (the owner\'s flat price) and a link\'s fixed shipping are taxed', () => {
    for (const kind of ['local_delivery', 'freight', 'fixed'] as const) expect(deliveryTaxCode({ kind }), kind).toBe('txcd_92010000')
    // handling is no part of these: a number beside them changes nothing
    expect(deliveryTaxCode({ kind: 'local_delivery', handlingCents: 0 })).toBe('txcd_92010000')
    expect(deliveryTaxCode({ kind: 'freight', handlingCents: 0 })).toBe('txcd_92010000')
  })

  test('a $0 charge (a link\'s free shipping, a pickup) and an office order\'s typed amount carry the taxed code, as before', () => {
    for (const kind of ['free', 'pickup', 'office'] as const) expect(deliveryTaxCode({ kind }), kind).toBe('txcd_92010000')
  })
})

test('an office order on the pay page: its shipping amount is typed by the office, never known to be a carrier\'s cost, so shipping and local delivery carry the taxed code; tax off, no code at all', () => {
  for (const delivery of ['shipping', 'local_delivery'] as const) {
    const on = sessionRequest({ ...order, delivery }, { tax: true }, at).shipping_options![0].shipping_rate_data
    expect(on, delivery).toMatchObject({ tax_code: 'txcd_92010000', tax_behavior: 'exclusive', fixed_amount: { amount: 12_500, currency: 'usd' } })
    const untaxed = sessionRequest({ ...order, delivery }, off, at).shipping_options![0].shipping_rate_data
    expect(untaxed, delivery).not.toHaveProperty('tax_code')
    expect(untaxed, delivery).not.toHaveProperty('tax_behavior')
  }
  // Tax off: the typed tax is still its own line, as before
  expect(sessionRequest(order, off, at).line_items.at(-1)?.price_data.product_data.name).toBe('Sales tax')
})

describe('a pickup is taxed at the studio, through its tax location', () => {
  // An invented id, built from its prefix
  const PLACE = 'taxloc_' + 'unitInventedStudio'
  // At no charge, as nearly every pickup is: a typed amount has its own tests below
  const pickup = { ...order, delivery: 'pickup' as const, shippingCents: 0 }
  const atStudio = { tax_details: { tax_code: 'txcd_99999999', performance_location: PLACE } }

  test('tax on, a pickup, the location set: every product line names the studio in place of the bare tax code', () => {
    const request = sessionRequest(pickup, { tax: true, pickupLocation: PLACE }, at)
    expect(request.line_items.map((line) => line.price_data.product_data)).toEqual([
      { name: 'Tiled side table', ...atStudio },
      { name: 'Warped shelf', ...atStudio },
    ])
    for (const line of request.line_items) expect(line.price_data.product_data).not.toHaveProperty('tax_code')
    // The rate carries the same shipping code (on a $0 charge); no address is collected for a pickup
    expect(request.shipping_options![0].shipping_rate_data.tax_code).toBe(TAXED_DELIVERY_TAX_CODE)
    expect(request).not.toHaveProperty('shipping_address_collection')
  })

  // Seen on real Stripe (the proof of 2026-12-22): a shipping option names no place, so on a pickup, which collects
  // no address, Stripe taxed the typed amount by the card's billing ZIP while the goods were taxed at the studio.
  // Only a LINE can name a tax location, so a pickup's typed amount is charged as one
  test("tax on, a pickup with a typed amount, the location set: the amount is a last line named Pickup, taxed at the studio on the delivery's own code, and there is no option", () => {
    const request = sessionRequest({ ...pickup, shippingCents: 2_500 }, { tax: true, pickupLocation: PLACE }, at)
    expect(request.line_items).toHaveLength(3)
    expect(request.line_items[2]).toEqual({
      price_data: { currency: 'usd', unit_amount: 2_500, product_data: { name: 'Pickup', tax_details: { tax_code: TAXED_DELIVERY_TAX_CODE, performance_location: PLACE } }, tax_behavior: 'exclusive' },
      quantity: 1,
    })
    // No option: nothing is left for one to charge, and never the amount a second time
    expect(request).not.toHaveProperty('shipping_options')
    expect(request).not.toHaveProperty('shipping_address_collection')
    // What is charged before tax is what it was: the lines and the typed amount, once
    expect(charged(request)).toBe(2 * 45_000 + 185_050 + 2_500)
    expect(pickupChargeIsLine({ ...pickup, shippingCents: 2_500 }, { tax: true, pickupLocation: PLACE })).toBe(true)
  })

  test('everything else is as it was: a pickup at no charge, a pickup with the tax switch off, a pickup with no location, and every delivery', () => {
    const typed = { ...pickup, shippingCents: 2_500 }
    const cases: [SessionOrder, { tax: boolean; pickupLocation?: string | null }][] = [
      [{ ...pickup, shippingCents: 0 }, { tax: true, pickupLocation: PLACE }],
      [typed, { tax: false, pickupLocation: PLACE }],
      [typed, { tax: true, pickupLocation: null }],
      [typed, { tax: true }],
      [{ ...order, delivery: 'shipping', shippingCents: 2_500 }, { tax: true, pickupLocation: PLACE }],
      [{ ...order, delivery: 'local_delivery', shippingCents: 2_500 }, { tax: true, pickupLocation: PLACE }],
    ]
    for (const [one, settings] of cases) {
      expect(pickupChargeIsLine(one, settings), `${one.delivery} ${JSON.stringify(settings)}`).toBe(false)
      const request = sessionRequest(one, settings, at)
      expect(request.line_items.map((line) => line.price_data.product_data.name)).not.toContain('Pickup')
      expect(request.shipping_options![0].shipping_rate_data.fixed_amount.amount).toBe(one.shippingCents)
    }
  })

  test('the line counts toward the 100 Stripe takes', () => {
    const typed = { ...pickup, shippingCents: 2_500 }
    expect(stripeLineCount(typed, { tax: true })).toBe(3)
    expect(stripeLineCount({ ...typed, shippingCents: 0 }, { tax: true })).toBe(2)
    expect(stripeLineCount({ ...typed, delivery: 'shipping' }, { tax: true })).toBe(2)
    // tax off: the typed tax is the extra line, never both
    expect(stripeLineCount(typed, { tax: false })).toBe(3)
    const many = Array.from({ length: 100 }, (_, i) => ({ title: `Line ${i}`, quantity: 1, unitCents: 100 }))
    expect(() => sessionRequest({ ...typed, items: many }, { tax: true, pickupLocation: PLACE }, at)).toThrow('Stripe takes at most 100 lines.')
    expect(sessionRequest({ ...typed, items: many.slice(1) }, { tax: true, pickupLocation: PLACE }, at).line_items).toHaveLength(100)
  })

  test('tax on, a pickup, no location: the bare tax code, as before (taxed by the customer\'s address)', () => {
    for (const pickupLocation of [null, undefined]) {
      const request = sessionRequest(pickup, { tax: true, pickupLocation }, at)
      for (const line of request.line_items) expect(line.price_data.product_data).toEqual({ name: line.price_data.product_data.name, tax_code: 'txcd_99999999' })
    }
  })

  test('tax on, shipped or delivered: the collected address decides, so the location is never sent', () => {
    for (const delivery of ['shipping', 'local_delivery'] as const) {
      const request = sessionRequest({ ...order, delivery }, { tax: true, pickupLocation: PLACE }, at)
      for (const line of request.line_items) expect(line.price_data.product_data).toEqual({ name: line.price_data.product_data.name, tax_code: 'txcd_99999999' })
    }
  })

  test('tax off: nothing changes, pickup or not', () => {
    for (const delivery of ['pickup', 'shipping'] as const) {
      const request = sessionRequest({ ...order, delivery }, { tax: false, pickupLocation: PLACE }, at)
      expect(request).toEqual(sessionRequest({ ...order, delivery }, off, at))
      expect(JSON.stringify(request)).not.toContain(PLACE)
    }
  })
})

test('tax off: no tax code on any line, the Sales tax line included, nor on the shipping rate', () => {
  const request = sessionRequest(order, off, at)
  for (const line of request.line_items) expect(line.price_data.product_data).not.toHaveProperty('tax_code')
  expect(request.shipping_options![0].shipping_rate_data).not.toHaveProperty('tax_code')
})

test('shipping and local delivery collect a US address; pickup collects none', () => {
  expect(sessionRequest(order, off, at).shipping_address_collection).toEqual({ allowed_countries: ['US'] })
  const local = sessionRequest({ ...order, delivery: 'local_delivery' }, off, at)
  expect(local.shipping_address_collection).toEqual({ allowed_countries: ['US'] })
  expect(local.shipping_options![0].shipping_rate_data.display_name).toBe('Local delivery')
  const pickup = sessionRequest({ ...order, delivery: 'pickup', shippingCents: 0 }, off, at)
  expect(pickup.shipping_address_collection).toBeUndefined()
  expect(pickup.shipping_options![0].shipping_rate_data.display_name).toBe('Pickup')
})

test('an order with $0 shipping still has its one rate, at 0', () => {
  const request = sessionRequest({ ...order, shippingCents: 0 }, off, at)
  expect(request.shipping_options).toEqual([
    { shipping_rate_data: { type: 'fixed_amount', display_name: 'Shipping', fixed_amount: { amount: 0, currency: 'usd' } } },
  ])
  expect(charged(request)).toBe(totalsOf({ ...order, shippingCents: 0 }).totalCents)
})

test('a 600-character title is sent whole: Stripe takes up to 5,000', () => {
  const title = 'x'.repeat(600)
  const request = sessionRequest({ ...order, items: [{ title, quantity: 1, unitCents: 100 }] }, off, at)
  expect(request.line_items[0].price_data.product_data.name).toBe(title)
})

test('a title past Stripe’s limit is cut to it, never through a character', () => {
  expect(PRODUCT_NAME_MAX).toBe(5_000)
  const long = sessionRequest({ ...order, items: [{ title: 'y'.repeat(5_001), quantity: 1, unitCents: 100 }] }, off, at)
  expect(long.line_items[0].price_data.product_data.name).toBe('y'.repeat(5_000))
  const emoji = sessionRequest({ ...order, items: [{ title: '🪑'.repeat(5_001), quantity: 1, unitCents: 100 }] }, off, at)
  expect(Array.from(emoji.line_items[0].price_data.product_data.name)).toEqual(Array(5_000).fill('🪑'))
})

test("no list of payment methods: Stripe's own settings decide what the customer is offered", () => {
  for (const settings of [off, { tax: true }]) {
    for (const delivery of ['shipping', 'pickup', 'local_delivery'] as const) {
      const request = sessionRequest({ ...order, delivery }, settings, at) as Record<string, unknown>
      for (const key of ['allowed_payment_method_types', 'payment_method_types', 'excluded_payment_method_types', 'payment_method_configuration', 'payment_method_options']) {
        expect(request).not.toHaveProperty(key)
      }
    }
  }
})

test('the email goes in only when the order has one', () => {
  expect(sessionRequest(order, off, at)).not.toHaveProperty('customer_email')
  expect(sessionRequest({ ...order, customerEmail: '  ' }, off, at)).not.toHaveProperty('customer_email')
  expect(sessionRequest({ ...order, customerEmail: ' buyer@example.com ' }, off, at).customer_email).toBe('buyer@example.com')
})

test('the order is named on the session and on the payment; the customer comes back to the link; it lasts 23 hours', () => {
  const request = sessionRequest(order, off, { baseUrl: `${BASE}/`, token: TOKEN, now: NOW })
  expect(request.client_reference_id).toBe('order-1')
  expect(request.metadata).toEqual({ order_id: 'order-1' })
  expect(request.payment_intent_data).toEqual({ metadata: { order_id: 'order-1' } })
  // Embedded: one return address, the link's page saying the payment is being confirmed; no success or cancel address
  expect(request.return_url).toBe(`${BASE}/pay/${TOKEN}?note=back`)
  expect(request).not.toHaveProperty('success_url')
  expect(request).not.toHaveProperty('cancel_url')
  // Left at Stripe's default, `always`: every method, the delayed ones too, comes back to the page
  expect(request).not.toHaveProperty('redirect_on_completion')
  // An hour under Stripe's 24-hour most, so a server clock a little ahead of Stripe's is never refused
  expect(request.expires_at).toBe(Math.floor(NOW.getTime() / 1000) + 23 * 60 * 60)
})

test('Adaptive Pricing is switched off on every session, so the Dashboard never decides the currency a customer pays in', () => {
  for (const settings of [off, { tax: true }, { tax: true, pickupLocation: 'taxloc_studio' }]) {
    for (const delivery of ['shipping', 'local_delivery', 'pickup'] as const) {
      // Sent, and false: left out, Stripe falls back to the Dashboard's setting
      expect(sessionRequest({ ...order, delivery }, settings, at).adaptive_pricing).toEqual({ enabled: false })
    }
  }
})

test("every session is embedded Checkout (Stripe's form on the pay page), branded, with Stripe's label for this integration", () => {
  expect(UI_MODE).toBe('embedded_page')
  expect(INTEGRATION_IDENTIFIER).toBe('hosted_web_0001')
  for (const settings of [off, { tax: true }]) {
    for (const delivery of ['shipping', 'pickup'] as const) {
      const request = sessionRequest({ ...order, delivery }, settings, at)
      expect(request.ui_mode).toBe('embedded_page')
      expect(request.integration_identifier).toBe('hosted_web_0001')
      expect(request.branding_settings).toEqual(BRANDING)
    }
  }
})

test("the form's branding: the pay page's background and the primary button's colour (the kit's tokens, as hex), rounded, the studio's name, no logo or icon", () => {
  const css = readFileSync(join(__dirname, '..', 'app', 'globals.css'), 'utf8')
  const token = (name: string) => new RegExp(`--color-${name}:\\s*(#[0-9A-Fa-f]{6});`).exec(css)?.[1]
  // The page's background is the body's, bg-cream; Button's primary pill is bg-squarage-green
  expect(css).toMatch(/body\s*\{[^}]*@apply bg-cream/)
  expect(readFileSync(join(__dirname, '..', 'kit', 'pillClasses.ts'), 'utf8')).toMatch(/primaryPill = `rounded-full bg-squarage-green /)
  expect(BRANDING.background_color.toLowerCase()).toBe(token('cream')!.toLowerCase())
  expect(BRANDING.button_color.toLowerCase()).toBe(token('squarage-green')!.toLowerCase())
  expect(BRANDING).toEqual({ background_color: expect.stringMatching(/^#[0-9A-Fa-f]{6}$/), button_color: expect.stringMatching(/^#[0-9A-Fa-f]{6}$/), border_style: 'rounded', display_name: 'Squarage' })
  expect(BRANDING).not.toHaveProperty('logo')
  expect(BRANDING).not.toHaveProperty('icon')
})

test('a malformed token, a base that is not http(s), past 100 lines, or an id past 200 characters: refused, not sent', () => {
  expect(() => sessionRequest(order, off, { ...at, token: '../../x' })).toThrow()
  expect(() => sessionRequest(order, off, { ...at, baseUrl: 'javascript:alert(1)' })).toThrow()
  const many = Array.from({ length: 100 }, () => ({ title: 'Leg', quantity: 1, unitCents: 100 }))
  expect(() => sessionRequest({ ...order, items: many, taxCents: 0 }, off, at)).not.toThrow()
  expect(() => sessionRequest({ ...order, items: many }, off, at)).toThrow() // the tax line is the 101st
  expect(() => sessionRequest({ ...order, id: 'i'.repeat(201) }, off, at)).toThrow()
})

test('the Stripe lines an order makes: one per line, and one more for the typed tax when Stripe does not work it out', () => {
  expect(STRIPE_LINES_MAX).toBe(100)
  expect(stripeLineCount(order, { tax: false })).toBe(3)
  expect(stripeLineCount(order, { tax: true })).toBe(2)
  expect(stripeLineCount({ ...order, taxCents: 0 }, { tax: false })).toBe(2)
  // The count sessionRequest refuses by
  const many = Array.from({ length: 99 }, () => ({ title: 'Leg', quantity: 1, unitCents: 100 }))
  expect(stripeLineCount({ ...order, items: many }, off)).toBe(100)
  expect(sessionRequest({ ...order, items: many }, off, at).line_items).toHaveLength(100)
  expect(stripeLineCount({ ...order, items: [...many, many[0]] }, off)).toBe(101)
  expect(() => sessionRequest({ ...order, items: [...many, many[0]] }, off, at)).toThrow()
})
