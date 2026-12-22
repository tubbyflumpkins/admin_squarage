import { localDeliveryFeeCents, type ShippingSettings } from '@/settings/shippingValues'
import { boxesFor, type Box, type ShippedLine } from './productShipping'
import { RatesUnknown, SECOND_TRY_NEEDS_MS, orderOffers, type OfferDraft, type Quote, type RateAddress, type RateBudget } from './rates'
import { ShippoError, failureClass, type Shipment, type ShippoQuote, type ShippoRate } from './shippo'
import { zipDistanceMiles } from './zipDistance'

// The rule: a cart and an address in, delivery offers out. Pure of the database, Stripe and Shippo (the quote
// function is handed in). The rate source the checkout calls (composedRateSource, composedSource.ts) reads the rows and settings and calls it: it is the only way in.

/** Carrier offers name what a later label purchase needs; the customer sees only the label, the price and the days. */
export type CarrierOfferDraft = OfferDraft & { carrier?: string; serviceToken?: string }

/** The most parcels one cart may send to a carrier, and how many carrier offers are made of the answer. */
export const MAX_PARCELS = 20
export const CARRIER_OFFERS = 3

/**
 * The carriers the website's checkout offers, as Shippo names them (the owner, 2026-12-21: UPS only). Another
 * carrier is one more word here. A rate of any other carrier is never offered to a customer, whatever Shippo
 * answers. The office's label prices do not read this: they list every carrier.
 */
export const CHECKOUT_CARRIERS: readonly string[] = ['UPS']

export const LOCAL_DELIVERY_LABEL = 'Local delivery'
export const FREIGHT_LABEL = 'Freight delivery'

/** The largest amount an offer may have (rates.ts validDraft). */
const MAX_AMOUNT_CENTS = 99_999_999

export type PriceInput = {
  lines: readonly ShippedLine[]
  /** The items' subtotal, price times quantity over the lines, before any discount, tax or delivery: what local delivery's free-from amount is compared with. */
  subtotalCents: number
  address: RateAddress
  settings: ShippingSettings
  quote: ShippoQuote
  signal?: AbortSignal
  /** How much of the call's time is left. Without it the carrier is never asked a second time. */
  budget?: RateBudget
  /** One line per quote the carrier had nothing to offer for: counts and failure classes only. */
  log?: (line: string) => void
  /** The pause before a busy carrier is asked again (a timer that the signal ends early, when left out). A test names its own. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * How long a carrier that said it is busy is left alone before the second try. Asked again at once it says the
 * same (seen 2026-12-22, every time). Short enough to fit: a first answer of two seconds, this, and the four
 * seconds a second try needs are inside the call's eight.
 */
export const BUSY_WAIT_MS = 1_500

/** A timer the signal ends early. */
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })

/** A carrier's or service's name as the customer reads it: UPS writes `2nd Day Air®`; the mark is dropped. */
const plain = (name: string) => name.replace(/[®™℠]/g, '').replace(/\s+/g, ' ').trim()

/** A carrier's name with case, spaces and marks taken out: how two spellings of one carrier are told to be the same. */
const carrierKey = (name: string) => plain(name).replace(/\s/g, '').toLowerCase()
const OFFERED = new Set(CHECKOUT_CARRIERS.map(carrierKey))
/** Whether the checkout offers this carrier: its whole name is one of CHECKOUT_CARRIERS (USPS is not UPS, nor is another carrier whose name starts with it). */
const offered = (carrier: string) => OFFERED.has(carrierKey(carrier))

/** The days of a rate when they can be told to a customer: whole days from 1 to 365. Otherwise not known. */
const daysOf = (rate: ShippoRate) => (rate.estimatedDays !== null && Number.isInteger(rate.estimatedDays) && rate.estimatedDays >= 1 && rate.estimatedDays <= 365 ? rate.estimatedDays : null)

/**
 * The rates no other rate of the list beats, in the list's order. One beats another when it costs the same or less
 * AND takes the same days or fewer: no one would choose the other (seen on the live site 2026-12-22: UPS Ground
 * Saver at $43.36 in 2 days beside UPS Ground at $24.68 in 1 day). Of two with the same price and days the first
 * stands. A rate whose days are not known is kept and beats no one.
 */
function unbeaten(rates: readonly ShippoRate[]): ShippoRate[] {
  return rates.filter((one, at) => {
    const days = daysOf(one)
    if (days === null) return true
    return !rates.some((other, where) => {
      const otherDays = daysOf(other)
      if (where === at || otherDays === null || other.amountCents > one.amountCents || otherDays > days) return false
      // the same in both: the earlier one stands
      return other.amountCents < one.amountCents || otherDays < days || where < at
    })
  })
}

/**
 * The rates of an answer as offers: only the carriers the checkout offers (every other rate is dropped first), USD,
 * whole positive cents, the cheapest of each carrier and service, then without any that another beats on price and
 * days (unbeaten), handling added, the three cheapest. Each offer says the handling that is in its amount
 * (`handlingCents`): with none, the charge is the carrier's own and is not taxed. This is the customer's list only:
 * the label screen asks for its own prices and shows every service.
 */
export function carrierOffers(rates: readonly ShippoRate[], handlingCents: number): CarrierOfferDraft[] {
  const cheapest = new Map<string, ShippoRate>()
  for (const rate of rates) {
    if (!offered(rate.carrier)) continue
    if (rate.currency !== 'USD' || !Number.isInteger(rate.amountCents) || rate.amountCents <= 0) continue
    const key = `${plain(rate.carrier)}\u0000${plain(rate.service)}`
    const held = cheapest.get(key)
    if (held === undefined || rate.amountCents < held.amountCents) cheapest.set(key, rate)
  }
  const labelOf = (rate: ShippoRate) => `${plain(rate.carrier)} ${plain(rate.service)}`
  // Only a rate that can itself be offered stands against the others: one that cannot (a label or an amount no offer can hold) beats no one
  const fit = [...cheapest.values()].filter((rate) => labelOf(rate).length <= 100 && rate.amountCents + handlingCents <= MAX_AMOUNT_CENTS).sort((a, b) => a.amountCents - b.amountCents)
  return unbeaten(fit).slice(0, CARRIER_OFFERS).map((rate) => {
    const days = daysOf(rate)
    return { kind: 'carrier', label: labelOf(rate), amountCents: rate.amountCents + handlingCents, ...(days === null ? {} : { minDays: days, maxDays: days }), carrier: rate.carrier, serviceToken: rate.serviceToken, handlingCents }
  })
}

/** One try of the carrier: what it answered (and whether a carrier the checkout offers said it was busy), or what was thrown. */
type Try = { rates: readonly ShippoRate[]; messages: number; busy: boolean } | { error: unknown }

/** A failure worth one more try: no answer at all, or the carrier's own fault (5xx). Never a 4xx (a refused shipment, a bad key, 429), a timeout, or the caller giving up. */
const passing = (error: unknown) => error instanceof ShippoError && (error.kind === 'network' || error.kind === 'server')

/** The failures that say nothing of the shipment: the carrier was not reached, was slow, is asked too often, or the caller stopped waiting. */
const UNSAID: readonly string[] = ['network', 'server', 'timeout', 'rate_limited', 'aborted']

/** Whether a try left the rates not known (asking again may answer), as against known to be none. */
const notKnown = (one: Try) => ('error' in one ? one.error instanceof ShippoError && UNSAID.includes(one.error.kind) : one.busy)

/** A carrier's name as a log line may hold it: a plain short word of Shippo's (UPS, USPS, FedEx), else "other". Never free text. */
const carrierName = (name: string) => (/^[A-Za-z][A-Za-z0-9 ]{0,19}$/.test(plain(name)) ? plain(name) : 'other')

/** What one try is said to have answered: how many rates per carrier name (or none), how many messages and whether the carrier was busy, or the failure's class. Counts only. */
function saidOf(one: Try): string {
  if ('error' in one) return `the carrier could not be asked: ${failureClass(one.error)}`
  const counts = new Map<string, number>()
  for (const rate of one.rates) counts.set(carrierName(rate.carrier), (counts.get(carrierName(rate.carrier)) ?? 0) + 1)
  const rates = counts.size === 0 ? 'none' : [...counts].map(([name, count]) => `${name} ${count}`).join(', ')
  return `rates ${rates}, messages ${one.messages}${one.busy ? ', the carrier was busy' : ''}`
}

/**
 * The line written when the carrier had nothing to offer, so the day it happens on Production it can be seen: how
 * many parcels, how many tries, and for each try its counts or its failure's class. Never the address, the ZIP, a
 * name, a message's text or an id.
 */
export function nothingToOfferLine(parcels: number, tries: readonly Try[]): string {
  return `Shipping rates: nothing to offer (parcels ${parcels}, tries ${tries.length}). ${tries.map((one, at) => `Try ${at + 1}: ${saidOf(one)}.`).join(' ')}`
}

/**
 * The carrier's offers for a shipment, asked once, and once more when the first try has nothing usable (an answer
 * that makes no offer, a network error, a 5xx) while at least SECOND_TRY_NEEDS_MS of the call's time are left and
 * the caller has not given up. Never a third time. Shippo's answer sometimes comes back without a carrier's rates
 * (seen on its test key, 2026-12-21: 4 of 12 quotes for two boxes had none, and the same cart priced a minute
 * before and after), so one such answer left a customer with nothing to pay for. An answer that holds only rates
 * the checkout does not offer (another carrier's) is such an answer too. The offers are those of the try that
 * answered with them. With none, one line is logged: it counts every carrier's rates, offered or not, so the logs
 * show what was dropped.
 *
 * A carrier the checkout offers that says it is busy (ShippoAnswer.busy: UPS's "Too Many Requests", the reason
 * behind those empty answers, read 2026-12-22) is left alone for BUSY_WAIT_MS before the second try, and only when
 * the wait fits before the four seconds: asked again at once it says the same.
 *
 * `unknown`, in place of no offers, when the last try says nothing of the shipment (notKnown): the carrier was busy,
 * slow or not reached. Asking again later may answer, so it is never told as "no rates for this address".
 */
async function askCarrier(quote: ShippoQuote, shipment: Shipment, handlingCents: number, input: Pick<PriceInput, 'signal' | 'budget' | 'log' | 'wait'>): Promise<CarrierOfferDraft[] | 'unknown'> {
  const tries: Try[] = []
  for (;;) {
    let again: boolean
    let waitMs = 0
    try {
      const answer = await quote(shipment, input.signal)
      const offers = carrierOffers(answer.rates, handlingCents)
      if (offers.length > 0) return offers
      const busy = (answer.busy ?? []).some(offered)
      tries.push({ rates: answer.rates, messages: answer.messages, busy })
      again = true
      if (busy) waitMs = BUSY_WAIT_MS
    } catch (error) {
      tries.push({ error })
      again = passing(error)
    }
    if (!again || tries.length >= 2 || input.signal?.aborted || input.budget === undefined || input.budget.leftMs() < SECOND_TRY_NEEDS_MS + waitMs) break
    if (waitMs > 0) {
      await (input.wait ?? pause)(waitMs, input.signal)
      if (input.signal?.aborted) break
    }
  }
  input.log?.(nothingToOfferLine(shipment.parcels.length, tries))
  return notKnown(tries[tries.length - 1]) ? 'unknown' : []
}

/**
 * The offers for a cart sent to an address, in the order they are offered, or `no_rates`.
 *
 * - A line whose shipping is not set, or no ship-from: `no_rates`.
 * - Local delivery, when it is on, the address is in the ship-from's state, and both ZIPs are in the table and within the radius (at it counts): one offer at its fee,
 *   or at $0 when the setting has a free-from amount and the items' subtotal is that amount or more (`localDeliveryFeeCents`).
 * - Any freight line: one freight offer, the sum of price times quantity over the freight lines (a sum no offer can hold: `no_rates`); parcel lines ride
 *   with it free; no carrier is asked.
 * - Otherwise one quote for every box of every line (at most 20); the three cheapest of the carriers the checkout
 *   offers (CHECKOUT_CARRIERS), handling added. Only other carriers' rates is nothing to offer, as an empty answer is.
 * - A carrier that fails, is slow, or answers nothing usable is asked once more when the call's time allows
 *   (askCarrier), and then adds no offer, with one line logged (counts and classes only). Local delivery is still
 *   offered when it applies; with no offer at all the answer is `no_rates`.
 * - But when the carrier could not say (it was busy, slow or not reached) and there is no other offer, this throws
 *   RatesUnknown: nothing is known of the address, so it is never `no_rates`.
 */
export async function priceShipping(input: PriceInput): Promise<Quote> {
  const { lines, subtotalCents, address, settings, quote, signal, budget, log } = input
  const { shipFrom, localDelivery, handling } = settings
  if (lines.length === 0 || shipFrom === null) return 'no_rates'
  const shipping = lines.map((line) => line.shipping)
  if (shipping.some((one) => one === null)) return 'no_rates'

  const offers: CarrierOfferDraft[] = []

  if (localDelivery !== null && localDelivery.enabled) {
    const miles = zipDistanceMiles(shipFrom.zip, address.postal_code)
    // A ZIP typed with another state than the studio's is not local, whatever the table says of the ZIP
    const sameState = address.state.trim().toUpperCase() === shipFrom.state.trim().toUpperCase()
    if (sameState && miles !== 'unknown' && miles <= localDelivery.radiusMiles) offers.push({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: localDeliveryFeeCents(localDelivery, subtotalCents) })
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
    const shipment: Shipment = {
      from: { name: shipFrom.name, street1: shipFrom.street1, ...(shipFrom.street2 ? { street2: shipFrom.street2 } : {}), city: shipFrom.city, state: shipFrom.state, zip: shipFrom.zip, phone: shipFrom.phone },
      to: { street1: address.line1, ...(address.line2 ? { street2: address.line2 } : {}), city: address.city, state: address.state, zip: address.postal_code },
      parcels: boxes,
    }
    const carrier = await askCarrier(quote, shipment, handling.cents, { signal, budget, log, wait: input.wait })
    if (carrier !== 'unknown') offers.push(...carrier)
    else if (offers.length === 0) throw new RatesUnknown()
  }

  return offers.length === 0 ? 'no_rates' : orderOffers(offers)
}
