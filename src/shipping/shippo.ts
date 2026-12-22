import 'server-only'
import { isProduction } from '@/lib/production'

// The one file that talks to Shippo, and the only one that knows its address or its key (SHIPPO_API_KEY). Plain
// fetch, no package. One operation: quote a shipment (rates only; nothing is bought here). Everything else takes
// a ShippoQuote, so every test stands it in; scripts/fakeShippo.ts stands in for Shippo's server.
//
// What is sent: the ship-from address (the studio's own), the customer's street, city, state, ZIP and country, and
// the parcels. Never the customer's name, email or phone: Shippo wants a name on an address, so it gets the fixed
// word `Customer`. Never logged or carried outward: a key, Shippo's message text, an address. A failure is a class
// and, when Shippo answered, its HTTP status: nothing else.

/** The environment read here: SHIPPO_API_KEY, SHIPPO_API_BASE (the fake, with a test key outside production), and what isProduction reads. */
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
    /** Shippo's own status word for an answer we do not know (upper case letters only, short): said to the office, never logged with anything else */
    readonly word?: string,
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
 * Production is isProduction (VERCEL_ENV and NODE_ENV both), so a laptop holding Production's settings file
 * is outside it and its live key is refused.
 */
export function guardedKey(env: Env = process.env): string {
  const key = keyOf(env)
  if (!(isProduction(env) ? LIVE_KEY : TEST_KEY).test(key)) throw new ShippoError('refused')
  return key
}

/** Shippo's address, or the fake's (SHIPPO_API_BASE, an http://127.0.0.1:<port> address): only with a test key and never in production. */
function baseOf(env: Env, key: string): string {
  const local = TEST_KEY.test(key) && !isProduction(env) ? LOCAL_BASE.exec(env.SHIPPO_API_BASE?.trim() ?? '') : null
  const port = local ? Number(local[1]) : 0
  return port >= 1 && port <= 65_535 ? `http://127.0.0.1:${port}` : SHIPPO_BASE
}

/** One box, in inches and pounds. */
export type Parcel = { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }

/** The studio's address, as it goes on the shipment. */
export type QuoteFrom = { name: string; street1: string; street2?: string; city: string; state: string; zip: string; phone?: string }
/** The studio's address on a LABEL: also its own email, which USPS asks for. Never the customer's. */
export type LabelFrom = QuoteFrom & { email?: string }
/** The customer's address, as it goes on the shipment: where, never who. */
export type QuoteTo = { street1: string; street2?: string; city: string; state: string; zip: string }
export type Shipment = { from: QuoteFrom; to: QuoteTo; parcels: readonly Parcel[] }

/** A rate, as the rule reads it: the carrier and service named, the service's token (what a later label purchase names), the price in whole cents, USD, and the days when Shippo gives them. */
export type ShippoRate = { carrier: string; service: string; serviceToken: string; amountCents: number; currency: 'USD'; estimatedDays: number | null }

/**
 * What a quote answered: the rates that can be used, and how many messages Shippo sent with them (why a carrier gave
 * none). The messages are counted, never kept: their text is Shippo's and may quote the shipment. `busy`: the
 * carriers that said, in a message, that they could not answer now (busyCarriers), by name only. Left out or empty: none did.
 */
export type ShippoAnswer = { rates: ShippoRate[]; messages: number; busy?: readonly string[] }

/** Asks for rates for a shipment. Throws ShippoError. The signal ends the wait. */
export type ShippoQuote = (shipment: Shipment, signal?: AbortSignal) => Promise<ShippoAnswer>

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

/**
 * The carriers that said they could not answer now, each once, in the order met: a message whose code is UPS's 10429
 * or whose words are "too many requests", or one that says the carrier timed out. Shippo relays these with status
 * SUCCESS and no rate of that carrier (seen on its test key, 2026-12-22: UPS, twice in one answer). It is not "no
 * rate for this shipment": the same shipment priced when asked again later. Only the carrier's name leaves, and only
 * a plain short one; the words do not.
 */
export function busyCarriers(messages: unknown): string[] {
  if (!Array.isArray(messages)) return []
  const found: string[] = []
  for (const item of messages) {
    if (typeof item !== 'object' || item === null) continue
    const { source, code, text: words } = item as { source?: unknown; code?: unknown; text?: unknown }
    if (typeof source !== 'string' || !/^[A-Za-z][A-Za-z0-9 ]{0,19}$/.test(source)) continue
    const said = typeof words === 'string' ? words : ''
    if (String(code ?? '') !== '10429' && !/too many requests|timed out/i.test(said)) continue
    if (!found.includes(source)) found.push(source)
  }
  return found
}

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
 * One request, never a second: the rule that asks again is priceShipping's (the checkout's quote), not this call's.
 */
export async function quoteShipment(shipment: Shipment, signal?: AbortSignal, options: QuoteOptions = {}): Promise<ShippoAnswer> {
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
  const messages = (answer as { messages?: unknown }).messages
  return { rates: rates.map(rateOf).filter((rate): rate is ShippoRate => rate !== null), messages: Array.isArray(messages) ? messages.length : 0, busy: busyCarriers(messages) }
}

// ---------------------------------------------------------------------------------------------------------
// Labels (task A6): the same file, the same guard, the same rule that nothing of a customer's reaches a log or an
// error. What leaves for a label is the ship-from, the recipient's name and street address, and the parcels:
// never the customer's email, never a phone. The calls that spend money (a purchase) and the ones that find a
// purchase again are here, so the rule about them (src/shipping/buy.ts) can be read against what Shippo does.

/** How long each label call may take. A purchase is slow (the carrier is asked for the label); the rest are plain reads. */
export const LABEL_QUOTE_TIMEOUT_MS = 20_000
export const PURCHASE_TIMEOUT_MS = 45_000
export const SHIPPO_READ_TIMEOUT_MS = 15_000

/** The recipient on a label: a name is required, a phone and an email are never sent. */
export type LabelTo = QuoteTo & { name: string }
/** `mark` is kept by Shippo on the shipment (its `metadata`), so a rate can later be tied to the order it was quoted for. */
export type LabelShipment = { from: LabelFrom; to: LabelTo; parcels: readonly Parcel[]; mark: string }

/** A rate that can be bought: the rate's own id with it. */
export type LabelRate = ShippoRate & { rateId: string; /** The Shippo shipment the rate was quoted on, when the answer names it */ shipmentId: string | null }

export type LabelQuote = { rates: LabelRate[]; /** Shippo's own messages on the answer (why there may be no rates) */ messages: string[] }

type Call = { method: 'GET' | 'POST'; path: string; body?: unknown; timeoutMs: number; signal?: AbortSignal }
type Answered = { status: number; json: unknown }

/** One request: the guard first, then the call. Throws ShippoError for the guard, the time, no answer; the status is the caller's to read (see `statusProblem`). */
async function send(call: Call, options: QuoteOptions): Promise<Answered> {
  const env = options.env ?? process.env
  const key = guardedKey(env)
  if (call.signal?.aborted) throw new ShippoError('aborted')
  const timeout = AbortSignal.timeout(call.timeoutMs)
  const both = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout
  let response: Response
  try {
    response = await (options.fetch ?? fetch)(`${baseOf(env, key)}${call.path}`, {
      method: call.method,
      headers: { Authorization: `ShippoToken ${key}`, Accept: 'application/json', ...(call.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
      signal: both,
      cache: 'no-store',
    })
  } catch {
    throw new ShippoError(call.signal?.aborted ? 'aborted' : timeout.aborted ? 'timeout' : 'network')
  }
  let json: unknown = null
  try {
    json = await response.json()
  } catch {
    // An answer that is not JSON: the caller decides what its status makes of it
    if (timeout.aborted) throw new ShippoError('timeout', response.status)
  }
  return { status: response.status, json }
}

/** The failure class of a status that no call here accepts: 401 and 403, 429, 5xx. Null for any other status. */
function statusProblem(status: number): ShippoError | null {
  if (status === 401 || status === 403) return new ShippoError('unauthorized', status)
  if (status === 429) return new ShippoError('rate_limited', status)
  if (status >= 500) return new ShippoError('server', status)
  return null
}

const record = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

/** A web address that is https, or null. Shippo's label and tracking addresses are used as links: nothing else is. */
export function httpsAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2_000) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/** Shippo's own words for a refusal, cleaned for a person to read: the messages of an answer, or its `detail`. Never logged. */
export function messagesOf(json: unknown): string[] {
  const found: string[] = []
  const answer = record(json)
  const list = Array.isArray(answer?.messages) ? answer.messages : []
  for (const item of list) {
    const message = record(item)
    const words = typeof message?.text === 'string' ? message.text : typeof item === 'string' ? item : ''
    if (words.trim() !== '') found.push(words.trim().slice(0, 300))
  }
  if (found.length === 0 && typeof answer?.detail === 'string' && answer.detail.trim() !== '') found.push(answer.detail.trim().slice(0, 300))
  return [...new Set(found)].slice(0, 3)
}

function labelBody(shipment: LabelShipment) {
  const { to, from } = shipment
  return {
    address_from: { name: from.name, street1: from.street1, ...(from.street2 ? { street2: from.street2 } : {}), city: from.city, state: from.state, zip: from.zip, country: 'US', ...(from.phone ? { phone: from.phone } : {}), ...(from.email ? { email: from.email } : {}) },
    address_to: { name: to.name, street1: to.street1, ...(to.street2 ? { street2: to.street2 } : {}), city: to.city, state: to.state, zip: to.zip, country: 'US', is_residential: true },
    parcels: shipment.parcels.map((box) => ({ length: String(box.lengthIn), width: String(box.widthIn), height: String(box.heightIn), distance_unit: 'in', weight: String(box.weightLb), mass_unit: 'lb' })),
    metadata: shipment.mark,
    async: false,
  }
}

/** One rate of an answer, with its id: null when it is not one that can be bought. */
function labelRateOf(raw: unknown): LabelRate | null {
  const rate = rateOf(raw)
  const id = text((raw as Record<string, unknown> | null)?.object_id, 100)
  const raw_ = raw as Record<string, unknown>
  const shipment = typeof raw_.shipment === 'string' ? raw_.shipment : text(record(raw_.shipment)?.object_id, 100)
  return rate === null || id === null ? null : { ...rate, rateId: id, shipmentId: shipment }
}

/**
 * Asks Shippo for the rates of a shipment to buy a label for (POST /shipments, `async: false`): the same call as a
 * checkout's quote, but with the recipient's name, because a label cannot be made without it. Nothing is bought.
 */
export async function quoteLabel(shipment: LabelShipment, signal?: AbortSignal, options: QuoteOptions = {}): Promise<LabelQuote> {
  const { status, json } = await send({ method: 'POST', path: '/shipments/', body: labelBody(shipment), timeoutMs: options.timeoutMs ?? LABEL_QUOTE_TIMEOUT_MS, signal }, options)
  const problem = statusProblem(status)
  if (problem) throw problem
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const rates = record(json)?.rates
  if (!Array.isArray(rates)) throw new ShippoError('malformed', status)
  return { rates: rates.map(labelRateOf).filter((rate): rate is LabelRate => rate !== null), messages: messagesOf(json) }
}

/** One rate by its id, as Shippo has it now (its price, and the service it is for). Throws ShippoError. */
export async function getRate(rateId: string, options: QuoteOptions = {}): Promise<LabelRate> {
  const { status, json } = await send({ method: 'GET', path: `/rates/${encodeURIComponent(rateId)}`, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
  const problem = statusProblem(status)
  if (problem) throw problem
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const rate = labelRateOf(json)
  if (rate === null) throw new ShippoError('malformed', status)
  return rate
}

/** What the transaction states mean here. `success`: the label exists; `failed`: Shippo made none; `waiting`: still being made; `refunded`: given back (or asked to be). */
export type TransactionState = 'success' | 'failed' | 'waiting' | 'refunded' | 'refund_rejected' | 'unknown'

/** A transaction (one label), as this app reads it. Every field a person could be shown is checked: addresses are https or null. */
export type Transaction = {
  id: string
  state: TransactionState
  trackingNumber: string | null
  trackingUrl: string | null
  labelUrl: string | null
  /** What the purchase was marked with (`metadata`), or '' */
  mark: string
  /** The rate's id, when the answer names it */
  rateId: string | null
  /** What Shippo charged, in cents, when the answer holds a rate with an amount; else null */
  amountCents: number | null
  carrier: string | null
  service: string | null
  /** The carrier's tracking status word (TRANSIT, DELIVERED, ...), upper case, or null */
  trackingStatus: string | null
  trackingDate: Date | null
  messages: string[]
  /** Shippo's own status word, upper case ('' when none): shown when the state is one this app does not know */
  word: string
}

const STATES: Record<string, TransactionState> = { SUCCESS: 'success', ERROR: 'failed', WAITING: 'waiting', QUEUED: 'waiting', REFUNDED: 'refunded', REFUNDPENDING: 'refunded', REFUNDREJECTED: 'refund_rejected' }

/** Whether the label is still good: made and not given back (a refund that was rejected leaves it standing, and is NEVER counted as a refund). */
export const labelStands = (one: Pick<Transaction, 'state'>): boolean => one.state === 'success' || one.state === 'refund_rejected'

/** A transaction of an answer, or null when it names no id. */
export function transactionOf(raw: unknown): Transaction | null {
  const one = record(raw)
  const id = text(one?.object_id, 100)
  if (one === null || id === null) return null
  const rate = record(one.rate)
  const tracking = record(one.tracking_status)
  const word = typeof one.tracking_status === 'string' ? one.tracking_status : typeof tracking?.status === 'string' ? tracking.status : null
  const date = typeof tracking?.status_date === 'string' ? new Date(tracking.status_date) : null
  const level = typeof rate?.servicelevel_name === 'string' ? rate.servicelevel_name : null
  return {
    id,
    state: STATES[typeof one.status === 'string' ? one.status.toUpperCase() : ''] ?? 'unknown',
    trackingNumber: text(one.tracking_number, 200),
    trackingUrl: httpsAddress(one.tracking_url_provider),
    labelUrl: httpsAddress(one.label_url),
    mark: typeof one.metadata === 'string' ? one.metadata : '',
    rateId: text(typeof one.rate === 'string' ? one.rate : rate?.object_id, 100),
    amountCents: parseCents(rate?.amount),
    carrier: text(rate?.provider),
    service: text(level),
    trackingStatus: word === null || word.trim() === '' ? null : word.trim().toUpperCase(),
    trackingDate: date !== null && !Number.isNaN(date.getTime()) ? date : null,
    messages: messagesOf(raw),
    word: typeof one.status === 'string' ? one.status.toUpperCase().slice(0, 30) : '',
  }
}

/** The transactions of an answer that is one, a list of them (`results`), or an object holding several. */
function transactionsOf(json: unknown): Transaction[] {
  const answer = record(json)
  const list = Array.isArray(answer?.results) ? answer.results : Array.isArray(json) ? json : [json]
  return list.map(transactionOf).filter((one): one is Transaction => one !== null)
}

/** The mark a purchase carries and is found by: the shipment's id. */
export const PURCHASE_MARK_PREFIX = 'squarage-shipment:'
export const purchaseMark = (shipmentId: string) => `${PURCHASE_MARK_PREFIX}${shipmentId}`

/** How a purchase ended, as far as Shippo said. */
export type Purchase =
  | { kind: 'bought'; transactions: Transaction[] }
  /** Shippo plainly made no label: its words are for the office to read. */
  | { kind: 'failed'; messages: string[] }
  /** Shippo has the purchase and has not finished it. */
  | { kind: 'pending'; transactionId: string | null }

/**
 * Buys the label for a rate (POST /transactions, `async: false`, `metadata` the mark, so the purchase can be found
 * if its answer is lost). Returns what Shippo said it did. THROWS ShippoError for every answer that does not say:
 * no answer, a time out, a 5xx, an answer that is not a transaction, a refused key. The caller must treat a throw
 * after a request was made as "the purchase may have happened" (src/shipping/buy.ts).
 * A multi-parcel rate gives one transaction per parcel; each one's label is kept (every sibling is read by the rate).
 */
export async function purchaseLabel(input: { rateId: string; shipmentId: string; parcelCount: number }, options: QuoteOptions = {}): Promise<Purchase> {
  const { status, json } = await send(
    { method: 'POST', path: '/transactions/', body: { rate: input.rateId, async: false, label_file_type: 'PDF', metadata: purchaseMark(input.shipmentId) }, timeoutMs: options.timeoutMs ?? PURCHASE_TIMEOUT_MS },
    options,
  )
  const problem = statusProblem(status)
  // A refused key or a throttle: nothing was bought, and Shippo said so
  if (status === 401 || status === 403 || status === 429) return { kind: 'failed', messages: messagesOf(json).length > 0 ? messagesOf(json) : [problem!.message] }
  if (problem) throw problem
  // 408 (time out) and 409 (a conflict) do not say that nothing was made: unclear, the row stays
  if (status === 408 || status === 409) throw new ShippoError('rejected', status)
  if (status >= 400) return { kind: 'failed', messages: messagesOf(json) }
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const all = transactionsOf(json)
  if (all.length === 0) throw new ShippoError('malformed', status)
  const failed = all.find((one) => one.state === 'failed')
  if (failed && !all.some((one) => one.state === 'success')) return { kind: 'failed', messages: failed.messages }
  const [first] = all
  if (first.state === 'waiting' || (first.state !== 'success' && first.state !== 'failed')) return { kind: 'pending', transactionId: first.id }
  let transactions = all.filter((one) => one.state === 'success')
  if (input.parcelCount > 1 && transactions.length < input.parcelCount && first.rateId !== null) {
    // The other parcels' labels are the other transactions of the rate. This one read may fail or come back short (a label not listed yet, or still being
    // made): the purchase is then saved with the labels in hand and the number of boxes, so the row itself says it is short. Nothing here reads the rest
    // later: every act on the shipment's labels (void, refresh tracking, the card's "Read labels again") reads the rate's list again first (listLabelsOf).
    transactions = await siblings(first.rateId, transactions, options).catch(() => transactions)
  }
  return { kind: 'bought', transactions }
}

/** Every standing transaction of a rate, the ones in hand first. THROWS when the rate's list cannot be read or cannot be trusted (listRateTransactions): its callers, for whom this read is best effort, keep what they have in hand. */
async function siblings(rateId: string, have: Transaction[], options: QuoteOptions): Promise<Transaction[]> {
  // A listed label that carries ANOTHER shipment's mark is that shipment's, whatever rate it names: never taken into this one. Shippo's own siblings
  // (the other parcels' labels) carry no mark, and are taken (re-review R3; the same rule as readLabels in shipActions.ts)
  const own = new Set(have.map((one) => one.mark).filter((mark) => mark.startsWith(PURCHASE_MARK_PREFIX)))
  const found = (await listRateTransactions(rateId, options)).filter(labelStands).filter((one) => !one.mark.startsWith(PURCHASE_MARK_PREFIX) || own.has(one.mark))
  const ids = new Set(have.map((one) => one.id))
  return [...have, ...found.filter((one) => !ids.has(one.id))]
}

/** One transaction by its id. Throws ShippoError. */
export async function getTransaction(id: string, options: QuoteOptions = {}): Promise<Transaction> {
  const { status, json } = await send({ method: 'GET', path: `/transactions/${encodeURIComponent(id)}`, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
  const problem = statusProblem(status)
  if (problem) throw problem
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const one = transactionOf(json)
  if (one === null) throw new ShippoError('malformed', status)
  return one
}

/** What a search for a purchase found. `absent` only when Shippo's whole list, read to its end, held none with the mark. */
export type Found = { kind: 'found'; transactions: Transaction[] } | { kind: 'absent' }

const MAX_PAGES = 20

/**
 * Looks for the purchase marked with this shipment's id among the account's transactions made since `since`: the
 * list, a page at a time, read to its end. A transaction with the mark and its siblings (the other parcels of its
 * rate) are returned. THROWS ShippoError when the list cannot be read to its end (a page that fails, a list too
 * long to read): never `absent` on a guess.
 */
export async function findPurchase(shipmentId: string, since: Date, options: QuoteOptions = {}): Promise<Found> {
  const mark = purchaseMark(shipmentId)
  const from = new Date(since.getTime() - 60 * 60 * 1000).toISOString()
  let path: string | null = `/transactions/?results=100&page=1&object_created_gte=${encodeURIComponent(from)}`
  const mine: Transaction[] = []
  for (let page = 1; path !== null; page += 1) {
    if (page > MAX_PAGES) throw new ShippoError('malformed')
    const { status, json } = await send({ method: 'GET', path, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
    const problem = statusProblem(status)
    if (problem) throw problem
    if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
    const answer = record(json)
    if (!Array.isArray(answer?.results)) throw new ShippoError('malformed', status)
    mine.push(...transactionsOf(json).filter((one) => one.mark === mark))
    const next = typeof answer.next === 'string' && answer.next !== '' ? answer.next : null
    path = next === null ? null : `/transactions/?results=100&page=${page + 1}&object_created_gte=${encodeURIComponent(from)}`
  }
  if (mine.length === 0) return { kind: 'absent' }
  const [first] = mine
  const all = first.rateId === null || !labelStands(first) ? mine : await siblings(first.rateId, mine.filter(labelStands), options).catch(() => mine)
  return { kind: 'found', transactions: all.length === 0 ? mine : all }
}

/** Shippo's answer to a refund request: `accepted` (queued, pending or done) or `refused` (the label was used). Throws ShippoError when it did not say. */
export type RefundAnswer = { kind: 'accepted' } | { kind: 'refused'; messages: string[] }

export async function refundLabel(transactionId: string, options: QuoteOptions = {}): Promise<RefundAnswer> {
  const { status, json } = await send({ method: 'POST', path: '/refunds/', body: { transaction: transactionId, async: false }, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
  const problem = statusProblem(status)
  if (problem) throw problem
  if (status >= 400) return { kind: 'refused', messages: messagesOf(json) }
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const word = typeof record(json)?.status === 'string' ? String(record(json)!.status).toUpperCase() : ''
  if (word === 'QUEUED' || word === 'PENDING' || word === 'SUCCESS') return { kind: 'accepted' }
  if (word === 'ERROR') return { kind: 'refused', messages: messagesOf(json) }
  // A word we do not know (REFUNDREJECTED among them) is never taken for success: it throws, carrying the word for the office to read
  throw new ShippoError('malformed', status, /^[A-Z_]{1,30}$/.test(word) ? word : undefined)
}


/** What a purchase of a rate must match: the shipment Shippo holds for the rate. */
export type ShippoShipment = {
  mark: string
  to: { name: string; street1: string; street2: string; city: string; state: string; zip: string }
  parcels: { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }[]
}

/** A shipment by its id, as Shippo holds it: the mark it was quoted with, the address it goes to and its parcels. Throws ShippoError. */
export async function getShipment(id: string, options: QuoteOptions = {}): Promise<ShippoShipment> {
  const { status, json } = await send({ method: 'GET', path: `/shipments/${encodeURIComponent(id)}`, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
  const problem = statusProblem(status)
  if (problem) throw problem
  if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
  const shipment = record(json)
  const to = record(shipment?.address_to)
  const parcels = Array.isArray(shipment?.parcels) ? shipment.parcels : null
  if (shipment === null || to === null || parcels === null) throw new ShippoError('malformed', status)
  const word = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  const measure = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN)
  return {
    mark: typeof shipment.metadata === 'string' ? shipment.metadata : '',
    to: { name: word(to.name), street1: word(to.street1), street2: word(to.street2), city: word(to.city), state: word(to.state), zip: word(to.zip) },
    parcels: parcels.map((one) => {
      const parcel = record(one) ?? {}
      return { lengthIn: measure(parcel.length), widthIn: measure(parcel.width), heightIn: measure(parcel.height), weightLb: measure(parcel.weight) }
    }),
  }
}

/** The page asked of a rate's list: more than any shipment has labels (20 boxes), and what Shippo's documentation gives as the most a page holds. Its default is 5. */
const RATE_LIST_PAGE = 100
/**
 * How many pages of a rate's list are read before it is refused. One is expected (the page asked holds 100). If Shippo pages at its default of 5
 * whatever is asked, the 20 labels a shipment can have are 4 pages; one more is room, and past it the list is not a shipment's.
 */
const RATE_LIST_MAX_PAGES = 5

/**
 * Every transaction of a rate, in any state: a rate that has one has been bought (or tried). Throws ShippoError.
 *
 * THE LIST IS NOT TAKEN ON TRUST. A void gives back the labels this returns and then calls the shipment voided, and the check before a buy reads "no
 * transaction" as "not bought": an answer that is short and looks whole would lose a paid label or buy one twice. So the answer must be the whole list
 * of this rate and nothing else, or it is `malformed`: a row of another rate or one that names no rate (the `rate` filter was not applied), a row with
 * no id. Every caller refuses on a failed read.
 *
 * A LIST IN PAGES IS FOLLOWED, A FEW PAGES AT MOST (re-review 2, S1). When an answer names a `next` page (the page size asked was not honoured), the
 * next page is asked for by its number, in a request built here: the address Shippo hands back is NEVER fetched (the key must go to Shippo's own host
 * and nowhere else). Every page is held to the same rule, a failed page fails the whole read, and a row seen twice REFUSES THE READ as `malformed`
 * (re-review 3, T3): a repeat means the list moved between two asks, so a row may have slipped between the pages unseen, and the press is simply tried
 * again. (It also ends a Shippo that ignores `page` at the second ask.) A list still not whole after RATE_LIST_MAX_PAGES pages is `malformed`, as loudly as before: without the following, a Shippo that pages
 * at 5 would leave a shipment of 6 boxes or more that nothing here could ever void.
 */
export async function listRateTransactions(rateId: string, options: QuoteOptions = {}): Promise<Transaction[]> {
  const all: Transaction[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= RATE_LIST_MAX_PAGES; page += 1) {
    const path = `/transactions/?rate=${encodeURIComponent(rateId)}&results=${RATE_LIST_PAGE}${page === 1 ? '' : `&page=${page}`}`
    const { status, json } = await send({ method: 'GET', path, timeoutMs: options.timeoutMs ?? SHIPPO_READ_TIMEOUT_MS }, options)
    const problem = statusProblem(status)
    if (problem) throw problem
    if (status < 200 || status >= 300) throw new ShippoError('rejected', status)
    const answer = record(json)
    if (!Array.isArray(answer?.results)) throw new ShippoError('malformed', status)
    const rows = transactionsOf(json)
    if (rows.length !== answer.results.length || rows.some((one) => one.rateId !== rateId)) throw new ShippoError('malformed', status)
    for (const one of rows) {
      // A row seen before: the list moved between two asks (or `page` was not honoured), and a row may have slipped between the pages unseen
      if (seen.has(one.id)) throw new ShippoError('malformed', status)
      seen.add(one.id)
      all.push(one)
    }
    if (typeof answer.next !== 'string' || answer.next === '') return all
  }
  throw new ShippoError('malformed')
}

/**
 * THE LABELS OF A SHIPMENT, AS SHIPPO HOLDS THEM NOW: the transaction asked for first, then every other transaction of its rate, in any state (a label
 * still being made is in the list as `waiting`). One rate is one shipment, so this is every label the purchase made. THROWS ShippoError when the
 * transaction cannot be read, when it does not name its rate, or when the rate's list cannot be read: never a shorter list on a guess. A void works from
 * this list, not from what one read at purchase time happened to return.
 */
export async function listLabelsOf(transactionId: string, options: QuoteOptions = {}): Promise<Transaction[]> {
  const held = await getTransaction(transactionId, options)
  if (held.rateId === null) throw new ShippoError('malformed')
  const others = (await listRateTransactions(held.rateId, options)).filter((one) => one.id !== held.id)
  return [held, ...others]
}

/** One transaction by its id, and with it every other made label of its rate (a shipment of several boxes). Throws ShippoError. */
export async function getTransactionWithSiblings(id: string, options: QuoteOptions = {}): Promise<Transaction[]> {
  const held = await getTransaction(id, options)
  if (!labelStands(held) || held.rateId === null) return [held]
  const all = await siblings(held.rateId, [held], options).catch(() => [held])
  return all
}
