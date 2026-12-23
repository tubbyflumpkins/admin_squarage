import { createRateLimit } from '@/lib/rateLimit'
import { elementsFingerprinted } from '@/payments/fingerprint'
import { elementsSessionRequest, type ElementsSessionRequest, type TaxSettings } from '@/payments/elementsSession'
import type { Refusal } from '@/payments/limits'
import { typeAndCodeOf } from '@/payments/refusal'
import type { CheckoutPayments, UpdatedSession } from '@/payments/stripe'
import { RATE_BUDGET_MS, RatesUnknown, orderOffers, validDraft, type OfferDraft, type RateLine, type RateSource } from '@/shipping/rates'
import { customerAddress } from './clientAddress'
import { CHECKOUT_SECONDS, type Delivery, type ShipAddress, type StoredOffers } from './checkout'
import type { OpenCheckout } from './checkoutRowParse'
import type { CheckoutChange, CheckoutRow, CheckoutRows } from './checkoutRows'
import type { CartRows, FrozenLine, PhotoSettings } from './freeze'
import type { LinkOffer, LinkStore } from './link'
import type { PayOrderStore } from './payOrder'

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
  /** Labs' links (`shared_designs`, read only), the order that holds a link, and a variant's product. */
  links: LinkStore
  /** An office order paid on the website's page: its Stripe, the order by its pay token, its statements (payOrder.ts). */
  orders: PayOrderStore
  rates: RateSource
  /** How long a rate source may take before it is given up on, its rates not known (RATE_BUDGET_MS when left out). */
  rateBudgetMs?: number
  /** A new checkout's ids and its status token, minted now: no order or project row is made. */
  mint: () => { checkoutId: string; orderId: string; projectId: string; statusToken: string }
  now: () => Date
  log: (line: string) => void
  /** Raises a task for the office (once while open); the live one writes `tasks`. Absent in a test that does not look. Never a customer field in the title. */
  office?: (title: string) => Promise<void>
}

export const UNAUTHORIZED: Answer = { status: 401, body: { problem: 'unauthorized' } }
export const TOO_MANY: Answer = { status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } }
export const RETRY: Answer = { status: 503, body: { problem: 'retry' } }
/** A link that is unknown, revoked, not payable, or has no such option: one body for all, so a guesser learns nothing. */
export const NOT_FOUND: Answer = { status: 404, body: { problem: 'not_found' } }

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
const HOUR = 60 * MINUTE

/**
 * The two calls' limits, per running server instance (in memory: enough on one Mac; a database counter is a
 * go-live item). A wrong secret: 30 a minute per calling address, so guessing is slowed (the check itself never
 * depends on the count). The start call: 30 a minute per customer address, and 20 a minute per link for a custom link's. The shipping call: 12 a minute per
 * checkout and 30 per customer address, since each will cost a carrier call. An office order paid on the website's
 * page (payOrder.ts) counts as a link does, by its pay token, and has one limit of its own: 20 new sessions an hour
 * per token, the pay page's own number (payLimits().newSession); handing its open session back again costs nothing.
 */
export function storeLimits() {
  const wrong = createRateLimit({ windowMs: MINUTE, max: 30 })
  const starts = createRateLimit({ windowMs: MINUTE, max: 30 })
  const shippingByCheckout = createRateLimit({ windowMs: MINUTE, max: 12 })
  const shippingByAddress = createRateLimit({ windowMs: MINUTE, max: 30 })
  // A link's page must not be a way to make this server call Stripe without bound, whoever opens it: 20 starts a minute per link token
  const startsByLink = createRateLimit({ windowMs: MINUTE, max: 20 })
  const orderSessions = createRateLimit({ windowMs: HOUR, max: 20 })
  return {
    /** True while this caller's wrong tries are within the limit; counts one. */
    wrongSecret: (caller: string, nowMs: number) => wrong.allow(caller, nowMs),
    start: (address: string, nowMs: number) => starts.allow(address, nowMs),
    /** A custom link's start calls, counted per link token (the token is a key in memory only: never logged). */
    link: (token: string, nowMs: number) => startsByLink.allow(token, nowMs),
    shipping: (checkoutId: string, address: string, nowMs: number) => shippingByAddress.allow(address, nowMs) && shippingByCheckout.allow(checkoutId, nowMs),
    /** Null if a new session may be made for the office order with this pay token (it is counted), or the hour's refusal with the seconds left. The token is a key in memory only: never logged. */
    orderSession(token: string, nowMs: number): Refusal | null {
      if (orderSessions.allow(token, nowMs)) return null
      return { words: '', retryAfterSeconds: Math.max(1, Math.ceil((orderSessions.msLeft(token, nowMs) ?? HOUR) / 1000)) }
    },
  }
}

// Whose limit a request counts against (the address the website's server sent, once the secret matched): clientAddress.ts
export { customerAddress }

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
  checkout: { kind: 'cart' | 'link'; id: string; orderId: string; statusToken: string; delivery: Delivery; lines: readonly FrozenLine[]; expiresAt: Date },
  settings: TaxSettings,
  deps: Pick<CheckoutDeps, 'siteUrl' | 'apiVersion'>,
): ElementsSessionRequest {
  if (deps.siteUrl === null) throw new Error('No site address.')
  const request = elementsSessionRequest(
    { kind: checkout.kind, checkoutId: checkout.id, orderId: checkout.orderId, statusToken: checkout.statusToken, delivery: checkout.delivery, lines: checkout.lines, expiresAt: checkout.expiresAt },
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
 *
 * `unknown` when the source could not find out: it says so itself (RatesUnknown: its carrier was busy, slow or not
 * reached) or the call's time is spent. Nothing is known of the address, so it is never `no_rates`: the shipping
 * call answers "try again" and ends no session (the page asks again by itself, with a pause).
 */
export type Quoted = OfferDraft[] | 'no_rates' | 'unknown'

export async function quoteOffers(source: RateSource, lines: readonly RateLine[], address: ShipAddress, failed: (error: unknown) => void, budgetMs: number = RATE_BUDGET_MS): Promise<Quoted> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // A source that is too slow is given up on (and told to stop): not known, never the customer's address at fault
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new RateSourceTimeout())
      }, budgetMs)
    })
    // The source is told how much of the budget is left, so it can tell whether asking its carrier a second time fits
    const ends = performance.now() + budgetMs
    const asked = source.quote(lines.map(({ variantId, productId, quantity, unitCents }) => ({ variantId, productId, quantity, unitCents })), address, controller.signal, { leftMs: () => ends - performance.now() })
    asked.catch(() => {}) // a late failure of an answer no one waits for
    const quote = await Promise.race([asked, late])
    if (quote === 'no_rates' || quote.length === 0) return 'no_rates'
    if (!quote.every(validDraft)) throw new Error('The rate source answered an offer Stripe could not take.')
    return orderOffers(quote)
  } catch (error) {
    failed(error)
    return error instanceof RatesUnknown || error instanceof RateSourceTimeout ? 'unknown' : 'no_rates'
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
    totals: { subtotalCents: updated.subtotalCents, discountCents: updated.discountCents, shippingCents: updated.shippingCents, taxCents: updated.taxCents, totalCents: updated.totalCents },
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
 * 1. The row is CLAIMED, compare-and-set, and nothing more: its marker moves and it gets a new 4 hours (the renewal
 *    is what tells the expiry event of step 2 from Stripe's own clock: checkoutExpiredBatch). Its lines, delivery,
 *    address and offers stay what the old session was made for. Lost: `retry`, and nothing was asked of Stripe (so a
 *    row never gets two sessions).
 * 2. The old session is expired. Paid meanwhile: the answer is `closed`, and the payment's order is made from the
 *    row as it is, which is what was paid for (a payment can land while Stripe is being asked; were the new lines on
 *    the row already, its order would list a cart nobody paid for). The row is put back as the caller read it
 *    (its 4 hours; and its lines, where the caller had written the new ones before coming here). Stripe not
 *    answering: the same put back, `retry`.
 * 3. The new session is made, and stored on the row in ONE write (compare-and-set again) with everything that goes
 *    with it: the new lines and delivery, the contact, the address and offers cleared. Not made: the row is marked
 *    expired as it is, so the next start call begins a new checkout. Not stored: the new session is expired.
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
    request = requestFor({ kind: row.kind, id: row.id, orderId: row.orderId, statusToken: row.statusToken, delivery: next.delivery, lines: next.lines, expiresAt }, settings, deps)
  } catch (error) {
    log(`Store checkout ${named(row.id)}: no session request could be built: ${why(error)}`)
    return { ok: false, answer: RETRY }
  }

  // Step 1 writes only what claims the row. What the NEW session is for is written with its id, in step 3
  const claimed = await tryChange(rows, row.id, row.marker, { expiresAt }, log, 'the checkout could not be saved')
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
  const kept = await tryChange(rows, row.id, claimed, { lines: next.lines, subtotalCents: next.subtotalCents, delivery: next.delivery, contact: next.contact, shipTo: null, offers: null, sessionId: made.id }, log, 'the session could not be kept')
  if (kept === null) {
    await letGo(stripe, made.id, row.id, log)
    return { ok: false, answer: RETRY }
  }
  return { ok: true, clientSecret: made.clientSecret, expiresAt }
}

// A custom link's checkout (task A5): how it is shipped, and the one-open-checkout-per-link rule

/**
 * How a link's shipping is priced: `calculated` (the "Ships like" variant stands in for the line, so its boxes go
 * through the same rate source a cart's line does), or the link's own `fixed` or `free` (one offer, no carrier).
 * A cart has none: its lines are priced as they are.
 */
export type ShipRule = { mode: 'calculated'; lines: RateLine[] } | { mode: 'fixed'; amountCents: number } | { mode: 'free' }

/**
 * The rule a link's offers are priced by. A fixed or a free link is its own one offer. A calculated one is priced as
 * a line of the "Ships like" variant would be (quantity 1; `shipping_weight_lb` is not used): a variant that is gone,
 * or none picked, stands in as a line with no set-up, which the composed rate source answers `no_rates` for (and the
 * dev-only flat test rate where its rule allows). Null for a pickup: nothing is priced. Throws when the catalog cannot be read.
 */
export async function shipRuleOf(offer: Pick<LinkOffer, 'shipping' | 'subtotalCents'>, links: Pick<LinkStore, 'productOf'>): Promise<ShipRule | null> {
  const { shipping, subtotalCents } = offer
  if (shipping.mode === 'fixed') return { mode: 'fixed', amountCents: shipping.amountCents }
  if (shipping.mode === 'free') return { mode: 'free' }
  if (shipping.mode === 'pickup') return null
  const productId = shipping.shipsLikeVariantId === null ? null : await links.productOf(shipping.shipsLikeVariantId)
  return { mode: 'calculated', lines: [{ variantId: productId === null ? null : shipping.shipsLikeVariantId, productId, quantity: 1, unitCents: subtotalCents }] }
}

/** The offer of a fixed or a free link: exactly one, a plain label, no carrier call and no set-up. */
export const FIXED_LABEL = 'Shipping'
export const FREE_LABEL = 'Free shipping'

/** The offers for `lines` to an address under `rule` (a cart: null). Same answer shape as quoteOffers. */
export async function quoteFor(
  source: RateSource, rule: ShipRule | null, lines: readonly RateLine[], address: ShipAddress, failed: (error: unknown) => void, budgetMs: number = RATE_BUDGET_MS,
): Promise<Quoted> {
  if (rule?.mode === 'fixed') return [{ kind: 'fixed', label: FIXED_LABEL, amountCents: rule.amountCents }]
  if (rule?.mode === 'free') return [{ kind: 'free', label: FREE_LABEL, amountCents: 0 }]
  return quoteOffers(source, rule?.lines ?? lines, address, failed, budgetMs)
}

/** How many times ending one checkout follows its session when another writer keeps replacing it. */
export const END_ATTEMPTS = 3

/**
 * Ends every open checkout of a link (`only`: just those of that option), so a link has one open checkout at a time.
 * Ending is NOT changing: a change is the row, then Stripe; an end is Stripe first, then the row, so a row is never
 * left ended with a payable session. For each: the session is expired (one Stripe says is paid is left to the webhook
 * and the answer is `closed`, with the status token only for the checkout `asked` for by the caller), then the row.
 * A row that was written under the end (a shipping call or a start's replace storing a NEW session) is read again, and
 * the session it names now is expired before the row is ended, up to END_ATTEMPTS times; a row that cannot be settled
 * stays open and the answer is `retry`. Nothing here needs a row's lines: a row that cannot be parsed is ended too.
 * Null when every one is ended (or there was none).
 */
export async function endOpenOfLink(token: string, asked: string | null, deps: CheckoutDeps & { payments: CheckoutPayments }, only?: number): Promise<Answer | null> {
  const read = async (): Promise<OpenCheckout[] | null> => {
    try {
      return await deps.rows.openOfLink(token)
    } catch (error) {
      deps.log(`Store checkout: a link's open checkouts could not be read: ${why(error)}`)
      return null
    }
  }
  const open = await read()
  if (open === null) return RETRY
  for (const first of open) {
    if (only !== undefined && first.shareOption !== only) continue
    let row = first
    const expired = new Set<string>()
    let settled = false
    for (let attempt = 0; attempt < END_ATTEMPTS && !settled; attempt++) {
      if (row.sessionId !== null && !expired.has(row.sessionId)) {
        let closed: 'expired' | 'complete' | 'gone'
        try {
          closed = await deps.payments.expireSession(row.sessionId)
        } catch (error) {
          deps.log(`Store checkout ${named(row.id)}: Stripe did not close session ${named(row.sessionId)}: ${why(error)}`)
          return RETRY
        }
        if (closed === 'complete') return closedAnswer(row.id === asked ? row.statusToken : null)
        expired.add(row.sessionId)
      }
      if ((await tryChange(deps.rows, row.id, row.marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')) !== null) {
        settled = true
        break
      }
      // Another writer moved the row: look at it as it is now (its session may be a new one) and go round again
      const again = await read()
      if (again === null) return RETRY
      const now = again.find((one) => one.id === row.id)
      if (now === undefined) settled = true // ended or completed by someone else
      else row = now
    }
    if (!settled) return RETRY
  }
  return null
}

/**
 * A checkout whose call is answering `expired` or `closed` for a link that is no longer payable: its session is
 * expired when it is still open and its row ended, best effort (the start call finishes it if this does not).
 * A session Stripe says is paid is left alone, and so is its row.
 */
export async function endCheckout(row: Pick<CheckoutRow, 'id' | 'sessionId' | 'marker'>, deps: CheckoutDeps & { payments: CheckoutPayments }): Promise<void> {
  try {
    if (row.sessionId !== null && (await deps.payments.expireSession(row.sessionId)) === 'complete') return
  } catch (error) {
    deps.log(`Store checkout ${named(row.id)}: Stripe did not close session ${named(row.sessionId ?? '')}: ${why(error)}`)
    return
  }
  await tryChange(deps.rows, row.id, row.marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')
}

// What `next dev` keeps across a hot reload: the limits' counters and the turns, held on globalThis (checkoutLive.ts)

/** Bump when the held object's shape changes (a limit added): a process that predates it rebuilds what it holds instead of calling what it lacks. */
export const HELD_VERSION = 3
/** The names of the limits the code calls, read once (a held object is checked against these on every request, without building a new set of limits each time). */
const LIMIT_NAMES = Object.keys(storeLimits())
export type HeldState = { version: number; limits: ReturnType<typeof storeLimits>; turns: Turns }

/**
 * The state to use, given what the process holds (anything: nothing, an object an older code made). A held object of
 * this code's version whose limits have every function the code calls, and whose turns are a function, is kept (its
 * counters and the turns in flight with it); anything else is replaced by a new one, so a limit added later never
 * meets a held object that lacks it.
 */
export function currentHeld(held: unknown): HeldState {
  const wanted = LIMIT_NAMES
  const state = held as Partial<HeldState> | null | undefined
  const limits = state?.limits as Record<string, unknown> | undefined
  const sound = state?.version === HELD_VERSION && typeof state.turns === 'function' && limits !== undefined && limits !== null && wanted.every((name) => typeof limits[name] === 'function')
  return sound ? (state as HeldState) : { version: HELD_VERSION, limits: storeLimits(), turns: createTurns() }
}
