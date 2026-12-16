import type { ShippingSettings } from '@/settings/shippingValues'
import { boxesFor, type Box, type ShippedLine } from './productShipping'
import { orderOffers, type OfferDraft, type Quote, type RateAddress, type RateLine } from './rates'
import { failureClass, type ShippoQuote, type ShippoRate } from './shippo'
import { zipDistanceMiles } from './zipDistance'

// The rule: a cart and an address in, delivery offers out. Pure of the database, Stripe and Shippo (the quote
// function is handed in). The rate source the checkout calls is built from it (carrierRateSource, at the end).

/** Carrier offers name what a later label purchase needs; the customer sees only the label, the price and the days. */
export type CarrierOfferDraft = OfferDraft & { carrier?: string; serviceToken?: string }

/** The most parcels one cart may send to a carrier, and how many carrier offers are made of the answer. */
export const MAX_PARCELS = 20
export const CARRIER_OFFERS = 3

export const LOCAL_DELIVERY_LABEL = 'Local delivery'
export const FREIGHT_LABEL = 'Freight delivery'

/** The largest amount an offer may have (rates.ts validDraft). */
const MAX_AMOUNT_CENTS = 99_999_999

export type PriceInput = {
  lines: readonly ShippedLine[]
  address: RateAddress
  settings: ShippingSettings
  quote: ShippoQuote
  signal?: AbortSignal
  /** One line per failure of the carrier: its class and status only. */
  log?: (line: string) => void
}

/** A carrier's or service's name as the customer reads it: UPS writes `2nd Day Air®`; the mark is dropped. */
const plain = (name: string) => name.replace(/[®™℠]/g, '').replace(/\s+/g, ' ').trim()

/** The rates of an answer as offers: USD, whole positive cents, the cheapest of each carrier and service, handling added, the three cheapest. */
export function carrierOffers(rates: readonly ShippoRate[], handlingCents: number): CarrierOfferDraft[] {
  const cheapest = new Map<string, ShippoRate>()
  for (const rate of rates) {
    if (rate.currency !== 'USD' || !Number.isInteger(rate.amountCents) || rate.amountCents <= 0) continue
    const key = `${plain(rate.carrier)}\u0000${plain(rate.service)}`
    const held = cheapest.get(key)
    if (held === undefined || rate.amountCents < held.amountCents) cheapest.set(key, rate)
  }
  const offers: CarrierOfferDraft[] = []
  for (const rate of [...cheapest.values()].sort((a, b) => a.amountCents - b.amountCents)) {
    const label = `${plain(rate.carrier)} ${plain(rate.service)}`
    const amountCents = rate.amountCents + handlingCents
    if (label.length > 100 || amountCents > MAX_AMOUNT_CENTS) continue
    const days = rate.estimatedDays !== null && Number.isInteger(rate.estimatedDays) && rate.estimatedDays >= 1 && rate.estimatedDays <= 365 ? rate.estimatedDays : null
    offers.push({ kind: 'carrier', label, amountCents, ...(days === null ? {} : { minDays: days, maxDays: days }), carrier: rate.carrier, serviceToken: rate.serviceToken })
    if (offers.length === CARRIER_OFFERS) break
  }
  return offers
}

/**
 * The offers for a cart sent to an address, in the order they are offered, or `no_rates`.
 *
 * - A line whose shipping is not set, or no ship-from: `no_rates`.
 * - Local delivery, when it is on, the address is in the ship-from's state, and both ZIPs are in the table and within the radius (at it counts): one offer at its fee.
 * - Any freight line: one freight offer, the sum of price times quantity over the freight lines (a sum no offer can hold: `no_rates`); parcel lines ride
 *   with it free; no carrier is asked.
 * - Otherwise one quote for every box of every line (at most 20); the three cheapest, handling added.
 * - A carrier that fails, is slow, or answers nothing usable adds no offer, and is logged once by its class. Local
 *   delivery is still offered when it applies; with no offer at all the answer is `no_rates`.
 */
export async function priceShipping(input: PriceInput): Promise<Quote> {
  const { lines, address, settings, quote, signal, log } = input
  const { shipFrom, localDelivery, handling } = settings
  if (lines.length === 0 || shipFrom === null) return 'no_rates'
  const shipping = lines.map((line) => line.shipping)
  if (shipping.some((one) => one === null)) return 'no_rates'

  const offers: CarrierOfferDraft[] = []

  if (localDelivery !== null && localDelivery.enabled) {
    const miles = zipDistanceMiles(shipFrom.zip, address.postal_code)
    // A ZIP typed with another state than the studio's is not local, whatever the table says of the ZIP
    const sameState = address.state.trim().toUpperCase() === shipFrom.state.trim().toUpperCase()
    if (sameState && miles !== 'unknown' && miles <= localDelivery.radiusMiles) offers.push({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: localDelivery.feeCents })
  }

  let freightCents = 0
  let freight = false
  const boxes: Box[] = []
  for (const line of lines) {
    if (line.shipping?.kind === 'freight') {
      freight = true
      freightCents += line.shipping.priceCents * line.quantity
    } else if (line.shipping?.kind === 'parcel') {
      boxes.push(...boxesFor(line.shipping, line.quantity))
    }
  }

  if (freight) {
    // A freight total that cannot be charged cannot be priced: the whole cart, not a missing offer with others standing
    if (freightCents > MAX_AMOUNT_CENTS) return 'no_rates'
    offers.push({ kind: 'freight', label: FREIGHT_LABEL, amountCents: freightCents })
  } else if (boxes.length >= 1 && boxes.length <= MAX_PARCELS) {
    try {
      const rates = await quote(
        {
          from: { name: shipFrom.name, street1: shipFrom.street1, ...(shipFrom.street2 ? { street2: shipFrom.street2 } : {}), city: shipFrom.city, state: shipFrom.state, zip: shipFrom.zip, phone: shipFrom.phone },
          to: { street1: address.line1, ...(address.line2 ? { street2: address.line2 } : {}), city: address.city, state: address.state, zip: address.postal_code },
          parcels: boxes,
        },
        signal,
      )
      offers.push(...carrierOffers(rates, handling.cents))
    } catch (error) {
      log?.(`Shipping rates: the carrier could not be asked: ${failureClass(error)}`)
    }
  }

  return offers.length === 0 ? 'no_rates' : orderOffers(offers)
}

/** A rate source that takes the abort signal of the checkout's budget (the seam gains it: rates.ts in the storefront branch). */
export interface SignalRateSource {
  quote(lines: readonly RateLine[], address: RateAddress, signal?: AbortSignal): Promise<Quote>
}

export type CarrierRateDeps = {
  /** How each line ships: `shippedLines` (productShipping.ts) over the catalog rows. Throws when the rows cannot be read. */
  shippingOf(lines: readonly RateLine[]): Promise<ShippedLine[]>
  /** The three shipping settings: `getShippingSettings` (settings/queries.ts). Throws when they cannot be read. */
  settings(): Promise<ShippingSettings>
  quote: ShippoQuote
  log?: (line: string) => void
}

/** The real rate source: a failure to read the rows or settings throws (the caller takes it as `no_rates` and logs it). */
export function carrierRateSource(deps: CarrierRateDeps): SignalRateSource {
  return {
    async quote(lines, address, signal) {
      const [shipped, settings] = await Promise.all([deps.shippingOf(lines), deps.settings()])
      return priceShipping({ lines: shipped, address, settings, quote: deps.quote, signal, log: deps.log })
    },
  }
}
