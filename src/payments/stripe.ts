import 'server-only'
import { isProduction } from '@/lib/production'
import Stripe from 'stripe'
import type { ElementsSessionRequest, ElementsUpdate, ShippingPart } from './elementsSession'
import { FINGERPRINT_KEY } from './fingerprint'
import { refundRefusalOf, type RefundRefusal } from './refund'
import { refusalOf } from './refusal'
import { linesHashOf } from '@/store/linesHash'
import type { OrderSessionRequest } from './orderSession'
import type { SessionRequest } from './session'

// The one file that talks to Stripe, and the only importer of the `stripe` package (scripts/stripeImports.ts
// holds that). Everything else takes the Payments interface, so every test stands it in. Never log a key, a
// signing secret or a session's address from here.

/** The API version every request is made at (the version stripe@23.3.0 was built for). */
export const STRIPE_API_VERSION = '2026-11-18.endive' satisfies Stripe.LatestApiVersion

/**
 * How long one request to Stripe may take, and how many times a failed one is tried again (the SDK's own
 * defaults are 80 seconds and 2). The pay page's checkout or an admin's save waits at most about 20 seconds for a Stripe that
 * does not answer; then the request throws (StripeConnectionError, as for a dropped connection), which the
 * callers already take as "unreachable" (closeOpenSession) or "try again" (the checkout).
 */
export const STRIPE_TIMEOUT_MS = 10_000
export const STRIPE_RETRIES = 1

/** A webhook body whose signature does not verify (wrong secret, changed body, too old, missing), or that is not an event. */
export class BadSignature extends Error {
  constructor() {
    super('The Stripe signature did not verify.')
    this.name = 'BadSignature'
  }
}

/**
 * An event, as the event reader hands it on: the handler checks `data.object` itself (with zod) before reading a
 * field. `livemode`: Stripe's own word on whether it is a live event (Event.livemode). `apiVersion`: the API version
 * its `data.object` was rendered at (Event.api_version: the endpoint's own, chosen when the endpoint was made), or
 * null when the event names none; the webhook says so when it is not STRIPE_API_VERSION (webhook.ts).
 */
export type StripeEvent = { id: string; type: string; created: number; livemode: boolean; apiVersion?: string | null; data: { object: unknown } }

/** Reads a webhook body. Needs only the signing secret, never the API key. */
export interface EventReader {
  /** The event in a webhook body, after verifying its signature. Throws BadSignature. */
  read(rawBody: string, signature: string): StripeEvent
}

/**
 * A stored session as Stripe has it now (readSession): its status (`gone`: Stripe has no such session), its client
 * secret (an embedded session's, while Stripe gives one; null otherwise, as for an old hosted session), the address
 * it returns the customer to, whether Stripe works out its tax, and when it expires (seconds since 1970).
 */
export type StoredSession = {
  status: 'open' | 'complete' | 'expired' | 'gone'
  clientSecret: string | null
  returnUrl: string | null
  automaticTax: boolean
  expiresAt: number | null
  /** The request fingerprint in its metadata (fingerprint.ts), or null (none: made before fingerprints, or not by this app). */
  fingerprint: string | null
}

export interface Payments {
  /** Makes an embedded Checkout Session; its id and the client secret the customer's page mounts it with. */
  createSession(request: SessionRequest): Promise<{ id: string; clientSecret: string }>
  /** Reads a session (GET /v1/checkout/sessions/:id), to reuse it while it is open. Throws when Stripe cannot be asked. */
  readSession(id: string): Promise<StoredSession>
  /**
   * Closes a session so it can no longer be paid. `expired`: closed now, or already; `complete`: it has been paid
   * (or a bank payment is on its way); `gone`: Stripe has no such session. Throws when Stripe cannot be asked.
   */
  expireSession(id: string): Promise<'expired' | 'complete' | 'gone'>
}

/**
 * A website checkout's session as Stripe has it now (CheckoutPayments.readSession): its status (`gone`: Stripe has
 * no such session), its client secret (an own-page session's, while Stripe gives one; null otherwise), the request
 * fingerprint in its metadata, and the shipping rate chosen on it now (the first of the last update, or the
 * customer's own pick since; null with none). And what a checkout's row is checked against (the row is the
 * truth, a session that disagrees is repaired): the lines' subtotal (`amount_subtotal`, null when Stripe gave
 * none), the hash of the lines it was last written with (`metadata.lines_hash`, src/store/linesHash.ts; null on a
 * session made before the hash was written), whether an address is on it, and the ids of its shipping options, in order.
 */
export type ElementsSession = {
  status: 'open' | 'complete' | 'expired' | 'gone'
  clientSecret: string | null
  fingerprint: string | null
  linesHash: string | null
  selectedRateId: string | null
  subtotalCents: number | null
  hasShipTo: boolean
  rateIds: string[]
}

/**
 * What Stripe answered an update: its own numbers (never our sums: tax is Stripe's alone; `subtotalCents` is before a
 * discount, `totalCents` after it), the ids it gave the shipping options, in the order they were sent, and the one it
 * selected (the first).
 */
export type UpdatedSession = {
  subtotalCents: number
  /** What a discount code the customer applied on the page takes off (`total_details.amount_discount`; 0 with none). Stripe's figure: kept with the totals, never compared here. */
  discountCents: number
  shippingCents: number
  taxCents: number
  totalCents: number
  rates: { id: string; amountCents: number }[]
  selectedRateId: string | null
}

/** An update refused because the session is no longer open: paid (`complete`), `expired`, or `gone` from Stripe. */
export class SessionNotOpen extends Error {
  constructor(readonly status: 'complete' | 'expired' | 'gone') {
    super('The Checkout Session is not open.')
    this.name = 'SessionNotOpen'
  }
}

/**
 * An update that carried the lines' hash (`metadata.lines_hash`) and whose answer does not carry that hash: Stripe
 * took the call, so the session may hold the new lines under the old hash, or none. Such a session is never kept:
 * the start call replaces it with a new one, whose hash is written when it is made.
 */
export class LinesHashNotKept extends Error {
  constructor() {
    super('Stripe answered an update without the hash of the lines it was sent.')
    this.name = 'LinesHashNotKept'
  }
}

/** The website checkout's Stripe (own-page sessions, `ui_mode: 'elements'`): the four calls it makes. */
export interface CheckoutPayments {
  /** Makes an own-page Checkout Session; its id and the client secret the site's page mounts the payment fields with. */
  createSession(request: ElementsSessionRequest): Promise<{ id: string; clientSecret: string }>
  /** Reads a session, to reuse it while it is open. Throws when Stripe cannot be asked. */
  readSession(id: string): Promise<ElementsSession>
  /**
   * Updates an open session: its lines, its address and offers, or all at once (one call). Throws SessionNotOpen
   * when the session is paid, expired or gone; anything else Stripe refuses, or Stripe not answering, throws as it is.
   * An address with no offer is refused here, before any call: such a session could be paid with no shipping charged.
   */
  updateSession(id: string, update: ElementsUpdate): Promise<UpdatedSession>
  /** As Payments.expireSession. */
  expireSession(id: string): Promise<'expired' | 'complete' | 'gone'>
}

/** The environment read here: STRIPE_SECRET_KEY, STRIPE_API_BASE, and what isProduction reads (payments); STRIPE_WEBHOOK_SECRET (eventReader). */
type Env = { [name: string]: string | undefined }

const TEST_KEY = /^(?:sk|rk)_test_/
const LIVE_KEY = /^(?:sk|rk)_live_/
/** The browser tests' fake Stripe: plain http on this machine, a port, nothing else. */
const LOCAL_BASE = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/

/** A Checkout Session's id as Stripe writes them (cs_test_…, cs_live_…). */
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,250}$/

const keyOf = (env: Env) => env.STRIPE_SECRET_KEY?.trim() ?? ''

export type PaymentsMode = 'off' | 'test' | 'live' | 'invalid'

/**
 * off with no key; test for a test key (sk_test_, rk_test_); live for a live one (sk_live_, rk_live_); invalid
 * for anything else that is set (a publishable key, a webhook secret, a typo), which is off everywhere but the
 * Settings card, which says so.
 */
export function paymentsMode(env: Env = process.env): PaymentsMode {
  const key = keyOf(env)
  if (key === '') return 'off'
  if (TEST_KEY.test(key)) return 'test'
  return LIVE_KEY.test(key) ? 'live' : 'invalid'
}

/**
 * The key and the SDK's options. Outside production only a test key is taken, and in production only a live one
 * (sk_live_, rk_live_; the final review's M6: a test key there would send real customers' details to the sandbox
 * and take no money): anything else throws, before any call, in words that never hold the key. Production is isProduction (VERCEL_ENV and NODE_ENV both): a laptop holding Production's settings file is
 * outside it, so its live key throws here. STRIPE_API_BASE (an http://127.0.0.1:<port> address) points the SDK at
 * the browser tests' fake, but only with a test key and never in production; otherwise it is ignored.
 */
export function clientOptions(env: Env = process.env): { key: string; options: Stripe.StripeConfig } {
  const key = keyOf(env)
  const production = isProduction(env)
  const test = TEST_KEY.test(key)
  if (!test && !production) throw new Error('Only a Stripe test key is used outside production.')
  if (production && !LIVE_KEY.test(key)) throw new Error('Only a live Stripe key is used in production.')
  const options: Stripe.StripeConfig = { apiVersion: STRIPE_API_VERSION, timeout: STRIPE_TIMEOUT_MS, maxNetworkRetries: STRIPE_RETRIES }
  const local = test && !production ? LOCAL_BASE.exec(env.STRIPE_API_BASE?.trim() ?? '') : null
  const port = local ? Number(local[1]) : 0
  if (port >= 1 && port <= 65_535) Object.assign(options, { host: '127.0.0.1', port, protocol: 'http' })
  return { key, options }
}

// The client, made once for a key and its options (tests change them; a server never does)
let made: { signature: string; stripe: Stripe } | null = null
function client(env: Env): Stripe {
  const { key, options } = clientOptions(env)
  const signature = JSON.stringify([key, options])
  if (made?.signature !== signature) made = { signature, stripe: new Stripe(key, options) }
  return made.stripe
}

function isStripeError(error: unknown): error is { type: string; statusCode?: number; code?: string; param?: string; headers?: { [name: string]: string } } {
  return error instanceof Stripe.errors.StripeError
}

/** Stripe's answer for a session it does not have. */
function isMissing(error: unknown): boolean {
  return isStripeError(error) && error.type === 'StripeInvalidRequestError' && (error.code === 'resource_missing' || error.statusCode === 404)
}

/**
 * Payments through Stripe, or null when STRIPE_SECRET_KEY is unset or does not look like a secret key
 * (paymentsMode off or invalid). The key is checked at each call, before it is made: outside production a live
 * one throws there.
 */
export function payments(env: Env = process.env): Payments | null {
  const mode = paymentsMode(env)
  if (mode === 'off' || mode === 'invalid') return null
  return {
    createSession: (request) => createOrderSession(env, request),
    readSession: (id) => readOrderSession(env, id, 'embedded_page'),

    async expireSession(id) {
      if (!SESSION_ID.test(id)) throw new Error('Not a Checkout Session id.')
      const stripe = client(env)
      try {
        await stripe.checkout.sessions.expire(id)
        return 'expired'
      } catch (error) {
        if (isMissing(error)) return 'gone'
        // Only an open session can be expired (docs.stripe.com/api/checkout/sessions/expire): ask what it is now
        if (!isStripeError(error) || error.type !== 'StripeInvalidRequestError') throw error
      }
      let status: Stripe.Checkout.Session.Status | null
      try {
        status = (await stripe.checkout.sessions.retrieve(id)).status
      } catch (error) {
        if (isMissing(error)) return 'gone'
        throw error
      }
      if (status === 'complete') return 'complete'
      if (status === 'expired') return 'expired'
      throw new Error('Stripe would not expire an open session.')
    },
  }
}

/** Makes a session for an order, on either page: Stripe's answer, which holds a client secret (one without is let go and thrown). */
async function makeOrderSession(env: Env, params: Stripe.Checkout.SessionCreateParams): Promise<Stripe.Checkout.Session & { client_secret: string }> {
  const stripe = client(env)
  const session = await stripe.checkout.sessions.create(params)
  if (!session.client_secret) {
    // No form could mount it: let it go (best effort) rather than leave an open session no one holds
    await stripe.checkout.sessions.expire(session.id).catch(() => {})
    throw new Error('Stripe made a session with no client secret.')
  }
  return session as Stripe.Checkout.Session & { client_secret: string }
}

/** Makes a session for an order, on either page: its id and the client secret the page mounts it with. */
async function createOrderSession(env: Env, params: Stripe.Checkout.SessionCreateParams): Promise<{ id: string; clientSecret: string }> {
  const session = await makeOrderSession(env, params)
  return { id: session.id, clientSecret: session.client_secret }
}

/**
 * An order's stored session as Stripe has it now. Its client secret is given only when the session is of the kind
 * the asking page mounts (`mounts`): the pay page's embedded form, or the website's own page. A session of the
 * other kind reads as one with no client secret, so it is never handed back and is replaced.
 */
async function readOrderSession(env: Env, id: string, mounts: 'embedded_page' | 'elements'): Promise<StoredSession> {
  if (!SESSION_ID.test(id)) throw new Error('Not a Checkout Session id.')
  let session: Stripe.Checkout.Session
  try {
    session = await client(env).checkout.sessions.retrieve(id)
  } catch (error) {
    if (isMissing(error)) return { status: 'gone', clientSecret: null, returnUrl: null, automaticTax: false, expiresAt: null, fingerprint: null }
    throw error
  }
  // A status this API version does not name counts as expired: never handed back, never taken as paid
  const status: StoredSession['status'] = session.status === 'open' ? 'open' : session.status === 'complete' ? 'complete' : 'expired'
  return {
    status,
    clientSecret: session.ui_mode === mounts ? session.client_secret : null,
    returnUrl: session.return_url ?? null,
    automaticTax: session.automatic_tax?.enabled === true,
    expiresAt: typeof session.expires_at === 'number' ? session.expires_at : null,
    fingerprint: session.metadata?.[FINGERPRINT_KEY] ?? null,
  }
}

const rateIdOf = (rate: string | { id: string } | null | undefined): string | null => (typeof rate === 'string' ? rate : (rate?.id ?? null))

/** What an update's answer says (UpdatedSession). Throws when it carries no totals or an option with no id: nothing to trust. */
function updatedOf(session: Stripe.Checkout.Session): UpdatedSession {
  if (typeof session.amount_subtotal !== 'number' || typeof session.amount_total !== 'number') throw new Error('Stripe answered an update with no totals.')
  const rates = (session.shipping_options ?? []).map((option) => ({ id: rateIdOf(option.shipping_rate), amountCents: option.shipping_amount }))
  if (!rates.every((rate): rate is { id: string; amountCents: number } => rate.id !== null)) throw new Error('Stripe answered a shipping option with no id.')
  const discount = session.total_details?.amount_discount
  return {
    subtotalCents: session.amount_subtotal,
    discountCents: typeof discount === 'number' && Number.isInteger(discount) && discount > 0 ? discount : 0,
    shippingCents: session.total_details?.amount_shipping ?? 0,
    taxCents: session.total_details?.amount_tax ?? 0,
    totalCents: session.amount_total,
    rates,
    selectedRateId: rateIdOf(session.shipping_cost?.shipping_rate),
  }
}

/**
 * The website checkout's Stripe, or null when STRIPE_SECRET_KEY is unset or does not look like a secret key
 * (as payments()). The key is checked at each call, before it is made: outside production a live one throws there.
 */
export function checkoutPayments(env: Env = process.env): CheckoutPayments | null {
  const base = payments(env)
  if (!base) return null
  return {
    async createSession(request) {
      const params: Stripe.Checkout.SessionCreateParams = request
      const stripe = client(env)
      const session = await stripe.checkout.sessions.create(params)
      if (!session.client_secret) {
        // No page could mount it: let it go (best effort) rather than leave an open session no one holds
        await stripe.checkout.sessions.expire(session.id).catch(() => {})
        throw new Error('Stripe made a session with no client secret.')
      }
      return { id: session.id, clientSecret: session.client_secret }
    },

    async readSession(id) {
      if (!SESSION_ID.test(id)) throw new Error('Not a Checkout Session id.')
      let session: Stripe.Checkout.Session
      try {
        session = await client(env).checkout.sessions.retrieve(id)
      } catch (error) {
        if (isMissing(error)) return { status: 'gone', clientSecret: null, fingerprint: null, linesHash: null, selectedRateId: null, subtotalCents: null, hasShipTo: false, rateIds: [] }
        throw error
      }
      // A status this API version does not name counts as expired: never handed back, never taken as paid
      const status: ElementsSession['status'] = session.status === 'open' ? 'open' : session.status === 'complete' ? 'complete' : 'expired'
      return {
        status,
        clientSecret: session.ui_mode === 'elements' ? session.client_secret : null,
        fingerprint: session.metadata?.[FINGERPRINT_KEY] ?? null,
        linesHash: linesHashOf(session.metadata),
        selectedRateId: rateIdOf(session.shipping_cost?.shipping_rate),
        subtotalCents: typeof session.amount_subtotal === 'number' ? session.amount_subtotal : null,
        hasShipTo: session.collected_information?.shipping_details != null,
        rateIds: (session.shipping_options ?? []).flatMap((option) => rateIdOf(option.shipping_rate) ?? []),
      }
    },

    async updateSession(id, update) {
      if (!SESSION_ID.test(id)) throw new Error('Not a Checkout Session id.')
      // The last line before Stripe: an address goes only with at least one offer, in the same call
      if ('collected_information' in update && !(Array.isArray(update.shipping_options) && update.shipping_options.length >= 1)) {
        throw new Error('An address is never sent without an offer.')
      }
      const params: Stripe.Checkout.SessionUpdateParams = update
      const stripe = client(env)
      let session: Stripe.Checkout.Session
      try {
        session = await stripe.checkout.sessions.update(id, params)
      } catch (error) {
        if (isMissing(error)) throw new SessionNotOpen('gone')
        if (!isStripeError(error) || error.type !== 'StripeInvalidRequestError') throw error
        // Only an open session can be updated: ask what it is now, by its status and never by Stripe's words.
        // Still open: the refusal was about the request itself.
        let status: Stripe.Checkout.Session.Status | null
        try {
          status = (await stripe.checkout.sessions.retrieve(id)).status
        } catch (inner) {
          if (isMissing(inner)) throw new SessionNotOpen('gone')
          throw error
        }
        if (status === 'open') throw error
        throw new SessionNotOpen(status === 'complete' ? 'complete' : 'expired')
      }
      // The lines and their hash go in one call: an answer without the hash sent means the session cannot be trusted to say which lines it holds
      if ('metadata' in update && linesHashOf(session.metadata) !== update.metadata.lines_hash) throw new LinesHashNotKept()
      return updatedOf(session)
    },

    expireSession: (id) => base.expireSession(id),
  }
}

/**
 * An office order's Stripe on the website's page (the site's /pay/<token>, src/store/payOrder.ts): the order's one
 * session in the own-page shape (orderSession.ts), kept on the order as the pay page keeps its own. Read as the
 * pay page reads its session (StoredSession), with the client secret only of an own-page session; the address and
 * the order's one option are written by updateSession, both in one call.
 */
export interface OrderPayments {
  /**
   * `amounts`: what Stripe says the session it just made charges (as an update's answer is read), or null when its
   * answer holds no totals to trust. A pickup's one option goes in with the session, so this is the only place its
   * charge can be proved before a customer holds the session (payOrder.ts).
   */
  createSession(request: OrderSessionRequest): Promise<MadeSession>
  readSession(id: string): Promise<StoredSession>
  /** As CheckoutPayments.updateSession: throws SessionNotOpen when the session is paid, expired or gone. */
  updateSession(id: string, update: ShippingPart): Promise<UpdatedSession>
  expireSession(id: string): Promise<'expired' | 'complete' | 'gone'>
}

/** A session just made, with what Stripe says it charges (null: nothing in its answer to trust). */
export type MadeSession = { id: string; clientSecret: string; amounts: UpdatedSession | null }

/** What a create's answer says the session charges, or null: an answer with no totals, or an option with no id, is never guessed at. */
function madeAmounts(session: Stripe.Checkout.Session): UpdatedSession | null {
  try {
    return updatedOf(session)
  } catch {
    return null
  }
}

/** An office order's Stripe for the website's page, or null while payments are off (as payments()). */
export function orderPayments(env: Env = process.env): OrderPayments | null {
  const site = checkoutPayments(env)
  if (!site) return null
  return {
    createSession: async (request) => {
      const session = await makeOrderSession(env, request)
      return { id: session.id, clientSecret: session.client_secret, amounts: madeAmounts(session) }
    },
    readSession: (id) => readOrderSession(env, id, 'elements'),
    updateSession: (id, update) => site.updateSession(id, update),
    expireSession: (id) => site.expireSession(id),
  }
}

// Promotion codes: the welcome discount (src/email-capture/discount.ts) and the one-time import of the codes already
// mailed (scripts/import-welcome-codes.ts). A customer types a code on the website's own checkout page and Stripe.js
// applies it to the session (made with `allow_promotion_codes`, elementsSession.ts): this server makes codes, and
// switches its own code off once an order paid with it is recorded (src/store/paidFulfil.ts). A code carries no
// `max_redemptions`: Stripe counts a use when Pay is pressed, paid or not, so a declined card would use the code up
// (seen on the sandbox, 2026-12-20).

/** A PaymentIntent's id as Stripe writes them (pi_…). */
const PAYMENT_ID = /^pi_[A-Za-z0-9_]{1,250}$/

/** One refund to ask for: of this payment, this many cents, for this order (the refund's metadata), under this idempotency key (refundKey, refund.ts). */
export type RefundRequest = { paymentIntentId: string; amountCents: number; orderId: string; idempotencyKey: string }

/**
 * What Stripe answered a refund. `sent`: the refund exists (`succeeded`, or `pending`: on its way, as a bank
 * payment's is). `not_through`: Stripe made it with any other status (failed, cancelled, waiting on the customer).
 * `refused`: a 4xx, so no refund was made, with which refusal it was (refundRefusalOf) and its kind for a log line
 * (refusalOf: never Stripe's message). `held`: Stripe took the ask and keeps it for a reviewer (an approval rule on
 * "Refund is created", its default for an agent-tagged key): no refund exists, and one is made by Stripe itself
 * if the request is approved, so it is never a refusal to get past. `unknown`: no answer, a 5xx or too many requests, so nobody knows whether
 * it was made. `replayed`: Stripe did not act on this call, it repeated the answer it first gave this
 * idempotency key (the `Idempotent-Replayed` header, docs.stripe.com/error-low-level; it keeps one for a day).
 */
export type RefundAnswer =
  | { kind: 'sent'; status: 'succeeded' | 'pending'; replayed: boolean }
  | { kind: 'not_through'; replayed: boolean }
  | { kind: 'refused'; refusal: RefundRefusal; why: string; replayed: boolean }
  | { kind: 'held'; replayed: boolean }
  | { kind: 'unknown'; why: string; replayed: boolean }

export interface Refunds {
  /**
   * Asks Stripe to refund part or all of a payment (POST /v1/refunds, by the PaymentIntent). Nothing here writes
   * to the database: the webhook's `charge.refunded` records it. A failure of Stripe's is answered, never thrown;
   * it throws only for a request that is not one (before any call), a key not allowed here, or an error not Stripe's.
   */
  refund(request: RefundRequest): Promise<RefundAnswer>
}

const replayedOf = (headers: { [name: string]: string } | undefined): boolean => headers?.['idempotent-replayed'] === 'true'

/**
 * Refunds through Stripe, or null when STRIPE_SECRET_KEY is unset or does not look like a secret key (as
 * payments()). The key is checked at each call, before it is made: outside production a live one throws there.
 * A restricted key needs Refunds: Write.
 */
export function refunds(env: Env = process.env): Refunds | null {
  const mode = paymentsMode(env)
  if (mode === 'off' || mode === 'invalid') return null
  return {
    async refund(request) {
      const shaped = PAYMENT_ID.test(request.paymentIntentId) && Number.isInteger(request.amountCents) && request.amountCents > 0 && request.amountCents <= 99_999_999
        && request.orderId !== '' && request.orderId.length <= 255 && request.idempotencyKey !== '' && request.idempotencyKey.length <= 255
      if (!shaped) throw new Error('Not a refund request.')
      const stripe = client(env)
      const params: Stripe.RefundCreateParams = { payment_intent: request.paymentIntentId, amount: request.amountCents, metadata: { order_id: request.orderId } }
      let made: Stripe.Response<Stripe.Refund>
      try {
        // The SDK's own second try (STRIPE_RETRIES) carries the same key, so it is the same refund
        made = await stripe.refunds.create(params, { idempotencyKey: request.idempotencyKey })
      } catch (error) {
        if (!isStripeError(error)) throw error
        const replayed = replayedOf(error.headers)
        const refusal = refundRefusalOf(error)
        if (refusal === 'approval') return { kind: 'held', replayed }
        return refusal ? { kind: 'refused', refusal, why: refusalOf(error), replayed } : { kind: 'unknown', why: refusalOf(error), replayed }
      }
      const replayed = replayedOf(made.lastResponse?.headers)
      return made.status === 'succeeded' || made.status === 'pending' ? { kind: 'sent', status: made.status, replayed } : { kind: 'not_through', replayed }
    },
  }
}

/** A coupon's id: Stripe's own (letters and digits) or one the owner chose (`squarage-welcome-10`). */
const COUPON_ID = /^[A-Za-z0-9_-]{1,200}$/
/** A promotion code's id as Stripe writes them. */
const PROMOTION_ID = /^promo_[A-Za-z0-9_]{1,250}$/
/** A code a customer types: letters, digits, `-` and `_` (Stripe matches it without regard to case). */
const PROMOTION_TEXT = /^[A-Za-z0-9_-]{1,200}$/

/**
 * The coupon every welcome code is made under (STRIPE_WELCOME_COUPON, server only): 10% off, once, made by hand in
 * each Stripe environment, so its id is configuration, never a constant (the sandbox's and live's may differ).
 * Trimmed; null when unset or when it does not look like a coupon's id (it then counts as not set: no code is made).
 * Not a secret.
 */
export function welcomeCoupon(env: Env = process.env): string | null {
  const value = env.STRIPE_WELCOME_COUPON?.trim() ?? ''
  return COUPON_ID.test(value) ? value : null
}

/**
 * How long one call for a promotion code may take, and how many times it is tried again: 5 seconds and none (the
 * SDK's RequestOptions), so the three tries of a welcome code fit the subscribe call's 15 seconds.
 */
export const PROMOTION_TIMEOUT_MS = 5_000
export const PROMOTION_RETRIES = 0

/** One promotion code to make: its text, the coupon it is made under, when it stops working, and the subscriber's row it is for. */
export type PromotionCodeRequest = { code: string; coupon: string; expiresAt: Date; subscriberId: string }

/**
 * What Stripe answered. `made`: the code exists and is active, with its id and its text as Stripe keeps it.
 * `taken`: Stripe answered a 400 with no code and no param, the shape it gives when an active code of that text
 * exists already (seen on the sandbox, 2026-12-20). Only that shape is this answer: the words are never read (try
 * another text, a few times at most). `refused`: Stripe would not make it and another text would not help (no such
 * coupon, a 400 that names a code or a param, an answer that is not the code asked for). `why` is for a log line
 * and holds the kind of the refusal (type, code, param, status), never Stripe's message, the code or anything of a
 * customer's.
 */
export type PromotionCodeAnswer = { kind: 'made'; id: string; code: string } | { kind: 'taken'; why: string } | { kind: 'refused'; why: string }

/** A promotion code Stripe holds, as the import reads one: its id, whether it is active, and the subscriber row its metadata names (null with none). */
export type FoundPromotionCode = { id: string; active: boolean; subscriberId: string | null }

/** The most codes of one text that are read: Stripe's page limit. More than that is not decided on (the read throws). */
const PROMOTION_PAGE = 100

export interface PromotionCodes {
  /**
   * Makes one promotion code. Its metadata is the subscriber row's id and nothing else: never an email. Throws
   * when Stripe cannot be asked (no answer, Stripe failing, a key without the permission) or the request is not one.
   */
  createPromotionCode(request: PromotionCodeRequest): Promise<PromotionCodeAnswer>
  /**
   * The promotion codes of a text (Stripe matches it without regard to case), active or not: one read. For the
   * one-time import only, after a 400 at creation: to tell a code an earlier run made for the same row from a
   * code of another's. Throws when Stripe cannot be asked, when there are more than one page of them, or when the
   * text is not a code's.
   */
  findPromotionCodes(code: string): Promise<FoundPromotionCode[]>
  /**
   * Switches one promotion code off (`active: false`), by its id. `off`: Stripe answered the code, no longer active.
   * `refused`: Stripe would not (no such code), with the kind of refusal for a log line, never its message. Throws
   * when Stripe cannot be asked, or the id is not a promotion code's. A code switched off cannot be switched on again.
   */
  deactivatePromotionCode(id: string): Promise<{ kind: 'off' } | { kind: 'refused'; why: string }>
}

/**
 * Promotion codes through Stripe, or null when STRIPE_SECRET_KEY is unset or does not look like a secret key (as
 * payments()). The key is checked at each call, before it is made: outside production a live one throws there.
 * A restricted key needs Promotion codes: Write (making one and switching one off; Write includes the import's read) and Coupons: Read.
 */
export function promotionCodes(env: Env = process.env): PromotionCodes | null {
  const mode = paymentsMode(env)
  if (mode === 'off' || mode === 'invalid') return null
  return {
    async createPromotionCode(request) {
      const expiresAt = Math.floor(request.expiresAt.getTime() / 1000)
      const shaped = PROMOTION_TEXT.test(request.code) && COUPON_ID.test(request.coupon) && Number.isInteger(expiresAt) && expiresAt > 0
        && request.subscriberId !== '' && request.subscriberId.length <= 255
      if (!shaped) throw new Error('Not a promotion code request.')
      const stripe = client(env)
      const quick: Stripe.RequestOptions = { timeout: PROMOTION_TIMEOUT_MS, maxNetworkRetries: PROMOTION_RETRIES }
      const params: Stripe.PromotionCodeCreateParams = {
        promotion: { type: 'coupon', coupon: request.coupon },
        code: request.code,
        expires_at: expiresAt,
        // The subscriber's row, by its id alone: never the email, never a name
        metadata: { subscriber_id: request.subscriberId },
      }
      let made: Stripe.PromotionCode
      try {
        made = await stripe.promotionCodes.create(params, quick)
      } catch (error) {
        if (!isStripeError(error) || error.type !== 'StripeInvalidRequestError') throw error
        const why = refusalOf(error)
        // A 400 with no code and no param: the shape Stripe answers a text that is already an active code (seen on
        // the sandbox). Its message is never read: the caller tries another text, a few times at most. Any other
        // refusal names what is wrong (a missing coupon, a parameter), and another text would not help
        const bare = error.statusCode === 400 && (error.code ?? null) === null && (error.param ?? null) === null
        return bare ? { kind: 'taken', why } : { kind: 'refused', why }
      }
      // Only the code asked for, active, is one to mail (Stripe matches a code's text without regard to case)
      const same = typeof made.code === 'string' && made.code.toLowerCase() === request.code.toLowerCase()
      if (typeof made.id !== 'string' || !PROMOTION_ID.test(made.id) || !same || made.active !== true) return { kind: 'refused', why: 'the answer is not the code asked for' }
      return { kind: 'made', id: made.id, code: made.code }
    },
    async findPromotionCodes(code) {
      if (!PROMOTION_TEXT.test(code)) throw new Error('Not a promotion code text.')
      const found = await client(env).promotionCodes.list({ code, limit: PROMOTION_PAGE }, { timeout: PROMOTION_TIMEOUT_MS, maxNetworkRetries: PROMOTION_RETRIES })
      if (found.has_more) throw new Error('More promotion codes than one page.')
      return found.data.flatMap((one) => {
        if (typeof one.id !== 'string' || !PROMOTION_ID.test(one.id) || typeof one.code !== 'string' || one.code.toLowerCase() !== code.toLowerCase()) return []
        const subscriberId = one.metadata?.subscriber_id
        return [{ id: one.id, active: one.active === true, subscriberId: typeof subscriberId === 'string' && subscriberId !== '' ? subscriberId : null }]
      })
    },
    async deactivatePromotionCode(id) {
      if (!PROMOTION_ID.test(id)) throw new Error('Not a promotion code id.')
      const stripe = client(env)
      let answered: Stripe.PromotionCode
      try {
        answered = await stripe.promotionCodes.update(id, { active: false }, { timeout: PROMOTION_TIMEOUT_MS, maxNetworkRetries: PROMOTION_RETRIES })
      } catch (error) {
        if (!isStripeError(error) || error.type !== 'StripeInvalidRequestError') throw error
        return { kind: 'refused', why: refusalOf(error) }
      }
      return answered.active === false ? { kind: 'off' } : { kind: 'refused', why: 'the answer is a code still active' }
    },
  }
}

/** A publishable key (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY): public by design, it only lets a page mount Stripe's form. */
const PUBLISHABLE_KEY = /^pk_(test|live)_[A-Za-z0-9]{1,250}$/

/** What is wrong with the publishable key beside the secret key: `missing` (unset or blank), `mismatch` (another mode, or not a publishable key). */
export type PublishableKeyProblem = 'missing' | 'mismatch'

/**
 * The publishable key's problem, or null when it is right: set, shaped as one, and of the secret key's own mode
 * (pk_test_ beside a test key, pk_live_ beside a live one). Null too with payments off or invalid (no key to match:
 * the card says that first). While it has a problem the customer's page shows its calm closed state and the checkout makes
 * no session. Read from `env` at run time, never inlined into a bundle.
 */
export function publishableKeyProblem(env: Env = process.env): PublishableKeyProblem | null {
  const mode = paymentsMode(env)
  if (mode !== 'test' && mode !== 'live') return null
  const key = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() ?? ''
  if (key === '') return 'missing'
  const shaped = PUBLISHABLE_KEY.exec(key)
  return shaped && shaped[1] === mode ? null : 'mismatch'
}

/** The publishable key the customer's page mounts Stripe's form with, or null while publishableKeyProblem has one (or payments are off). */
export function publishableKey(env: Env = process.env): string | null {
  const mode = paymentsMode(env)
  if ((mode !== 'test' && mode !== 'live') || publishableKeyProblem(env) !== null) return null
  return env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!.trim()
}

/**
 * The browser tests' one seam: true only when STRIPE_API_BASE is honoured (clientOptions: a test key, outside
 * production, an http://127.0.0.1:<port> address), so the customer's page mounts a plain stand-in in place of
 * Stripe's form and never loads Stripe.js. A live key, or production (isProduction), can never switch it on.
 */
export function embeddedStandIn(env: Env = process.env): boolean {
  if (paymentsMode(env) !== 'test' || isProduction(env)) return false
  const local = LOCAL_BASE.exec(env.STRIPE_API_BASE?.trim() ?? '')
  const port = local ? Number(local[1]) : 0
  return port >= 1 && port <= 65_535
}

/** A Stripe tax location's id: `taxloc_` and letters, digits or underscores. */
const TAX_LOCATION = /^taxloc_[A-Za-z0-9_]{1,200}$/

/**
 * The studio's tax location for a pickup (STRIPE_TAX_PICKUP_LOCATION, server only): a Stripe tax location of type
 * `performance` at the pickup address, made once per Stripe environment (`POST /v1/tax/locations`), so its id
 * differs between the sandbox and live: configuration, never a constant. Trimmed; null when unset or when it does
 * not look like a tax location's id (it then counts as not set). Not a secret.
 */
export function taxPickupLocation(env: Env = process.env): string | null {
  const value = env.STRIPE_TAX_PICKUP_LOCATION?.trim() ?? ''
  return TAX_LOCATION.test(value) ? value : null
}

/** What taxReadiness answers (below). */
export type TaxReadiness = 'ready' | 'not_set_up' | 'no_registration' | 'unknown'

/**
 * How long each of Stripe Tax's two reads may take, and how many times one is tried again: 3 seconds and none,
 * per request (the SDK's RequestOptions `timeout` and `maxNetworkRetries`), so a Stripe that does not answer
 * holds the Settings page about 3 seconds, not the client's 10 twice.
 */
export const TAX_READ_TIMEOUT_MS = 3_000
export const TAX_READ_RETRIES = 0

/**
 * Whether Stripe Tax can work out tax for a session (Settings' Payments card, and turning the tax switch on):
 * `ready` (tax settings active and at least one active registration), `not_set_up` (the settings are not
 * `active`: Stripe refuses every session asking for automatic tax, as the head office address is missing),
 * `no_registration` (active, but no active registration: by Stripe's docs it would then charge no tax; not seen
 * in a run), or `unknown` (a read failed or timed out, the key lacks read access to Tax settings or Tax
 * registrations, or the key guard refused). Null with no key (or one that is not a key): nothing to read. Two
 * reads in parallel, GET /v1/tax/settings and GET /v1/tax/registrations?status=active, each TAX_READ_TIMEOUT_MS
 * and TAX_READ_RETRIES. Never throws.
 */
export async function taxReadiness(env: Env = process.env): Promise<TaxReadiness | null> {
  const mode = paymentsMode(env)
  if (mode === 'off' || mode === 'invalid') return null
  try {
    const stripe = client(env)
    const quick: Stripe.RequestOptions = { timeout: TAX_READ_TIMEOUT_MS, maxNetworkRetries: TAX_READ_RETRIES }
    const [settings, active] = await Promise.all([stripe.tax.settings.retrieve({}, quick), stripe.tax.registrations.list({ status: 'active', limit: 1 }, quick)])
    if (settings.status !== 'active') return 'not_set_up'
    return active.data.length > 0 ? 'ready' : 'no_registration'
  } catch {
    return 'unknown'
  }
}

/**
 * The webhook's reader, from STRIPE_WEBHOOK_SECRET alone (no API key needed), or null when no secret is set: the
 * route then reads nothing and answers 500, so Stripe retries once it is set. The signature is checked by the
 * SDK (`webhooks.constructEvent`, its default tolerance of 300 seconds) over the raw body, before anything is
 * parsed; a body that verifies but is not an event is a BadSignature too. Never logs the secret.
 */
export function eventReader(env: Env = process.env): EventReader | null {
  const secret = env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret) return null
  return {
    read(rawBody, signature) {
      let event: unknown
      try {
        event = Stripe.webhooks.constructEvent(rawBody, signature, secret)
      } catch {
        throw new BadSignature()
      }
      const { id, type, created, livemode, data, api_version: apiVersion } = (event ?? {}) as Partial<StripeEvent> & { api_version?: unknown }
      if (typeof id !== 'string' || typeof type !== 'string' || typeof created !== 'number' || typeof livemode !== 'boolean') throw new BadSignature()
      if (!data || typeof data !== 'object' || !('object' in data)) throw new BadSignature()
      return { id, type, created, livemode, apiVersion: typeof apiVersion === 'string' && apiVersion !== '' ? apiVersion : null, data: { object: data.object } }
    },
  }
}

/**
 * A Stripe-Signature header for `payload` signed with `secret` at `timestamp` (seconds; now by default), by the
 * SDK's own test helper (`webhooks.generateTestHeaderString`). For tests only, which sign their own events with a
 * secret they own: nothing in the app signs anything.
 */
export function testSignatureHeader(payload: string, secret: string, timestamp?: number): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret, ...(timestamp === undefined ? {} : { timestamp }) })
}
