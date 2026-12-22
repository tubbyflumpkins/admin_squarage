import type { SQL } from 'drizzle-orm'
import { z } from 'zod'
import { DELIVERY_LABELS } from '@/orders/order'
import { sessionFor, type SessionAnswer } from '@/payments/checkout'
import type { TaxSettings } from '@/payments/elementsSession'
import { fingerprinted } from '@/payments/fingerprint'
import { orderSessionRequest, orderShippingPart } from '@/payments/orderSession'
import { PAY_TOKEN } from '@/payments/payment'
import type { PayRead } from '@/payments/queries'
import { refusesAddress } from '@/payments/refusal'
import { linkProblem } from '@/payments/rules'
import { pickupChargeIsLine } from '@/payments/session'
import { sessionStill } from '@/payments/statements'
import { SessionNotOpen, type OrderPayments, type StoredSession, type UpdatedSession } from '@/payments/stripe'
import { bearerMatches } from './auth'
import type { PublicOption, Totals } from './checkout'
import { NOT_FOUND, RETRY, TOO_MANY, UNAUTHORIZED, closedAnswer, customerAddress, named, why, type Answer, type CheckoutDeps, type Turns, type storeLimits } from './checkoutCore'
import { checkAddress } from './shipping'

// An office order paid on the WEBSITE's page (the site's /pay/<token>): the start call with
// `source: { kind: 'order', token }` and POST /api/store/checkout/order/shipping. The contract is the design's
// section "Paying an office order on the site".
//
// There is no `checkouts` row and no second order. The site is handed the order's ONE Stripe session, in the
// website's own-page shape (orderSession.ts), kept on the order exactly as the pay page keeps its own: the same
// read by the token, the same rule of who may pay, the same compare-and-set (sessionFor, src/payments/checkout.ts).
// Its payment is recorded by the pay page's path of the webhook, on the order's own id. So the amount is always
// the order's (nothing of the request but the token is read), an order has one session whichever page asks, and
// whatever the office changes on the order closes that session first (src/payments/close.ts).
//
// The pay token is the only key, on both calls. It is a bearer: never logged (an order is named by its number, a
// session by the last 6 characters of its id), never in an answer. The answers hold no name, email or address of
// the order: a link can be forwarded.

/** Where an office order's session is kept and read: its Stripe, the order by its pay token, and one statement sent. */
export type PayOrderStore = {
  /** An office order's Stripe on the website's page, or null while payments are off. */
  payments: OrderPayments | null
  /** The order whose pay token this is (readPayOrder), or null. Throws when the database cannot be asked. */
  read: (token: string) => Promise<PayRead | null>
  /** Sends one statement (storeSession, sessionStill); its rows. */
  store: (statement: SQL) => Promise<unknown[]>
}

const problem = (status: number, name: string, more: Record<string, unknown> = {}): Answer => ({ status, body: { problem: name, ...more } })
const INVALID = problem(422, 'invalid')
const EXPIRED = problem(409, 'expired')
const PICKUP = problem(409, 'pickup')
/** A payment is being confirmed (Stripe says the session is complete, or a bank payment is clearing): the done page shows it by this token. */
const confirmingAnswer = (statusToken: string | null): Answer => problem(409, 'confirming', statusToken === null ? {} : { statusToken })

/** Whether a start call's body names an office order, by the exact word: anything else is a cart's or a link's body. */
export function namesOrder(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  const { source } = body as { source?: unknown }
  return typeof source === 'object' && source !== null && (source as { kind?: unknown }).kind === 'order'
}

const startBody = z.object({ source: z.object({ kind: z.literal('order'), token: z.string().max(255) }) })

/**
 * Why this order is not paid through its link now, as the answer; null when it may be. Cancelled, and an order no
 * link can pay (linkProblem: no line, under 50 cents, too large, too many lines, a discount held, a stray Stripe
 * payment): 404, the one body an unknown token gets. Paid: `closed`, with the status token, so the site shows the
 * receipt. A bank payment clearing: `confirming`.
 */
function refusalOf(read: PayRead, settings: { tax: boolean }): Answer | null {
  const { order, statusToken } = read
  if (order.cancelled) return NOT_FOUND
  if (order.paidDay !== null) return closedAnswer(statusToken)
  if (order.paymentPendingAt !== null) return confirmingAnswer(statusToken)
  return linkProblem(order, settings) === null ? null : NOT_FOUND
}

const linesCents = (read: PayRead) => read.order.items.reduce((sum, item) => sum + item.quantity * item.unitCents, 0)

/**
 * Whether a pickup's session, as Stripe made it, charges the order's amounts: its lines (with the typed tax as a
 * line while the tax switch is off), no discount, the typed pickup amount, a total that is exactly those parts,
 * and no tax of Stripe's own while the switch is off. A delivery's session has no option until the shipping call,
 * which proves its amounts itself.
 *
 * The typed amount is in one of two places (pickupChargeIsLine): with the tax switch on it is a line, taxed at the
 * studio, so the subtotal holds it and the shipping is nothing; otherwise it is the session's one option, so the
 * shipping is it (which proves the option was taken). Never both, never neither.
 */
export function pickupAsTheOrder(made: UpdatedSession, read: PayRead, settings: TaxSettings): boolean {
  const typedTaxCents = settings.tax ? 0 : read.order.taxCents
  const asLine = pickupChargeIsLine(read.order, settings)
  return (
    made.discountCents === 0 &&
    made.subtotalCents === linesCents(read) + typedTaxCents + (asLine ? read.order.shippingCents : 0) &&
    made.shippingCents === (asLine ? 0 : read.order.shippingCents) &&
    made.totalCents === made.subtotalCents + made.shippingCents + made.taxCents &&
    (settings.tax || made.taxCents === 0)
  )
}

/** One turn per order in this server instance: its start calls and its shipping calls wait for each other. */
const turnOf = (token: string) => `order:${token}`

type Ready = { payments: OrderPayments; siteUrl: string; settings: TaxSettings }

/** What both calls need before they read the order, or the answer that ends the call. */
async function readyFor(deps: CheckoutDeps, needsKey: boolean): Promise<Ready | Answer> {
  const { siteUrl } = deps
  if (siteUrl === null) {
    deps.log('Store checkout: STORE_SITE_URL is not set, so no session can be made')
    return RETRY
  }
  const { payments } = deps.orders
  if (payments === null || (needsKey && deps.publishableKey === null)) {
    deps.log('Store checkout: Stripe is not connected (the secret key or the publishable key)')
    return RETRY
  }
  try {
    return { payments, siteUrl, settings: await deps.settings() }
  } catch {
    deps.log('Store checkout: could not read the settings')
    return RETRY
  }
}

/** The order by its token, or the answer that ends the call: 404 for none, and what refusalOf says. */
async function payable(token: string, settings: TaxSettings, deps: CheckoutDeps): Promise<PayRead | Answer> {
  let read: PayRead | null
  try {
    read = await deps.orders.read(token)
  } catch (error) {
    // Never the error's message: a query's parameters carry the token
    deps.log(`Store checkout: an order could not be read by its link: ${why(error)}`)
    return RETRY
  }
  if (read === null) return NOT_FOUND
  return refusalOf(read, settings) ?? read
}

/**
 * The start call for an office order. `body` is the request's body, already known to name an order (namesOrder);
 * the caller has checked the secret and counted the customer's address. Nothing of the body but the token is read.
 */
export function createOrderStart(limits: ReturnType<typeof storeLimits>, inTurn: Turns) {
  return async function start(body: unknown, deps: CheckoutDeps, now: Date): Promise<Answer> {
    const parsed = startBody.safeParse(body)
    if (!parsed.success) return INVALID
    const { token } = parsed.data.source
    // Not a pay token: no such link, with nothing looked up
    if (!PAY_TOKEN.test(token)) return NOT_FOUND
    // Counted per token too, as a link's: the page must not be a way to make this server call Stripe without bound
    if (!limits.link(turnOf(token), now.getTime())) return TOO_MANY
    const ready = await readyFor(deps, true)
    if ('status' in ready) return ready
    const { payments, siteUrl, settings } = ready
    const publishableKey = deps.publishableKey!

    return inTurn(turnOf(token), async () => {
      const read = await payable(token, settings, deps)
      if ('status' in read) return read
      const { order, statusToken } = read
      if (statusToken === null) {
        deps.log(`Store checkout: order #${order.number} has no status token, so it cannot be paid on the website`)
        return RETRY
      }
      let answer: SessionAnswer
      try {
        answer = await sessionFor(token, {
          payments,
          apiVersion: deps.apiVersion,
          // The order as this call read it, and the settings it was checked with: one read, one decision
          read: async () => read,
          settings: async () => settings,
          store: deps.orders.store,
          mayMakeSession: () => limits.orderSession(token, now.getTime()),
          now,
          build: (found, tax) => orderSessionRequest(found.order, tax, { siteUrl, statusToken, now }),
          // A pickup's one option goes in with the session: what Stripe made is judged now, before anyone holds it
          keep: (made, found, tax) => found.order.delivery !== 'pickup' || (made.amounts !== null && pickupAsTheOrder(made.amounts, found, tax)),
        })
      } catch (error) {
        deps.log(`Store checkout: order #${order.number}: its session could not be worked out: ${why(error)}`)
        return RETRY
      }
      if ('refused' in answer) return { status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': String(answer.refused.retryAfterSeconds) } }
      if ('problem' in answer) return answer.problem === 'confirming' ? confirmingAnswer(statusToken) : answer.problem === 'closed' ? NOT_FOUND : RETRY
      const pickup = order.delivery === 'pickup'
      return {
        status: 200,
        body: {
          statusToken,
          clientSecret: answer.clientSecret,
          publishableKey,
          expiresAt: new Date(answer.expiresAt * 1000).toISOString(),
          number: order.number,
          delivery: pickup ? 'pickup' : 'ship',
          lines: order.items.map((item) => ({ variantId: null, title: item.title, variantTitle: '', quantity: item.quantity, unitCents: item.unitCents, lineCents: item.quantity * item.unitCents, imageSrc: null })),
          subtotalCents: linesCents(read),
          // Null: Stripe works the tax out (the switch is on) and the typed tax is not charged. A number: the typed tax, charged as a line of the session
          taxCents: settings.tax ? null : order.taxCents,
          // `asLine` (only when true): the pickup's amount is a line of Stripe's session, taxed at the studio, so
          // Stripe's subtotal is `subtotalCents` plus it and Stripe's shipping is nothing. The order's rows are as ever
          shipping: pickup
            ? { mode: 'pickup', amountCents: order.shippingCents, ...(pickupChargeIsLine(order, settings) ? { asLine: true } : {}) }
            : { mode: 'fixed', amountCents: order.shippingCents, label: DELIVERY_LABELS[order.delivery] },
          // Never the order's name, email or address, and never what an earlier shipping call sent: a link can be forwarded
          changes: [],
          shipTo: null,
          contact: { name: null, phone: null },
          options: [],
          selectedId: null,
        },
      }
    })
  }
}

export type OrderShippingInput = {
  authorization: string | null
  callerIp: string
  clientIp: string | null
  body?: unknown
  /** Reads the body: called only after the secret matched. Wins over `body`. */
  readBody?: () => Promise<unknown>
}

/**
 * POST /api/store/checkout/order/shipping: `{ token, name, phone?, address }` in, the order's one delivery option
 * out. The address and the option go to the order's session in ONE update (never an address alone); the option is
 * the order's typed amount under its delivery's name, never a carrier's price. Nothing is written to the order:
 * the address reaches it when the payment lands, and only where the office typed none (statements.ts).
 */
export function createOrderShippingHandler(limits: ReturnType<typeof storeLimits>, inTurn: Turns) {
  async function quoted(token: string, to: { name: string; address: Parameters<typeof orderShippingPart>[1]['address'] }, ready: Ready, deps: CheckoutDeps, now: Date): Promise<Answer> {
    const { payments, siteUrl, settings } = ready
    const read = await payable(token, settings, deps)
    if ('status' in read) return read
    const { order, statusToken, sessionId, marker } = read
    if (order.delivery === 'pickup') return PICKUP
    // No session: the page starts again through the start call, which makes one
    if (sessionId === null) return EXPIRED
    if (statusToken === null) {
      deps.log(`Store checkout: order #${order.number} has no status token, so it cannot be paid on the website`)
      return RETRY
    }

    // The session must be the one the start call would hand out for the order as it is now: open, this page's kind,
    // and made from this very request. Anything else gets no address: the start call replaces it.
    let session: StoredSession
    let wanted: string | undefined
    try {
      wanted = fingerprinted(orderSessionRequest(order, settings, { siteUrl, statusToken, now }), deps.apiVersion).metadata.request_fingerprint
      session = await payments.readSession(sessionId)
    } catch (error) {
      deps.log(`Store checkout: order #${order.number}: session ${named(sessionId)} could not be checked: ${why(error)}`)
      return RETRY
    }
    if (session.status === 'complete') return confirmingAnswer(statusToken)
    if (session.status !== 'open' || session.clientSecret === null || session.fingerprint === null || session.fingerprint !== wanted) return EXPIRED

    // The order is still as it was read, and still holds this session
    try {
      if ((await deps.orders.store(sessionStill(order.id, { token, marker, read: sessionId }))).length !== 1) return RETRY
    } catch (error) {
      deps.log(`Store checkout: order #${order.number}: the order could not be read again: ${why(error)}`)
      return RETRY
    }

    let updated: UpdatedSession
    try {
      updated = await payments.updateSession(sessionId, orderShippingPart(order, to, settings))
    } catch (error) {
      // Stripe took the request and refused the address itself (nothing was applied)
      if (refusesAddress(error)) return problem(422, 'address', { fields: ['address'] })
      if (error instanceof SessionNotOpen) return error.status === 'complete' ? confirmingAnswer(statusToken) : EXPIRED
      deps.log(`Store checkout: order #${order.number}: Stripe did not update session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }

    // What Stripe now charges must be the order's: its lines (with the typed tax as a line while the tax switch is
    // off), no discount, and one option at the typed amount, selected. A session that says otherwise is closed.
    const typedTaxCents = settings.tax ? 0 : order.taxCents
    const [rate] = updated.rates
    const asTheOrder =
      updated.rates.length === 1 && rate.amountCents === order.shippingCents && updated.selectedRateId === rate.id &&
      updated.shippingCents === order.shippingCents && updated.discountCents === 0 && updated.subtotalCents === linesCents(read) + typedTaxCents
    if (!asTheOrder) {
      deps.log(`Store checkout: order #${order.number}: Stripe's answer for session ${named(sessionId)} is not the order's amounts, so the session is closed`)
      try {
        await payments.expireSession(sessionId)
      } catch (error) {
        deps.log(`Store checkout: order #${order.number}: session ${named(sessionId)} could not be closed: ${why(error)}`)
      }
      return RETRY
    }
    const option: PublicOption = { id: rate.id, kind: order.delivery === 'local_delivery' ? 'local_delivery' : 'fixed', label: DELIVERY_LABELS[order.delivery], amountCents: order.shippingCents }
    // Stripe's own numbers, with the typed tax moved out of its subtotal into its own figure (so both answers agree)
    const totals: Totals = { subtotalCents: linesCents(read), discountCents: 0, shippingCents: updated.shippingCents, taxCents: typedTaxCents + updated.taxCents, totalCents: updated.totalCents }
    return { status: 200, body: { options: [option], selectedId: rate.id, totals } }
  }

  return async function handle(input: OrderShippingInput, deps: CheckoutDeps): Promise<Answer> {
    const now = deps.now()
    if (!bearerMatches(input.authorization, deps.secret)) return limits.wrongSecret(input.callerIp, now.getTime()) ? UNAUTHORIZED : TOO_MANY
    const body = input.readBody ? await input.readBody() : input.body
    const token = typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined
    if (typeof token !== 'string') return INVALID
    // Not a pay token: no such link, with nothing looked up
    if (!PAY_TOKEN.test(token)) return NOT_FOUND
    if (!limits.shipping(turnOf(token), customerAddress(input.clientIp, input.callerIp), now.getTime())) return TOO_MANY

    const checked = checkAddress(body)
    if (!checked.ok) return problem(422, 'address', { fields: checked.fields })
    const ready = await readyFor(deps, false)
    if ('status' in ready) return ready
    const { name, address } = checked.shipTo
    return inTurn(turnOf(token), () => quoted(token, { name, address }, ready, deps, now))
  }
}
