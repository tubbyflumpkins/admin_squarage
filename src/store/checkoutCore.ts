import { createRateLimit } from '@/lib/rateLimit'
import { elementsFingerprinted } from '@/payments/fingerprint'
import { elementsSessionRequest, type ElementsSessionRequest, type TaxSettings } from '@/payments/elementsSession'
import { typeAndCodeOf } from '@/payments/refusal'
import type { CheckoutPayments, UpdatedSession } from '@/payments/stripe'
import { RATE_BUDGET_MS, orderOffers, validDraft, type OfferDraft, type RateSource } from '@/shipping/rates'
import { CHECKOUT_SECONDS, type Delivery, type ShipAddress, type StoredOffers } from './checkout'
import type { CheckoutChange, CheckoutRow, CheckoutRows } from './checkoutRows'
import type { CartRows, FrozenLine, PhotoSettings } from './freeze'

// What the website checkout's two calls share (start.ts, shipping.ts): their dependencies, their answers, the
// rate limits, the per-checkout turn, and replacing a checkout's session. No database and no Stripe of its own:
// both are handed in, so every test stands them in.
//
// Never logged, by any line here or in the two calls: a key, a client secret, a status token, a session's
// address, or a customer's name, email, phone or address. A checkout is named by its id, a session by the last 6
// characters of its id, a failure by its kind (the error's class, Stripe's type and code), never its message.

export type Answer = { status: number; body: unknown; headers?: Record<string, string> }

export type CheckoutDeps = {
  /** STORE_API_SECRET: unset or empty refuses everyone (bearerMatches). */
  secret: string | undefined
  /** The site's origin (storeOrigin of STORE_SITE_URL), for the session's return address; null when unset or not an address. */
  siteUrl: string | null
  /** The website checkout's Stripe, or null while payments are off. */
  payments: CheckoutPayments | null
  /** Admin's own publishable key (the one /pay uses), or null while it is missing or of the other mode. */
  publishableKey: string | null
  /** The API version requests are made at (STRIPE_API_VERSION): part of a session's fingerprint. */
  apiVersion: string
  /** The tax switch, and the studio's tax location for a pickup. */
  settings: () => Promise<TaxSettings>
  /** The catalog rows for these variants: only products On the website (readCartRows). */
  catalog: (variantIds: readonly string[]) => Promise<CartRows>
  photos: PhotoSettings
  rows: CheckoutRows
  rates: RateSource
  /** How long a rate source may take before it counts as `no_rates` (RATE_BUDGET_MS when left out). */
  rateBudgetMs?: number
  /** A new checkout's ids and its status token, minted now: no order or project row is made. */
  mint: () => { checkoutId: string; orderId: string; projectId: string; statusToken: string }
  now: () => Date
  log: (line: string) => void
}

export const UNAUTHORIZED: Answer = { status: 401, body: { problem: 'unauthorized' } }
export const TOO_MANY: Answer = { status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } }
export const RETRY: Answer = { status: 503, body: { problem: 'retry' } }

/**
 * Already paid: show the order. The status token is sent only to a caller that named that very checkout (and
 * only when the row holds one): `null` for anyone else, as a caller holding only a link's token (task A5).
 */
export function closedAnswer(statusToken: string | null): Answer {
  return { status: 409, body: statusToken === null ? { problem: 'closed' } : { problem: 'closed', statusToken } }
}

export const named = (sessionId: string) => `…${sessionId.slice(-6)}`
/** A failure's kind for a log line: the error's class, and Stripe's type and code when it is Stripe's. Never its message. */
export const why = (error: unknown) => typeAndCodeOf(error)

const MINUTE = 60_000

/**
 * The two calls' limits, per running server instance (in memory: enough on one Mac; a database counter is a
 * go-live item). A wrong secret: 30 a minute per calling address, so guessing is slowed (the check itself never
 * depends on the count). The start call: 30 a minute per customer address. The shipping call: 12 a minute per
 * checkout and 30 per customer address, since each will cost a carrier call.
 */
export function storeLimits() {
  const wrong = createRateLimit({ windowMs: MINUTE, max: 30 })
  const starts = createRateLimit({ windowMs: MINUTE, max: 30 })
  const shippingByCheckout = createRateLimit({ windowMs: MINUTE, max: 12 })
  const shippingByAddress = createRateLimit({ windowMs: MINUTE, max: 30 })
  return {
    /** True while this caller's wrong tries are within the limit; counts one. */
    wrongSecret: (caller: string, nowMs: number) => wrong.allow(caller, nowMs),
    start: (address: string, nowMs: number) => starts.allow(address, nowMs),
    shipping: (checkoutId: string, address: string, nowMs: number) => shippingByAddress.allow(address, nowMs) && shippingByCheckout.allow(checkoutId, nowMs),
  }
}

/** An IP as a header carries one: digits, hex, dots and colons, at most 45 characters. */
const IP = /^[0-9A-Fa-f:.]{2,45}$/

/**
 * Whose limit a request counts against: the customer's address the website's server sent (`X-Store-Client-IP`,
 * read only after the secret matched: anyone can send a header), else the caller's own.
 */
export function customerAddress(header: string | null, caller: string): string {
  const sent = header?.trim() ?? ''
  return IP.test(sent) ? sent : caller
}

/**
 * One call at a time per checkout, in this server instance: a second call for the same checkout waits for the
 * first, then reads the row as the first left it (so two page loads at once get one answer each, not one a
 * refusal). Across instances the row's marker is the guard: the loser answers `retry`.
 */
export function createTurns() {
  const tails = new Map<string, Promise<unknown>>()
  return async function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
    const mine = (tails.get(key) ?? Promise.resolve()).then(run)
    const tail = mine.catch(() => {})
    tails.set(key, tail)
    try {
      return await mine
    } finally {
      if (tails.get(key) === tail) tails.delete(key)
    }
  }
}
export type Turns = ReturnType<typeof createTurns>

/** The session request a checkout makes now, with its fingerprint. Throws when it cannot be built (nothing is sent). */
export function requestFor(
  checkout: { id: string; orderId: string; statusToken: string; delivery: Delivery; lines: readonly FrozenLine[]; expiresAt: Date },
  settings: TaxSettings,
  deps: Pick<CheckoutDeps, 'siteUrl' | 'apiVersion'>,
): ElementsSessionRequest {
  if (deps.siteUrl === null) throw new Error('No site address.')
  const request = elementsSessionRequest(
    { checkoutId: checkout.id, orderId: checkout.orderId, statusToken: checkout.statusToken, delivery: checkout.delivery, lines: checkout.lines, expiresAt: checkout.expiresAt },
    settings,
    { siteUrl: deps.siteUrl },
  )
  return elementsFingerprinted(request, deps.apiVersion)
}

/** When a checkout made or renewed at `now` ends. */
export const expiryFrom = (now: Date) => new Date(now.getTime() + CHECKOUT_SECONDS * 1000)

/**
 * The offers for a checkout's lines to an address: what the source answers, ordered (local delivery first, then
 * by price) and at most five. `no_rates` when the source has none, fails (a carrier's failure is never the
 * customer's address at fault), or answers something Stripe could not take.
 */
export async function quoteOffers(source: RateSource, lines: readonly FrozenLine[], address: ShipAddress, failed: (error: unknown) => void, budgetMs: number = RATE_BUDGET_MS): Promise<OfferDraft[] | 'no_rates'> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // A source that is too slow is given up on (and told to stop): `no_rates`, never the customer's address at fault
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new RateSourceTimeout())
      }, budgetMs)
    })
    const asked = source.quote(lines.map(({ variantId, productId, quantity, unitCents }) => ({ variantId, productId, quantity, unitCents })), address, controller.signal)
    asked.catch(() => {}) // a late failure of an answer no one waits for
    const quote = await Promise.race([asked, late])
    if (quote === 'no_rates' || quote.length === 0) return 'no_rates'
    if (!quote.every(validDraft)) throw new Error('The rate source answered an offer Stripe could not take.')
    return orderOffers(quote)
  } catch (error) {
    failed(error)
    return 'no_rates'
  } finally {
    clearTimeout(timer)
  }
}

/** The rate source did not answer within its budget. */
export class RateSourceTimeout extends Error {
  constructor() {
    super('The rate source took too long.')
    this.name = 'RateSourceTimeout'
  }
}

/**
 * The offers as stored and answered: each draft with the rate id Stripe gave it in that update, in the same
 * order, the one Stripe selected, and Stripe's own totals. Null when Stripe's answer does not match what was
 * sent (another count, another amount): nothing to trust.
 */
export function storedOffersOf(drafts: readonly OfferDraft[], updated: UpdatedSession): StoredOffers | null {
  if (updated.rates.length !== drafts.length || drafts.some((draft, at) => updated.rates[at].amountCents !== draft.amountCents)) return null
  return {
    options: drafts.map((draft, at) => ({ id: updated.rates[at].id, ...draft })),
    // The one Stripe says it selected, whichever it is (not assumed to be the first); none when it named none
    selectedId: updated.rates.some((rate) => rate.id === updated.selectedRateId) ? updated.selectedRateId : null,
    totals: { subtotalCents: updated.subtotalCents, shippingCents: updated.shippingCents, taxCents: updated.taxCents, totalCents: updated.totalCents },
  }
}

/**
 * Expires a session a call made and will not keep. Best effort, tried twice: a failure the second time is logged
 * once, with the short forms of the checkout and the session ids, never thrown. (The session's client secret never
 * left this server, so nobody can pay on it; the next task makes a payment through an old session of a row still
 * produce its order, with a task for the owner.)
 */
export async function letGo(stripe: CheckoutPayments, sessionId: string, checkoutId: string, log: (line: string) => void): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await stripe.expireSession(sessionId)
      return
    } catch (error) {
      if (attempt === 2) log(`Store checkout ${named(checkoutId)}: session ${named(sessionId)} was not kept and could not be expired: ${why(error)}`)
    }
  }
}

/** One write that may be lost: the new marker, or null when it lost or the database failed (logged once). */
export async function tryChange(rows: CheckoutRows, id: string, marker: string, change: CheckoutChange, log: (line: string) => void, what: string): Promise<string | null> {
  try {
    return await rows.change(id, marker, change)
  } catch (error) {
    log(`Store checkout ${named(id)}: ${what}: ${why(error)}`)
    return null
  }
}

export type Replaced = { ok: true; clientSecret: string; expiresAt: Date } | { ok: false; answer: Answer }

/**
 * A new session on the same row, in place of the one it holds: for a changed delivery (a pickup-shaped session
 * cannot become a delivery, nor the other way), a session no longer built as one is built now (its fingerprint),
 * or an address that can no longer be priced. The order is the row, then Stripe, then Stripe's answer stored:
 *
 * 1. The row, compare-and-set: the new lines and delivery, the stored address and offers cleared, a new 4 hours.
 *    Lost: `retry`, and nothing was asked of Stripe (so a row never gets two sessions).
 * 2. The old session is expired. Paid meanwhile: the row is put back as it was (the payment was for those lines)
 *    and the answer is `closed`. Stripe not answering: the row is put back, `retry`.
 * 3. The new session is made, and its id stored on the row (compare-and-set again). Not made: the row is marked
 *    expired, so the next start call begins a new checkout. Not stored: the new session is expired.
 */
export async function replaceSession(
  row: CheckoutRow & { sessionId: string; orderId: string; statusToken: string },
  next: { lines: FrozenLine[]; subtotalCents: number; delivery: Delivery; contact?: CheckoutChange['contact'] },
  settings: TaxSettings,
  deps: CheckoutDeps & { payments: CheckoutPayments },
  now: Date,
): Promise<Replaced> {
  const { rows, payments: stripe, log } = deps
  const expiresAt = expiryFrom(now)
  let request: ElementsSessionRequest
  try {
    request = requestFor({ id: row.id, orderId: row.orderId, statusToken: row.statusToken, delivery: next.delivery, lines: next.lines, expiresAt }, settings, deps)
  } catch (error) {
    log(`Store checkout ${named(row.id)}: no session request could be built: ${why(error)}`)
    return { ok: false, answer: RETRY }
  }

  const claimed = await tryChange(rows, row.id, row.marker, { lines: next.lines, subtotalCents: next.subtotalCents, delivery: next.delivery, contact: next.contact, shipTo: null, offers: null, expiresAt }, log, 'the checkout could not be saved')
  if (claimed === null) return { ok: false, answer: RETRY }
  const putBack = () => tryChange(rows, row.id, claimed, { lines: row.lines, subtotalCents: row.subtotalCents, delivery: row.delivery, shipTo: row.shipTo, offers: row.offers, expiresAt: row.expiresAt }, log, 'the checkout could not be put back')

  let closed: 'expired' | 'complete' | 'gone'
  try {
    closed = await stripe.expireSession(row.sessionId)
  } catch (error) {
    log(`Store checkout ${named(row.id)}: Stripe did not close session ${named(row.sessionId)}: ${why(error)}`)
    await putBack()
    return { ok: false, answer: RETRY }
  }
  if (closed === 'complete') {
    if ((await putBack()) === null) log(`Store checkout ${named(row.id)}: paid while its session was being replaced, and its lines could not be put back`)
    return { ok: false, answer: closedAnswer(row.statusToken) }
  }

  let made: { id: string; clientSecret: string }
  try {
    made = await stripe.createSession(request)
  } catch (error) {
    log(`Store checkout ${named(row.id)}: no Stripe session was made: ${why(error)}`)
    // The row names a session that is closed: ended here, so the next start call begins a new checkout
    await tryChange(rows, row.id, claimed, { status: 'expired' }, log, 'the checkout could not be ended')
    return { ok: false, answer: RETRY }
  }
  const kept = await tryChange(rows, row.id, claimed, { sessionId: made.id }, log, 'the session could not be kept')
  if (kept === null) {
    await letGo(stripe, made.id, row.id, log)
    return { ok: false, answer: RETRY }
  }
  return { ok: true, clientSecret: made.clientSecret, expiresAt }
}
