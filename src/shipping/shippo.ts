import 'server-only'

// The one file that talks to Shippo, and the only one that knows its address or its key (SHIPPO_API_KEY). Plain
// fetch, no package. One operation: quote a shipment (rates only; nothing is bought here). Everything else takes
// a ShippoQuote, so every test stands it in; scripts/fakeShippo.ts stands in for Shippo's server.
//
// What is sent: the ship-from address (the studio's own), the customer's street, city, state, ZIP and country, and
// the parcels. Never the customer's name, email or phone: Shippo wants a name on an address, so it gets the fixed
// word `Customer`. Never logged or carried outward: a key, Shippo's message text, an address. A failure is a class
// and, when Shippo answered, its HTTP status: nothing else.

/** The environment read here: SHIPPO_API_KEY, SHIPPO_API_BASE (the fake, with a test key outside production), VERCEL_ENV. */
type Env = { [name: string]: string | undefined }

const SHIPPO_BASE = 'https://api.goshippo.com'
/** The fake's address: plain http on this machine, a port, nothing else. */
const LOCAL_BASE = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/
const TEST_KEY = /^shippo_test_\S+$/
const LIVE_KEY = /^shippo_live_\S+$/

/**
 * How long a quote may take. The checkout's own budget is 8 seconds and starts before its database reads
 * (src/shipping/rates.ts), so this is well under it: a slow Shippo must not cost a local customer their local offer.
 */
export const SHIPPO_TIMEOUT_MS = 5_000

/** The name an address carries to Shippo for the customer. */
export const CUSTOMER_PLACEHOLDER_NAME = 'Customer'

/**
 * Why a quote failed. `refused`: the key guard, before any request. `timeout` and `aborted`: the time ran out, or the
 * caller gave up. `network`: no answer. `rate_limited` (429), `unauthorized` (401, 403), `rejected` (another 4xx: the
 * shipment was not accepted), `server` (5xx), `malformed`: an answer that is not a shipment's.
 */
export type ShippoErrorClass = 'refused' | 'timeout' | 'aborted' | 'network' | 'rate_limited' | 'unauthorized' | 'rejected' | 'server' | 'malformed'

/** A failed quote. Its message is the class alone; it never holds Shippo's text, a key or an address. */
export class ShippoError extends Error {
  constructor(
    readonly kind: ShippoErrorClass,
    readonly status?: number,
  ) {
    super(`Shippo: ${kind}${status === undefined ? '' : ` (${status})`}`)
    this.name = 'ShippoError'
  }
}

/** What to log of a failure of a quote: its class and status, whatever was thrown. */
export function failureClass(error: unknown): string {
  return error instanceof ShippoError ? error.message : 'Shippo: unexpected error'
}

const keyOf = (env: Env) => env.SHIPPO_API_KEY?.trim() ?? ''

/**
 * The key, if the guard lets a call be made: outside production only a test key (`shippo_test_`), in production
 * only a live one (`shippo_live_`). Anything else, no key included, throws `refused`, before any request.
 */
export function guardedKey(env: Env = process.env): string {
  const key = keyOf(env)
  const production = env.VERCEL_ENV === 'production'
  if (!(production ? LIVE_KEY : TEST_KEY).test(key)) throw new ShippoError('refused')
  return key
}

/** Shippo's address, or the fake's (SHIPPO_API_BASE, an http://127.0.0.1:<port> address): only with a test key and never in production. */
function baseOf(env: Env, key: string): string {
  const local = TEST_KEY.test(key) && env.VERCEL_ENV !== 'production' ? LOCAL_BASE.exec(env.SHIPPO_API_BASE?.trim() ?? '') : null
  const port = local ? Number(local[1]) : 0
  return port >= 1 && port <= 65_535 ? `http://127.0.0.1:${port}` : SHIPPO_BASE
}

/** One box, in inches and pounds. */
export type Parcel = { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }

/** The studio's address, as it goes on the shipment. */
export type QuoteFrom = { name: string; street1: string; street2?: string; city: string; state: string; zip: string; phone?: string }
/** The customer's address, as it goes on the shipment: where, never who. */
export type QuoteTo = { street1: string; street2?: string; city: string; state: string; zip: string }
export type Shipment = { from: QuoteFrom; to: QuoteTo; parcels: readonly Parcel[] }

/** A rate, as the rule reads it: the carrier and service named, the service's token (what a later label purchase names), the price in whole cents, USD, and the days when Shippo gives them. */
export type ShippoRate = { carrier: string; service: string; serviceToken: string; amountCents: number; currency: 'USD'; estimatedDays: number | null }

/** Asks for rates for a shipment. Throws ShippoError. The signal ends the wait. */
export type ShippoQuote = (shipment: Shipment, signal?: AbortSignal) => Promise<ShippoRate[]>

/**
 * A price in dollars as Shippo writes it ("12.10", "12.1", "12", "12.100") as whole cents, parsed from the text so no
 * float is ever involved; null for anything else (a sign, an exponent, more than 2 meaningful decimals, spaces, a number).
 */
export function parseCents(amount: unknown): number | null {
  if (typeof amount !== 'string') return null
  const match = /^(\d{1,7})(?:\.(\d{1,2})(0*))?$/.exec(amount)
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

const text = (value: unknown, max = 100): string | null => (typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : null)

/** One rate of an answer, or null when it is not one we can use (no carrier or service, an amount that is not cents, not USD). */
function rateOf(raw: unknown): ShippoRate | null {
  if (typeof raw !== 'object' || raw === null) return null
  const rate = raw as Record<string, unknown>
  const level = typeof rate.servicelevel === 'object' && rate.servicelevel !== null ? (rate.servicelevel as Record<string, unknown>) : {}
  const carrier = text(rate.provider)
  const service = text(level.name)
  const serviceToken = text(level.token)
  const amountCents = parseCents(rate.amount)
  if (carrier === null || service === null || serviceToken === null || amountCents === null || rate.currency !== 'USD') return null
  const days = typeof rate.estimated_days === 'number' && Number.isInteger(rate.estimated_days) && rate.estimated_days >= 1 ? rate.estimated_days : null
  return { carrier, service, serviceToken, amountCents, currency: 'USD', estimatedDays: days }
}

/** The shipment as Shippo takes it. The customer's address carries the placeholder name and no phone or email, and is marked residential (every quote is for a home: carriers add a surcharge for one). */
function bodyOf(shipment: Shipment) {
  const parcel = (box: Parcel) => ({
    length: String(box.lengthIn),
    width: String(box.widthIn),
    height: String(box.heightIn),
    distance_unit: 'in',
    weight: String(box.weightLb),
    mass_unit: 'lb',
  })
  const { from, to } = shipment
  return {
    address_from: { name: from.name, street1: from.street1, ...(from.street2 ? { street2: from.street2 } : {}), city: from.city, state: from.state, zip: from.zip, country: 'US', ...(from.phone ? { phone: from.phone } : {}) },
    address_to: { name: CUSTOMER_PLACEHOLDER_NAME, street1: to.street1, ...(to.street2 ? { street2: to.street2 } : {}), city: to.city, state: to.state, zip: to.zip, country: 'US', is_residential: true },
    parcels: shipment.parcels.map(parcel),
    async: false,
  }
}

export type QuoteOptions = { env?: Env; fetch?: typeof fetch; timeoutMs?: number }

/**
 * Asks Shippo for rates for a shipment (POST /shipments, `async: false`). Rates only: nothing is bought. The guard
 * is checked first. Rates that cannot be used are dropped one by one; an answer with no rates list is `malformed`.
 */
export async function quoteShipment(shipment: Shipment, signal?: AbortSignal, options: QuoteOptions = {}): Promise<ShippoRate[]> {
  const env = options.env ?? process.env
  const key = guardedKey(env)
  if (signal?.aborted) throw new ShippoError('aborted')
  const timeout = AbortSignal.timeout(options.timeoutMs ?? SHIPPO_TIMEOUT_MS)
  const both = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(`${baseOf(env, key)}/shipments/`, {
      method: 'POST',
      headers: { Authorization: `ShippoToken ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(bodyOf(shipment)),
      signal: both,
      cache: 'no-store',
    })
  } catch {
    throw new ShippoError(signal?.aborted ? 'aborted' : timeout.aborted ? 'timeout' : 'network')
  }
  const { status } = response
  if (status === 401 || status === 403) throw new ShippoError('unauthorized', status)
  if (status === 429) throw new ShippoError('rate_limited', status)
  if (status >= 500) throw new ShippoError('server', status)
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  let answer: unknown
  try {
    answer = await response.json()
  } catch {
    throw new ShippoError(signal?.aborted ? 'aborted' : timeout.aborted ? 'timeout' : 'malformed', status)
  }
  const rates = typeof answer === 'object' && answer !== null ? (answer as { rates?: unknown }).rates : undefined
  if (!Array.isArray(rates)) throw new ShippoError('malformed', status)
  return rates.map(rateOf).filter((rate): rate is ShippoRate => rate !== null)
}
