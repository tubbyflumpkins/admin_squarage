import { DELIVERY_LABELS } from '@/orders/order'
import { STATUS_TOKEN, type ShipAddress } from '@/store/checkout'
import { ELEMENTS_UI_MODE, LINK_DISPLAY, returnUrl, shippingOption, type ElementsShippingOption, type ShippingPart, type TaxSettings } from './elementsSession'
import {
  INTEGRATION_IDENTIFIER, NO_ADAPTIVE_PRICING, PRODUCT_TAX_CODE, SESSION_SECONDS, STRIPE_LINES_MAX, pickupChargeIsLine, pickupChargeLine, productName, stripeLineCount,
  type SessionLineItem, type SessionOrder,
} from './session'

// An office order's Stripe session for the WEBSITE's own page (the site's /pay/<token>): the order the pay page
// charges (session.ts), in the shape the site's card fields mount (elementsSession.ts). Pure: no Stripe, no
// database, no clock of its own.
//
// What it keeps of each:
// - Of the pay page: the lines are the order's as typed, with the typed tax as a last "Sales tax" line while the
//   tax switch is off; the delivery charge is the order's typed amount; no list of payment methods and none left
//   out, so the Stripe account's settings decide (bank debit included, when the account offers it); `order_id`
//   names the session and its payment, so the webhook records the payment on that order (webhook.ts, the pay
//   page's path). It lasts SESSION_SECONDS.
// - Of the website checkout: Stripe's own-page mode; a delivery is made with NO shipping option and an address
//   only this server can write, so it cannot be confirmed until the shipping call has sent both in one update; a
//   pickup has its one option and no address (its typed amount, with the tax switch on, is a line taxed at the
//   studio and there is no option: pickupChargeIsLine, session.ts); Link off; no email on it (the page asks, with
//   Stripe.js).
//
// Never `checkout_id` in its metadata: that key sends a session's events to the website checkout's path, which
// makes a new order from a `checkouts` row. Never `allow_promotion_codes`: an office order takes no code.

/** The word in the return address that says the payment was an office order's: the done page empties no cart for it. */
export const ORDER_RETURN_KIND = 'order'

/** An office order's session on the website's page, as stripe.ts sends it. */
export type OrderSessionRequest = {
  mode: 'payment'
  ui_mode: typeof ELEMENTS_UI_MODE
  integration_identifier: typeof INTEGRATION_IDENTIFIER
  line_items: SessionLineItem[]
  automatic_tax?: { enabled: true }
  adaptive_pricing: typeof NO_ADAPTIVE_PRICING
  /** A delivery only: required for `server_only`. */
  shipping_address_collection?: { allowed_countries: ['US'] }
  /** A delivery only: the browser cannot set the address or the option. */
  permissions?: { update_shipping_details: 'server_only' }
  /** A pickup only: its one option, unless its typed amount is a line (pickupChargeIsLine). A delivery has none until the shipping call. */
  shipping_options?: [ElementsShippingOption]
  wallet_options: { link: { display: typeof LINK_DISPLAY } }
  return_url: string
  client_reference_id: string
  /**
   * The order; its typed delivery amount in cents, as text (DELIVERY_CENTS_KEY); and the request's fingerprint
   * (added by the checkout, fingerprint.ts).
   */
  metadata: { order_id: string; delivery_cents: string; request_fingerprint?: string }
  payment_intent_data: { metadata: { order_id: string } }
  expires_at: number
}

/**
 * The session's metadata key for the order's typed delivery amount. A delivery's session is made with no shipping
 * option (the shipping call writes it), so without this the request would not say what delivery costs, and its
 * fingerprint would not move when the office changes that amount: a session made for the old amount could be handed
 * back. With it the request names every amount the customer pays, as the pay page's does. Nothing reads it back.
 */
export const DELIVERY_CENTS_KEY = 'delivery_cents'

/** client_reference_id is at most 200 characters. */
const REFERENCE_MAX = 200

/**
 * Where Stripe sends the customer after an office order's payment: the site's done page, by the ORDER's own status
 * token (the one its receipt page takes), with `kind=order`. Throws as returnUrl does.
 */
export function orderReturnUrl(siteUrl: string, statusToken: string): string {
  return `${returnUrl(siteUrl, statusToken)}&kind=${ORDER_RETURN_KIND}`
}

/**
 * The session's lines: one per order line, then the typed tax as "Sales tax" while the tax switch is off and there
 * is some. With the switch on every amount is before tax and every line carries PRODUCT_TAX_CODE (a pickup: in
 * tax_details, with the studio's tax location, and its typed amount as a last line named "Pickup" at that same
 * location). The same lines sessionRequest makes; orderSession.test.ts holds the two equal.
 */
function lineItems(order: SessionOrder, settings: TaxSettings): SessionLineItem[] {
  const before = settings.tax ? ({ tax_behavior: 'exclusive' } as const) : {}
  const taxCode = !settings.tax
    ? {}
    : order.delivery === 'pickup'
      ? { tax_details: { tax_code: PRODUCT_TAX_CODE, performance_location: settings.pickupLocation! } }
      : { tax_code: PRODUCT_TAX_CODE }
  const line = (name: string, unitCents: number, quantity: number): SessionLineItem => ({
    price_data: { currency: 'usd', unit_amount: unitCents, product_data: { name: productName(name), ...taxCode }, ...before },
    quantity,
  })
  const items = order.items.map((item) => line(item.title, item.unitCents, item.quantity))
  if (!settings.tax && order.taxCents > 0) items.push(line('Sales tax', order.taxCents, 1))
  // A pickup's typed amount is taxed at the studio too: only a line can name the place (pickupChargeIsLine)
  if (pickupChargeIsLine(order, settings)) items.push(pickupChargeLine(order, settings.pickupLocation!))
  return items
}

/** What the one delivery charge of an office order is, for its tax code: the office typed it, so it is never a carrier's cost. */
const chargeKind = (delivery: SessionOrder['delivery']) => (delivery === 'pickup' ? 'pickup' : delivery === 'local_delivery' ? 'local_delivery' : 'office')

/** The order's one option: its delivery's name at its typed amount, on the taxed code with the tax switch on. */
function orderOption(order: Pick<SessionOrder, 'delivery' | 'shippingCents'>, settings: Pick<TaxSettings, 'tax'>): ElementsShippingOption {
  return shippingOption({ kind: chargeKind(order.delivery), label: DELIVERY_LABELS[order.delivery], amountCents: order.shippingCents }, settings)
}

/**
 * The session for an office order paid on the website's page.
 *
 * Throws (nothing is sent) for a status token that is not one, a site address that is not http(s), an order with
 * no line or more Stripe lines than a session takes, an id longer than Stripe keeps, or a pickup with the tax
 * switch on and no tax location (it would be taxed at the wrong place).
 */
export function orderSessionRequest(order: SessionOrder, settings: TaxSettings, at: { siteUrl: string; statusToken: string; now: Date }): OrderSessionRequest {
  if (!STATUS_TOKEN.test(at.statusToken)) throw new Error('Not a status token.')
  const back = orderReturnUrl(at.siteUrl, at.statusToken)
  if (order.items.length === 0) throw new Error('An order needs a line.')
  if (order.id.length > REFERENCE_MAX) throw new Error('The order id is too long for Stripe.')
  if (stripeLineCount(order, settings) > STRIPE_LINES_MAX) throw new Error('Stripe takes at most 100 lines.')
  if (settings.tax && order.delivery === 'pickup' && !settings.pickupLocation) throw new Error('A pickup needs the tax location.')
  return {
    mode: 'payment',
    ui_mode: ELEMENTS_UI_MODE,
    integration_identifier: INTEGRATION_IDENTIFIER,
    line_items: lineItems(order, settings),
    ...(settings.tax ? { automatic_tax: { enabled: true } } : {}),
    adaptive_pricing: NO_ADAPTIVE_PRICING,
    ...(order.delivery !== 'pickup'
      ? { shipping_address_collection: { allowed_countries: ['US'] }, permissions: { update_shipping_details: 'server_only' } }
      : pickupChargeIsLine(order, settings)
        ? {}
        : { shipping_options: [orderOption(order, settings)] }),
    wallet_options: { link: { display: LINK_DISPLAY } },
    return_url: back,
    client_reference_id: order.id,
    metadata: { order_id: order.id, [DELIVERY_CENTS_KEY]: String(order.shippingCents) },
    payment_intent_data: { metadata: { order_id: order.id } },
    expires_at: Math.floor(at.now.getTime() / 1000) + SESSION_SECONDS,
  }
}

/**
 * The address and the order's one option, for the one update that writes both (never an address alone: a session
 * with an address and no option can be paid with no delivery charged). Throws for a pickup.
 */
export function orderShippingPart(order: Pick<SessionOrder, 'delivery' | 'shippingCents'>, to: { name: string; address: ShipAddress }, settings: Pick<TaxSettings, 'tax'>): ShippingPart {
  if (order.delivery === 'pickup') throw new Error('A pickup takes no address.')
  const { line1, line2, city, state, postal_code } = to.address
  return {
    collected_information: { shipping_details: { name: to.name, address: { line1, ...(line2 ? { line2 } : {}), city, state, postal_code, country: 'US' } } },
    shipping_options: [orderOption(order, settings)],
  }
}
