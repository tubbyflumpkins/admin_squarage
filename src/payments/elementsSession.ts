import { STATUS_TOKEN, type Delivery, type ShipAddress } from '@/store/checkout'
import { frozenLineName, type FrozenLine } from '@/store/freeze'
import { LINES_HASH_KEY, linesHash } from '@/store/linesHash'
import { MAX_OFFERS, type OfferDraft } from '@/shipping/rates'
import { INTEGRATION_IDENTIFIER, NO_ADAPTIVE_PRICING, PRODUCT_TAX_CODE, deliveryTaxCode, productName, type DeliveryCharge, type SessionLineItem } from './session'

// The website checkout's Checkout Session (the design's "The Stripe session"): the second request builder, beside
// sessionRequest. Stripe's own-page mode (`ui_mode: 'elements'`): the site's page draws everything, only the
// payment fields are Stripe's, and only this server can set the address and the delivery offers
// (`permissions.update_shipping_details: 'server_only'`). Pure: no Stripe, no database, no clock of its own.
// stripe.ts hands these to the SDK typed as its params, so the typecheck holds every name to the installed package.
//
// Three rules the shapes below keep, each seen on the sandbox by the spike:
// - A delivery session is made with NO shipping_options: it cannot be confirmed until the shipping update.
// - The address and the offers go to Stripe in ONE update, never an address alone: a session with an address and
//   no offer can be paid with no shipping charged. ShippingPart cannot be built without at least one offer.
// - Never `payment_method_types` (the account's settings decide, less ACH), never
//   `payment_intent_data.receipt_email` (Stripe's own receipt stays off: the customer gets one email, ours).

/** Stripe's own-page mode: the session answers a client secret and no url (SessionCreateParams.ui_mode). */
export const ELEMENTS_UI_MODE = 'elements'
/** Left out of a website checkout: ACH Direct Debit, so an order always means paid (cards, wallets and Klarna pay at once). */
export const EXCLUDED_METHODS = ['us_bank_account'] as const
/** Link is off on the website checkout (the design's call, the owner's to change): this one flag brings it back. */
export const LINK_DISPLAY = 'never'
/** What a pickup's one shipping option is called. */
export const PICKUP_LABEL = 'Pickup'

/** A delivery offer, or a pickup's $0 option, as Stripe takes it. */
export type ElementsShippingOption = {
  shipping_rate_data: {
    type: 'fixed_amount'
    display_name: string
    fixed_amount: { amount: number; currency: 'usd' }
    tax_behavior?: 'exclusive'
    tax_code?: string
    delivery_estimate?: { minimum?: { unit: 'business_day'; value: number }; maximum?: { unit: 'business_day'; value: number } }
  }
}

/** A website checkout's session, as stripe.ts sends it. */
export type ElementsSessionRequest = {
  mode: 'payment'
  ui_mode: typeof ELEMENTS_UI_MODE
  integration_identifier: typeof INTEGRATION_IDENTIFIER
  line_items: SessionLineItem[]
  automatic_tax?: { enabled: true }
  /** Off, always: the Dashboard's Adaptive Pricing switch never decides the currency (NO_ADAPTIVE_PRICING). */
  adaptive_pricing: typeof NO_ADAPTIVE_PRICING
  /**
   * A cart only: the page may apply a discount code to it (Stripe.js's applyPromotionCode). Never on a link's
   * session, where the key is not sent and Stripe refuses a code. A session is never made with a discount of its
   * own (`discounts`): Stripe takes one or the other, and this server never chooses a code.
   */
  allow_promotion_codes?: true
  /** A delivery only: required for `server_only`. */
  shipping_address_collection?: { allowed_countries: ['US'] }
  /** A delivery only: the browser cannot set the address or pick an offer the server did not write. */
  permissions?: { update_shipping_details: 'server_only' }
  /** A pickup only: its one $0 option. A delivery has none at creation. */
  shipping_options?: [ElementsShippingOption]
  excluded_payment_method_types: ['us_bank_account']
  wallet_options: { link: { display: typeof LINK_DISPLAY } }
  return_url: string
  client_reference_id: string
  /**
   * The order and the checkout; the hash of the lines it is made with (linesHash: written again by every update that
   * carries lines); and the request's fingerprint, added by the start call (fingerprint.ts), never here.
   */
  metadata: { order_id: string; checkout_id: string; lines_hash: string; request_fingerprint?: string }
  payment_intent_data: { metadata: { order_id: string; checkout_id: string } }
  expires_at: number
}

/** The address and the offers, together: the only way either is written to a session. */
export type ShippingPart = {
  collected_information: { shipping_details: { name: string; address: { line1: string; line2?: string; city: string; state: string; postal_code: string; country: 'US' } } }
  shipping_options: [ElementsShippingOption, ...ElementsShippingOption[]]
}

/**
 * A session's lines with their hash, together: the only way lines are written to an open session (linesPart). The
 * metadata of an update is merged into the session's (docs.stripe.com/api/checkout/sessions/update: a key is
 * unset only by posting it empty), so the order, the checkout and the fingerprint stay.
 */
export type LinesPart = { line_items: SessionLineItem[]; metadata: { lines_hash: string } }

/** One update of an open session: its lines again, its address and offers, or all three at once. */
export type ElementsUpdate = LinesPart | ShippingPart | (LinesPart & ShippingPart)

/** The tax switch, and the studio's tax location for a pickup (taxPickupLocation). */
export type TaxSettings = { tax: boolean; pickupLocation: string | null }

/** What the builder reads of a checkout. `kind`: a cart takes discount codes, a custom link never does. */
export type ElementsCheckout = {
  kind: 'cart' | 'link'
  checkoutId: string
  orderId: string
  statusToken: string
  delivery: Delivery
  lines: readonly Pick<FrozenLine, 'variantId' | 'productId' | 'title' | 'variantTitle' | 'quantity' | 'unitCents'>[]
  expiresAt: Date
}

/** client_reference_id and a metadata value are at most 200 and 500 characters: an id of ours is far under both. */
const ID_MAX = 200

/**
 * The session's lines for a checkout's frozen lines: one each, named as an order's line is. Tax on: every amount
 * is before tax and every line carries PRODUCT_TAX_CODE; a pickup carries it in tax_details with the studio's
 * tax location, so it is taxed at the studio and not at the card's ZIP. Tax off: no tax fields at all, as
 * sessionRequest. Throws for a pickup with tax on and no location: that request would tax at the wrong place.
 */
export function elementsLineItems(lines: readonly Pick<FrozenLine, 'title' | 'variantTitle' | 'quantity' | 'unitCents'>[], delivery: Delivery, settings: TaxSettings): SessionLineItem[] {
  if (settings.tax && delivery === 'pickup' && !settings.pickupLocation) throw new Error('A pickup needs the tax location.')
  const before = settings.tax ? ({ tax_behavior: 'exclusive' } as const) : {}
  const taxCode = !settings.tax
    ? {}
    : delivery === 'pickup'
      ? { tax_details: { tax_code: PRODUCT_TAX_CODE, performance_location: settings.pickupLocation! } }
      : { tax_code: PRODUCT_TAX_CODE }
  return lines.map((line) => ({
    price_data: { currency: 'usd', unit_amount: line.unitCents, product_data: { name: productName(frozenLineName(line)), ...taxCode }, ...before },
    quantity: line.quantity,
  }))
}

/**
 * The lines for one update of an open session, with their hash: never lines alone, or the session's hash would
 * name lines it no longer holds.
 */
export function linesPart(lines: ElementsCheckout['lines'], delivery: Delivery, settings: TaxSettings): LinesPart {
  return { line_items: elementsLineItems(lines, delivery, settings), metadata: { [LINES_HASH_KEY]: linesHash(lines) } }
}

/**
 * One shipping option: a fixed amount under its label, with its days when known. With the tax switch on it carries
 * the tax code its kind of charge has (deliveryTaxCode: a carrier's price with no handling in it is not taxed, every
 * other delivery charge is). The offer's `handlingCents` is read for that and never sent.
 */
export function shippingOption(
  draft: Pick<OfferDraft, 'label' | 'amountCents' | 'minDays' | 'maxDays' | 'handlingCents'> & { kind: DeliveryCharge['kind'] },
  settings: Pick<TaxSettings, 'tax'>,
): ElementsShippingOption {
  const day = (value: number) => ({ unit: 'business_day', value }) as const
  const estimate = {
    ...(draft.minDays === undefined ? {} : { minimum: day(draft.minDays) }),
    ...(draft.maxDays === undefined ? {} : { maximum: day(draft.maxDays) }),
  }
  return {
    shipping_rate_data: {
      type: 'fixed_amount',
      display_name: draft.label,
      fixed_amount: { amount: draft.amountCents, currency: 'usd' },
      ...(settings.tax ? { tax_behavior: 'exclusive' as const, tax_code: deliveryTaxCode({ kind: draft.kind, handlingCents: draft.handlingCents }) } : {}),
      ...(draft.minDays === undefined && draft.maxDays === undefined ? {} : { delivery_estimate: estimate }),
    },
  }
}

/**
 * The address a session returns the customer to: `<site>/checkout/done?t=<statusToken>`. The address says
 * nothing about paying: the done page asks by the token. Throws for a token that is not a status token or a
 * site address that is not a plain http(s) origin.
 */
export function returnUrl(siteUrl: string, statusToken: string): string {
  if (!STATUS_TOKEN.test(statusToken)) throw new Error('Not a status token.')
  const site = new URL(siteUrl)
  if (site.protocol !== 'https:' && site.protocol !== 'http:') throw new Error('The site address is not http(s).')
  return `${site.origin}/checkout/done?t=${statusToken}`
}

/**
 * The Checkout Session for a website checkout, in one of two shapes that cannot become each other (so a change
 * of delivery makes a new session).
 *
 * Delivery: an address is collected, by this server only; no shipping option yet, so it cannot be confirmed
 * until the shipping update writes the address and the offers.
 * Pickup: no address, no permissions; one $0 "Pickup" option; each line taxed at the studio's tax location.
 *
 * Both: Stripe's own-page mode, the lines from the frozen lines, tax by the Settings switch as /pay
 * (automatic_tax and the tax codes only when it is on), Adaptive Pricing off (US dollars, whatever the Dashboard
 * says), discount codes allowed on a cart and never on a link (`allow_promotion_codes`), ACH left out, Link off, the order and the checkout named
 * in the session's and the payment's metadata, the hash of its lines in the session's (linesHash), Stripe's label
 * for the integration as sessionRequest sends it, expiring when the checkout does.
 *
 * Throws (nothing is sent) with no line, an id longer than Stripe keeps, a bad token or site address, or a
 * pickup with tax on and no tax location.
 */
export function elementsSessionRequest(checkout: ElementsCheckout, settings: TaxSettings, at: { siteUrl: string }): ElementsSessionRequest {
  if (checkout.lines.length === 0) throw new Error('A checkout needs a line.')
  if (checkout.orderId.length > ID_MAX || checkout.checkoutId.length > ID_MAX) throw new Error('An id is too long for Stripe.')
  const names = { order_id: checkout.orderId, checkout_id: checkout.checkoutId }
  return {
    mode: 'payment',
    ui_mode: ELEMENTS_UI_MODE,
    integration_identifier: INTEGRATION_IDENTIFIER,
    line_items: elementsLineItems(checkout.lines, checkout.delivery, settings),
    ...(settings.tax ? { automatic_tax: { enabled: true } } : {}),
    adaptive_pricing: NO_ADAPTIVE_PRICING,
    // Only a cart, and only by the exact word: anything else (a link, a kind this code does not know) takes no code
    ...(checkout.kind === 'cart' ? { allow_promotion_codes: true as const } : {}),
    ...(checkout.delivery === 'pickup'
      ? { shipping_options: [shippingOption({ kind: 'pickup', label: PICKUP_LABEL, amountCents: 0 }, settings)] }
      : { shipping_address_collection: { allowed_countries: ['US'] }, permissions: { update_shipping_details: 'server_only' } }),
    excluded_payment_method_types: [...EXCLUDED_METHODS],
    wallet_options: { link: { display: LINK_DISPLAY } },
    return_url: returnUrl(at.siteUrl, checkout.statusToken),
    client_reference_id: checkout.orderId,
    metadata: { ...names, [LINES_HASH_KEY]: linesHash(checkout.lines) },
    payment_intent_data: { metadata: { ...names } },
    expires_at: Math.floor(checkout.expiresAt.getTime() / 1000),
  }
}

/**
 * The address and the offers for one update, together. The offers are sent in the order given (Stripe selects
 * the first). Throws with no offer, or more than Stripe takes: an address is never written alone.
 */
export function shippingPart(to: { name: string; address: ShipAddress }, offers: readonly OfferDraft[], settings: Pick<TaxSettings, 'tax'>): ShippingPart {
  if (offers.length === 0) throw new Error('An address is never sent without an offer.')
  if (offers.length > MAX_OFFERS) throw new Error('Stripe takes at most five shipping options.')
  const { line1, line2, city, state, postal_code } = to.address
  const [first, ...rest] = offers.map((offer) => shippingOption(offer, settings))
  return {
    collected_information: { shipping_details: { name: to.name, address: { line1, ...(line2 ? { line2 } : {}), city, state, postal_code, country: 'US' } } },
    shipping_options: [first, ...rest],
  }
}

/**
 * What of a session's request cannot be updated in place, for its fingerprint (fingerprint.ts): everything but
 * the lines' own names, prices and quantities (the lines' tax shape stays: it follows the switch and the
 * delivery), the lines' hash (it moves with the lines), the clock, and the fingerprint itself. So the kind of
 * session, the delivery shape, the return address, the excluded methods, the Link flag, the tax switch, the
 * pickup location and whether it takes discount codes are all in it; lines, the address and the offers are not.
 * (So every cart session open when discount codes shipped is replaced at its next start call: expected.)
 */
export function elementsFixedPart(request: ElementsSessionRequest): unknown {
  // JSON leaves out a key whose value is undefined, as requestFingerprint relies on too
  const price = request.line_items[0].price_data
  return {
    ...request,
    line_items: undefined,
    expires_at: undefined,
    metadata: { ...request.metadata, request_fingerprint: undefined, [LINES_HASH_KEY]: undefined },
    line_shape: { ...price, unit_amount: undefined, product_data: { ...price.product_data, name: undefined } },
  }
}
