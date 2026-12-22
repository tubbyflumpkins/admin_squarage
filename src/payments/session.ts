import { DELIVERY_LABELS, type Order, type OrderItem } from '@/orders/order'
import { PAY_TOKEN, payAddress } from './payment'

// An order turned into a Stripe Checkout Session request. Pure: no Stripe, no database, no clock of its own.
// The shapes below are the fields of Stripe's SessionCreateParams this builds (docs.stripe.com/api/checkout/
// sessions/create, API 2026-11-18.endive); stripe.ts hands the request to the SDK typed as those params, so the
// typecheck holds every name here to the installed package.

/** Stripe's longest product name (its OpenAPI: line_items.price_data.product_data.name, maxLength 5000). */
export const PRODUCT_NAME_MAX = 5_000
/** At most 100 line items in payment mode (create page). */
export const STRIPE_LINES_MAX = 100
/** client_reference_id is at most 200 characters (create page). */
const REFERENCE_MAX = 200
/**
 * How long a session stays open: 23 hours. Stripe allows at most 24 from when it makes the session, by its own
 * clock: an hour under it, so a server clock running ahead of Stripe's never gets a session refused.
 */
export const SESSION_SECONDS = 23 * 60 * 60
/**
 * Stripe's two tax codes for a delivery charge with Stripe Tax on (shipping_rate_data.tax_code). Stripe refuses the
 * goods code on a shipping charge, so it is one of these:
 * - `txcd_92010000`, "Shipping and Handling Combined Charge": taxed. Tax Calculation in the sandbox (Los Angeles):
 *   10.25% (`standard_rated`).
 * - `txcd_92010001`, "Shipping": exempt in California (`product_exempt`).
 */
export const TAXED_DELIVERY_TAX_CODE = 'txcd_92010000'
export const CARRIER_SHIPPING_TAX_CODE = 'txcd_92010001'

/**
 * What a delivery charge is, as far as its tax goes. `carrier`: a carrier's price by rate, with the handling the
 * studio added to it when the offer says (the checkout's own carrier offers do; nothing else does). `pickup`: the
 * $0 charge of a pickup. `office`: the amount the office typed on an order, which may be anything.
 */
export type DeliveryCharge = { kind: 'local_delivery' | 'carrier' | 'freight' | 'fixed' | 'free' | 'pickup' | 'office'; handlingCents?: number }

/**
 * Which tax code a delivery charge carries. Ruled 2026-12-21 from California's published guidance (CDTFA
 * Publication 100, "Shipping and Delivery Charges"): a separately stated delivery charge by a common carrier at its
 * actual cost is not taxable; delivery in the seller's own vehicle is taxable; handling is taxable; a charge above
 * the carrier's cost is taxable. So only a carrier's price known to hold no handling is the Shipping code. Everything
 * else is the taxed one: local delivery, freight (the owner's flat price), a link's fixed shipping, a carrier's price
 * with handling in it, and whatever cannot be told apart from those (a carrier offer that does not say its handling;
 * the office's typed amount). A $0 charge (a pickup, a link's free shipping) keeps the taxed code it always had.
 */
export function deliveryTaxCode(charge: DeliveryCharge): string {
  return charge.kind === 'carrier' && charge.handlingCents === 0 ? CARRIER_SHIPPING_TAX_CODE : TAXED_DELIVERY_TAX_CODE
}
/**
 * Stripe's tax code for every product line with Stripe Tax on: `txcd_99999999`, "General - Tangible Goods" ("A
 * physical good that can be moved or touched", docs.stripe.com/tax/tax-codes; performance location optional).
 * Sent on each line because a sandbox's default product tax code is `txcd_10000000`, electronically supplied
 * services, which would tax furniture as a digital service (the real-Stripe proof, 2026-12-15).
 */
export const PRODUCT_TAX_CODE = 'txcd_99999999'

/**
 * Stripe's label for how this app takes payment, on every session: `hosted_web_0001`, the "integration shape"
 * Stripe's implementation planner gave (2026-12-15), kept as it was when the page moved to embedded Checkout (the
 * embedded round's brief: the label unchanged). Stripe groups sessions by it; it changes nothing the customer sees.
 */
export const INTEGRATION_IDENTIFIER = 'hosted_web_0001'

/**
 * Embedded Checkout: Stripe's form in a frame on the customer's own page (SessionCreateParams.ui_mode,
 * `embedded_page`: "displayed as an embedded form on your website"; the hosted page is `hosted_page`, the default).
 */
export const UI_MODE = 'embedded_page'

/**
 * How Stripe's form looks on the pay page (SessionCreateParams.branding_settings; "not allowed if ui_mode is
 * `elements`", so allowed here): the page's own background (the kit's `--color-cream`, the body's colour, which the
 * form sits on below the order's card), the primary button's colour (`--color-squarage-green`, Button's primary
 * pill), rounded borders, and the studio's name. Stripe wants hex: session.test.ts pins both to
 * src/app/globals.css so they cannot drift apart. No logo or icon. The font is Stripe's default: Neue Haas
 * Grotesk is not among Stripe's fonts.
 */
export const BRANDING = {
  background_color: '#fffaf4',
  button_color: '#4A9B4E',
  border_style: 'rounded',
  display_name: 'Squarage',
} as const

/**
 * Adaptive Pricing off, on every session either builder makes (SessionCreateParams.adaptive_pricing.enabled, which
 * "defaults to your dashboard setting" when left out; docs.stripe.com/api/checkout/sessions/create). Sent always, so
 * the Dashboard's switch can never let a customer abroad pay in another currency: the webhook matches a refund or a
 * dispute to its order only in US dollars (events.ts), and every amount an order holds is in cents of a dollar.
 */
export const NO_ADAPTIVE_PRICING = { enabled: false } as const

/** What sessionRequest reads of an order. The pay token is not on it: it is passed apart, and never on a type a page holds. */
export type SessionOrder = Pick<Order, 'id' | 'customerEmail' | 'delivery' | 'shippingCents' | 'taxCents'> & {
  items: readonly Pick<OrderItem, 'title' | 'quantity' | 'unitCents'>[]
}

type TaxBehavior = { tax_behavior?: 'exclusive' }

/** Where a line is taxed for a pickup: Stripe's product tax code and the studio's tax location (SessionCreateParams ProductData.TaxDetails). */
type TaxDetails = { tax_code: string; performance_location: string }

export type SessionLineItem = {
  price_data: { currency: 'usd'; unit_amount: number; product_data: { name: string; tax_code?: string; tax_details?: TaxDetails } } & TaxBehavior
  quantity: number
}

export type SessionShippingOption = {
  shipping_rate_data: {
    type: 'fixed_amount'
    display_name: string
    fixed_amount: { amount: number; currency: 'usd' }
    tax_code?: string
  } & TaxBehavior
}

/** A Checkout Session request, as stripe.ts sends it. */
export type SessionRequest = {
  mode: 'payment'
  integration_identifier: typeof INTEGRATION_IDENTIFIER
  line_items: SessionLineItem[]
  /** Left out only when a pickup's typed amount is a line (pickupChargeIsLine): nothing is left for an option to charge. */
  shipping_options?: SessionShippingOption[]
  shipping_address_collection?: { allowed_countries: ['US'] }
  customer_email?: string
  automatic_tax?: { enabled: true }
  adaptive_pricing: typeof NO_ADAPTIVE_PRICING
  client_reference_id: string
  /** The order; and the request's fingerprint, added by the checkout (fingerprint.ts), never by sessionRequest. */
  metadata: { order_id: string; request_fingerprint?: string }
  payment_intent_data: { metadata: { order_id: string } }
  ui_mode: typeof UI_MODE
  branding_settings: typeof BRANDING
  return_url: string
  expires_at: number
}

/**
 * How many Stripe lines an order makes: one per line, and one more for the typed tax when Stripe does not work
 * it out (settings.tax off) and there is some. The one count: sessionRequest refuses past STRIPE_LINES_MAX by
 * it, and linkProblem (rules.ts) gives no link by it.
 */
export function stripeLineCount(order: { items: readonly unknown[]; taxCents: number; delivery: Order['delivery']; shippingCents: number }, settings: { tax: boolean }): number {
  const typedTax = !settings.tax && order.taxCents > 0 ? 1 : 0
  // Counted whatever the tax location (the count is not told it): with none set the line is not made, and one
  // line too many is counted, which only ever refuses an order of exactly 100 lines
  const pickupCharge = settings.tax && order.delivery === 'pickup' && order.shippingCents > 0 ? 1 : 0
  return order.items.length + typedTax + pickupCharge
}

/**
 * Whether a pickup's typed amount is charged as a LINE of the session, not as its shipping option: the Stripe Tax
 * switch on, a pickup, an amount, and the studio's tax location set.
 *
 * Why: a pickup collects no address. A product line names the studio's tax location (tax_details.performance_location),
 * so Stripe taxes it there; a shipping option cannot name one (Stripe's shipping_rate_data takes a tax code and a tax
 * behavior, no location), so Stripe taxed the amount by the card's billing ZIP (seen on the sandbox, 2026-12-22: $25
 * taxed $2.56 with a Los Angeles card, $2.16 San Francisco, nothing from Oregon or New York). A pickup is a sale at
 * the studio, all of it. Stripe's guide for a sale at a place (docs.stripe.com/tax/optional-tax-location) puts the
 * location on line items only, and its tax codes table lists TAXED_DELIVERY_TAX_CODE with a performance location
 * as `optional`, so the line keeps the code the option had.
 *
 * Then the session has NO shipping option (a "Pickup, Free" beside a "Pickup" line would read as two answers), its
 * subtotal holds the amount, and its shipping is 0. The order's own `shipping_cents`, and every row drawn from the
 * order, are untouched: only Stripe's session carries the amount another way. The total before tax is the same.
 */
export function pickupChargeIsLine(order: Pick<SessionOrder, 'delivery' | 'shippingCents'>, settings: { tax: boolean; pickupLocation?: string | null }): boolean {
  return settings.tax && order.delivery === 'pickup' && order.shippingCents > 0 && Boolean(settings.pickupLocation)
}

/**
 * The line that charges a pickup's typed amount at the studio (pickupChargeIsLine): named as the option was
 * ("Pickup"), before tax, on the delivery charge's own taxed code. Only ever called when the location is set.
 */
export function pickupChargeLine(order: Pick<SessionOrder, 'shippingCents'>, pickupLocation: string): SessionLineItem {
  return {
    price_data: {
      currency: 'usd',
      unit_amount: order.shippingCents,
      product_data: { name: DELIVERY_LABELS.pickup, tax_details: { tax_code: deliveryTaxCode({ kind: 'pickup' }), performance_location: pickupLocation } },
      tax_behavior: 'exclusive',
    },
    quantity: 1,
  }
}

/** A name Stripe takes: cut to PRODUCT_NAME_MAX characters, never through one (code points, so an emoji stays whole). */
export function productName(title: string): string {
  const characters = Array.from(title)
  return characters.length > PRODUCT_NAME_MAX ? characters.slice(0, PRODUCT_NAME_MAX).join('') : title
}

/**
 * The Checkout Session for an order, built fresh whenever the pay page needs a new one (checkout.ts). One line per order line;
 * shipping as one fixed rate named for the delivery (an address is collected unless it is a pickup; a pickup's typed
 * amount with the tax switch on is a last line at the studio and there is no rate: pickupChargeIsLine); tax off, the
 * typed tax as a last "Sales tax" line; tax on, Stripe works it out, every amount is before tax, the delivery charge
 * carries the taxed code (deliveryTaxCode: an office order's amount is typed, never known to be a carrier's cost) and every product
 * line carries PRODUCT_TAX_CODE (a pickup with the studio's tax location set: in tax_details, with that location). Stripe's label for the integration (INTEGRATION_IDENTIFIER) on every one. No list
 * of payment methods: the Stripe account's payment method settings decide what the customer is offered. The order's id names the session and its payment.
 * Embedded (UI_MODE, BRANDING): the form sits on the link's page, and Stripe sends the customer back to that page
 * with `?note=back` (`return_url`: after paying, by every method, as `redirect_on_completion` is left at its
 * default `always`, and after leaving a payment method's own site), so it says the payment is being confirmed.
 * The session lasts SESSION_SECONDS from `now`.
 *
 * Throws (nothing is sent) for a token that is not a pay token, a base address that is not http(s), past 100
 * lines, or an id longer than Stripe keeps.
 */
export function sessionRequest(
  order: SessionOrder,
  settings: { tax: boolean; pickupLocation?: string | null },
  at: { baseUrl: string; token: string; now: Date },
): SessionRequest {
  if (!PAY_TOKEN.test(at.token)) throw new Error('Not a pay token.')
  const base = new URL(at.baseUrl)
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('The base address is not http(s).')
  if (order.id.length > REFERENCE_MAX) throw new Error('The order id is too long for Stripe.')

  const before = settings.tax ? ({ tax_behavior: 'exclusive' } as const) : {}
  // A pickup collects no shipping address, so Stripe would tax it at the customer's billing address: with the
  // studio's tax location set, each product line names it instead (tax_details in place of the bare tax_code;
  // Stripe's reference does not say whether both may be sent, so only one is)
  const atStudio = settings.tax && order.delivery === 'pickup' && settings.pickupLocation ? settings.pickupLocation : null
  const taxCode = !settings.tax
    ? {}
    : atStudio
      ? { tax_details: { tax_code: PRODUCT_TAX_CODE, performance_location: atStudio } }
      : { tax_code: PRODUCT_TAX_CODE }
  const line = (name: string, unitCents: number, quantity: number): SessionLineItem => ({
    price_data: { currency: 'usd', unit_amount: unitCents, product_data: { name: productName(name), ...taxCode }, ...before },
    quantity,
  })
  const lineItems = order.items.map((item) => line(item.title, item.unitCents, item.quantity))
  if (!settings.tax && order.taxCents > 0) lineItems.push(line('Sales tax', order.taxCents, 1))
  // A pickup's typed amount is taxed at the studio too: only a line can name the place (pickupChargeIsLine)
  const asLine = atStudio !== null && pickupChargeIsLine(order, settings)
  if (asLine) lineItems.push(pickupChargeLine(order, atStudio))
  if (stripeLineCount(order, settings) > STRIPE_LINES_MAX) throw new Error('Stripe takes at most 100 lines.')

  const back = payAddress(base.toString(), at.token, 'back')
  const email = order.customerEmail.trim()
  return {
    mode: 'payment',
    integration_identifier: INTEGRATION_IDENTIFIER,
    line_items: lineItems,
    ...(asLine
      ? {}
      : {
          shipping_options: [
            {
              shipping_rate_data: {
                type: 'fixed_amount' as const,
                display_name: DELIVERY_LABELS[order.delivery],
                fixed_amount: { amount: order.shippingCents, currency: 'usd' as const },
                // The office typed this amount: the page cannot tell a carrier's cost from a price with something added, so a
                // shipment's charge is taxed, as local delivery's is (deliveryTaxCode)
                ...(settings.tax ? { ...before, tax_code: deliveryTaxCode({ kind: order.delivery === 'pickup' ? 'pickup' : order.delivery === 'local_delivery' ? 'local_delivery' : 'office' }) } : {}),
              },
            },
          ],
        }),
    ...(order.delivery === 'pickup' ? {} : { shipping_address_collection: { allowed_countries: ['US'] } }),
    ...(email ? { customer_email: email } : {}),
    ...(settings.tax ? { automatic_tax: { enabled: true } } : {}),
    adaptive_pricing: NO_ADAPTIVE_PRICING,
    client_reference_id: order.id,
    metadata: { order_id: order.id },
    payment_intent_data: { metadata: { order_id: order.id } },
    ui_mode: UI_MODE,
    branding_settings: BRANDING,
    return_url: back,
    expires_at: Math.floor(at.now.getTime() / 1000) + SESSION_SECONDS,
  }
}
