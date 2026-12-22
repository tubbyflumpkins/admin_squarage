import { z } from 'zod'
import type { CheckoutPayments } from '@/payments/stripe'
import { bearerMatches } from './auth'
import { STATUS_TOKEN } from './checkout'
import { RETRY, TOO_MANY, UNAUTHORIZED, named, why, type Answer } from './checkoutCore'
import type { Day } from '@/kit/days'
import { customerPaymentOf, customerStateOf, customerStepsOf, customerTotalOf, refundedAll, type CustomerState } from '@/orders/customer'
import type { StepDays } from '@/orders/order'
import { customerVisible } from '@/shipping/labels'
import { frozenOrderTitle } from './freeze'

// GET /api/store/order/<statusToken>: what became of a checkout, for the website's done page. The token is the
// bearer: whoever holds it may see the order's lines and where it is, never who bought it. Read only: it makes
// nothing and changes nothing, and only the webhook makes the order.
//
// - A token that is none of a checkout's or an order's (and one that is not a token at all, refused before any
//   query): 404 with one body, `{ problem: 'not_found' }`, JSON. The website reads a JSON 404 as "no such order"
//   and anything else as "no answer", so this answer is always JSON.
// - An order: `{ state, number, placedDay, lines, subtotalCents, discountCents, shippingCents, taxCents,
//   totalCents, payment, delivery, shipTo: { city, state } | null, steps, shipments }`. Never the email, the phone,
//   the name, the street, the ZIP, a payment's id, or an id but the order's number: the answer is built from the
//   fields below and nothing else. `payment` is whether, when and how (cash, transfer, online), never by whom.
// - An order that is not paid (and not cancelled, and Stripe took nothing for it) is the same 404, unless the
//   caller sent `X-Store-Order-Version: 2`: then it is answered with `state: 'unpaid'`. A caller from before the
//   receipt page never gets that word, so it never shows an unpaid order as paid.
// - One more answer for such an order, to a caller that did NOT send version 2 (the done page): an office order
//   being paid on the website's page (payOrder.ts) returns the customer to the done page by the order's own
//   token, before the webhook has recorded the payment. So while the order holds a Stripe session it is answered
//   as a checkout is: `confirming` once Stripe says the session is complete, else `open`; and `confirming` while a
//   bank payment is clearing. With neither it is the 404, as it always was.
// - A checkout with no order: `expired` (the row is ended, or its time is up, and its session was not paid in its
//   last moments), `confirming` (the row is completed, or Stripe says the session is complete), else `open`.
//   Stripe's "confirming" is kept about five seconds per checkout; "open" is read again on every call (a cache).

/** The states of an order, as the website shows them. A caller that asks for version 2 may also be told `unpaid` (CustomerState). */
export const ORDER_STATES = ['paid', 'shipped', 'delivered', 'refunded', 'cancelled'] as const
export type OrderState = (typeof ORDER_STATES)[number]

/** The request header a caller sends, and the value, to be answered about an order that is not paid. */
export const VERSION_HEADER = 'x-store-order-version'
export const ASKS_UNPAID = '2'

/** What the state is worked out from: the order's own fields and its shipments. */
export type StateFacts = {
  cancelled: boolean
  /** What Stripe took, in cents, or null when none was taken. */
  paidCents: number | null
  /** What was refunded, in cents, or null when nothing was. */
  refundedCents: number | null
  shipments: { status: string; shippedAt: Date | null; deliveredAt: Date | null }[]
}

/** The words a carrier's status may say that mean the parcel is on its way or arrived. */
const SENT = ['shipped', 'in_transit', 'out_for_delivery', 'delivered']

/**
 * THE OLD RULE, from before an order had a step (migration 0006). It still answers for an order whose step is
 * not stored (see answerStateOf), so a deploy is never wrong about an order the backfill has not reached, and it
 * is what the emails' "is this order refunded or cancelled" was read from. Do not change what it answers.
 *
 * The order's state, the conservative reading wherever the design is silent:
 * - `refunded`: Stripe took money and all of it was refunded. Before `cancelled`: it is the fact the customer
 *   most wants to know, and an order both cancelled and refunded in full is shown as refunded;
 * - `cancelled`: the order was cancelled (and not refunded in full);
 * - `delivered`: there is at least one shipment and every one is delivered (a delivered time, or the status);
 * - `shipped`: at least one shipment has left (a shipped time, or a status that says so);
 * - `paid`: any other. A part refund is `paid`.
 * A shipment counts only while it is live: one still being bought (`buying`, a label not confirmed) and one given back (`voided`) are not shipments
 * here, so a voided label puts the order back to `paid`. A label bought is `shipped` (the office's ruling: label bought means shipped). A local
 * delivery or a pickup marked done is a shipment row with no carrier and a delivered time, so it makes the order `delivered`.
 */
export function orderStateOf(facts: StateFacts): OrderState {
  if (facts.paidCents !== null && facts.paidCents > 0 && (facts.refundedCents ?? 0) >= facts.paidCents) return 'refunded'
  if (facts.cancelled) return 'cancelled'
  return stateByShipments(facts.shipments)
}

/** The old rule's reading of the shipments alone: delivered, shipped, or paid. */
function stateByShipments(all: StateFacts['shipments']): 'paid' | 'shipped' | 'delivered' {
  const shipments = customerVisible(all)
  const arrived = (one: StateFacts['shipments'][number]) => one.deliveredAt !== null || one.status === 'delivered'
  if (shipments.length > 0 && shipments.every(arrived)) return 'delivered'
  if (shipments.some((one) => arrived(one) || one.shippedAt !== null || SENT.includes(one.status))) return 'shipped'
  return 'paid'
}

/**
 * The state the answer gives, READ FROM THE ORDER'S STEP (src/orders/customer.ts, the rule the receipt email
 * shares), in this order:
 * - `refunded`, then `cancelled`, as before. One correction to the old rule: a Stripe payment refunded in full on
 *   an order that was paid another way (cash, a transfer) is a stray payment given back, not the order refunded;
 * - an order that is not paid: `unpaid` for a caller that asked (`asksUnpaid`); for any other caller the old rule's
 *   word, never `unpaid` (such a caller is only ever answered about one Stripe took money for);
 * - an order whose step is not stored (null: placed, or an order the backfill has not reached): THE OLD RULE, from
 *   its shipments. Once the shipping writes move the step themselves (src/shipping/shipStatements.ts) the two say
 *   the same of such an order: no live shipment, `paid`;
 * - else the step: Placed, In production, Built and Ready for pickup are `paid` (nothing has shipped; `steps`
 *   says the rest), Shipped is `shipped`, Delivered and Picked up are `delivered`.
 */
export function answerStateOf(order: OrderView, asksUnpaid = false): CustomerState {
  if (refundedAll(order)) return 'refunded'
  if (order.cancelled) return 'cancelled'
  if (order.paidDay === null) return asksUnpaid ? 'unpaid' : stateByShipments(order.shipments)
  if (order.step === null) return stateByShipments(order.shipments)
  return customerStateOf(order)
}

/** An order as the status call reads it. Never put into the answer whole. */
export type OrderView = {
  number: number
  /** The day it was placed, 'YYYY-MM-DD' in the studio's time. */
  placedDay: Day
  /** The day it was paid, or null: an order that is not paid has nothing to show a caller that did not ask for it. */
  paidDay: Day | null
  /** orders.paid_via, or null. Read only into `payment.how` (cash, transfer, online): never passed on as it is. */
  paidVia: string | null
  cancelled: boolean
  /** What Stripe took, in cents, or null when it took none. */
  paidCents: number | null
  refundedCents: number | null
  /** orders.step as stored, or null (placed, or not written yet), and the days its steps were reached. */
  step: string | null
  stepDays: StepDays
  delivery: 'shipping' | 'local_delivery' | 'pickup'
  shippingCents: number
  taxCents: number
  discountCents: number
  /** `orders.ship_to` as stored (JSON text), or null. Only its city and state are read. */
  shipTo: string | null
  lines: { title: string; quantity: number; unitCents: number }[]
  /** The checkout's frozen lines (JSON text), or null: they carry the variant's title and the photo the order's lines do not. */
  frozen: string | null
  shipments: { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null; status: string; shippedAt: Date | null; deliveredAt: Date | null }[]
  /** orders.stripe_session_id: the order's one open Checkout Session (a pay link's), or null. Asked of Stripe only for an order that is not paid; never in an answer. */
  sessionId: string | null
  /** A bank payment is clearing (orders.payment_pending_at is set). */
  clearing: boolean
}

export type CheckoutView = { id: string; status: 'open' | 'completed' | 'expired'; expiresAt: Date; sessionId: string | null }

/** What a token names. */
export type Found = { kind: 'order'; order: OrderView } | { kind: 'checkout'; checkout: CheckoutView }

export interface StatusReads {
  /** The order or the checkout the token names, or null. Throws when the database cannot be asked. */
  find(token: string): Promise<Found | null>
}

const frozen = z.array(z.object({ title: z.string(), variantTitle: z.string(), imageSrc: z.string().nullable(), officeTitle: z.string().optional() }))
const place = z.object({ address: z.object({ city: z.string(), state: z.string() }) })

/** The lines as the answer gives them: the order's own quantities and prices, with the variant's title and photo from the frozen line it was made from, when it still is that line. */
export function answerLines(order: Pick<OrderView, 'lines' | 'frozen'>) {
  let from: z.infer<typeof frozen> = []
  try {
    const parsed = order.frozen === null ? null : frozen.safeParse(JSON.parse(order.frozen))
    if (parsed?.success) from = parsed.data
  } catch {
    // Frozen lines that cannot be read: the order's own are all there is
  }
  return order.lines.map((line, at) => {
    const was = from[at]
    const same = was !== undefined && frozenOrderTitle(was) === line.title
    const image = same ? was.imageSrc : null
    return {
      title: same ? was.title : line.title,
      variantTitle: same && was.variantTitle !== 'Default Title' ? was.variantTitle : '',
      quantity: line.quantity,
      unitCents: line.unitCents,
      lineCents: line.quantity * line.unitCents,
      imageSrc: image !== null && /^https?:\/\//.test(image) ? image : null,
    }
  })
}

/** The city and state an order ships to, or null (a pickup, or an address that is not stored as data). */
function placeOf(order: OrderView): { city: string; state: string } | null {
  if (order.delivery === 'pickup' || order.shipTo === null) return null
  try {
    const found = place.safeParse(JSON.parse(order.shipTo))
    return found.success ? { city: found.data.address.city, state: found.data.address.state } : null
  } catch {
    return null
  }
}

/**
 * The order's answer: every key named here, and none other (a test holds the key set). `asksUnpaid` is whether
 * the caller sent version 2: only then is an order that is not paid said to be `unpaid`, and only such an answer
 * may also hold `clearing: true` (a bank payment has started and has not cleared).
 */
export function orderAnswer(order: OrderView, asksUnpaid = false) {
  const lines = answerLines(order)
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0)
  const state = answerStateOf(order, asksUnpaid)
  return {
    state,
    number: order.number,
    placedDay: order.placedDay,
    lines,
    subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
    // What Stripe took when Stripe was paid for the order (what the customer paid), else the lines, shipping and tax less the discount: for an order not paid, the total due
    totalCents: customerTotalOf(order, subtotalCents + order.shippingCents + order.taxCents - order.discountCents),
    // Whether, when and how: never a payment's id, never a company's name
    payment: customerPaymentOf(order),
    delivery: order.delivery,
    shipTo: placeOf(order),
    // The row of steps to draw, each with its day; none for an order cancelled or refunded in full
    steps: customerStepsOf(order),
    shipments: customerVisible(order.shipments).map((one) => ({ carrier: one.carrier, trackingNumber: one.trackingNumber, trackingUrl: one.trackingUrl, status: one.status })),
    // Only beside `unpaid` (so only for version 2), and only while a bank payment is clearing: the receipt then says it
    // is waiting for the bank. The key is absent otherwise, never false
    ...(state === 'unpaid' && order.clearing ? { clearing: true as const } : {}),
  }
}

/** The one answer for a token that names nothing, and for one that is no token: the same status and body, so neither tells the other apart. */
export const NOT_FOUND: Answer = { status: 404, body: { problem: 'not_found' } }

/** What Stripe says of an unpaid checkout's session, as far as this call cares. */
export type SessionState = 'open' | 'confirming'

/** A checkout ended or past its time for longer than this is expired for good: Stripe is not asked about it. */
const ENDED_FOR_GOOD_MS = 24 * 60 * 60 * 1000
const TTL_MS = 5_000
const MAX_ENTRIES = 500

/**
 * Stripe's answer for a checkout. "confirming" is kept about five seconds: it never goes back, so a done page
 * polling a paid session asks Stripe about once in five. "open" is never kept: it is the one word that can stop
 * being true (the customer pays), and an "open" served from memory told a done page that a payment just made had
 * not finished. Calls that arrive while a read is out share that one read, whatever it answers, so a burst still
 * asks Stripe once. What bounds the reads of a session that stays open: the call's own limit, which runs before
 * the database and Stripe (calls per customer address, in orderStatusLive.ts), and the one read shared by calls
 * at once. Bounded: the oldest entry goes past 500. Plain data only (a time and a promise of a word): nothing
 * here is a handler or a closure over a module that a reload could leave stale. A failed read is not kept.
 */
export function createSessionCache(ttlMs = TTL_MS, maxEntries = MAX_ENTRIES) {
  const kept = new Map<string, { at: number; pending: Promise<SessionState> }>()
  return {
    read(key: string, nowMs: number, load: () => Promise<SessionState>): Promise<SessionState> {
      const found = kept.get(key)
      if (found && nowMs - found.at < ttlMs) return found.pending
      kept.delete(key)
      for (const [other, entry] of kept) if (nowMs - entry.at >= ttlMs) kept.delete(other)
      while (kept.size >= maxEntries) kept.delete(kept.keys().next().value as string)
      const pending = load()
      kept.set(key, { at: nowMs, pending })
      const drop = () => {
        if (kept.get(key)?.pending === pending) kept.delete(key)
      }
      pending.then((state) => {
        if (state === 'open') drop()
      }, drop)
      return pending
    },
    size: () => kept.size,
  }
}
export type SessionCache = ReturnType<typeof createSessionCache>

export type StatusDeps = {
  /** STORE_API_SECRET: unset or empty refuses everyone. */
  secret: string | undefined
  reads: StatusReads
  /** The website checkout's Stripe, or null while payments are off. */
  payments: CheckoutPayments | null
  cache: SessionCache
  now: () => Date
  log: (line: string) => void
}

export type StatusInput = {
  authorization: string | null
  /** The address the request itself came from (the website's server). */
  callerIp: string
  /** `X-Store-Client-IP`, as sent: trusted only once the secret matched, and only for the rate limit. */
  clientIp: string | null
  token: string
  /** `X-Store-Order-Version`, as sent, or null: exactly `2` asks to be answered about an order that is not paid. */
  version?: string | null
}

/** The limits this call uses: wrong secrets per calling address, and calls per customer address. */
export type StatusLimits = { wrongSecret: (caller: string, nowMs: number) => boolean; status: (address: string, nowMs: number) => boolean }

/**
 * The call, in the order that costs least: the secret (401, counted, 429 past the limit), the customer's limit
 * (429), the token's shape (404, before any query), the database, then Stripe for an unpaid checkout only.
 */
export function createStatusHandler(limits: StatusLimits, customerAddress: (header: string | null, caller: string) => string) {
  return async function handle(input: StatusInput, deps: StatusDeps): Promise<Answer> {
    const now = deps.now()
    if (!bearerMatches(input.authorization, deps.secret)) return limits.wrongSecret(input.callerIp, now.getTime()) ? UNAUTHORIZED : TOO_MANY
    if (!limits.status(customerAddress(input.clientIp, input.callerIp), now.getTime())) return TOO_MANY
    if (!STATUS_TOKEN.test(input.token)) return NOT_FOUND

    let found: Found | null
    try {
      found = await deps.reads.find(input.token)
    } catch (error) {
      deps.log(`Store order status: the database could not be read: ${why(error)}`)
      return RETRY
    }
    if (found === null) return NOT_FOUND
    if (found.kind === 'order') {
      const asksUnpaid = input.version === ASKS_UNPAID
      const { order } = found
      // An order that is not paid, not cancelled, and that Stripe took nothing for: nothing to show, but to a caller that asked
      const shown = order.paidDay !== null || order.cancelled || (order.paidCents ?? 0) > 0 || asksUnpaid
      if (shown) return { status: 200, body: orderAnswer(order, asksUnpaid) }
      // Not paid, and the caller did not ask for `unpaid`: an office order being paid on the website's page is
      // answered as a checkout is, so the done page never reads "no such order" between the payment and its record
      if (order.clearing) return { status: 200, body: { state: 'confirming' } }
      const { sessionId } = order
      if (sessionId === null) return NOT_FOUND
      const stripe = deps.payments
      if (stripe === null) {
        deps.log('Store order status: Stripe is not connected (the secret key)')
        return RETRY
      }
      try {
        // A session that is over (expired, or gone) is `open`: the link can still be paid, on a new session
        const state = await deps.cache.read(`order:${sessionId}`, now.getTime(), async () => ((await stripe.readSession(sessionId)).status === 'complete' ? 'confirming' : 'open'))
        return { status: 200, body: { state } }
      } catch (error) {
        deps.log(`Store order status: session ${named(sessionId)} could not be read: ${why(error)}`)
        return RETRY
      }
    }

    const { checkout } = found
    // Completed, and the order is not there yet: the payment was recorded as made, so it is being confirmed
    if (checkout.status === 'completed') return { status: 200, body: { state: 'confirming' } }
    const over = checkout.status === 'expired' || checkout.expiresAt.getTime() <= now.getTime()
    const { sessionId, payments } = { sessionId: checkout.sessionId, payments: deps.payments }
    // No session stored yet: nothing can have been paid
    if (sessionId === null) return { status: 200, body: { state: over ? 'expired' : 'open' } }
    const ask = () => deps.cache.read(checkout.id, now.getTime(), async () => ((await payments!.readSession(sessionId)).status === 'complete' ? 'confirming' : 'open'))
    if (over && now.getTime() - checkout.expiresAt.getTime() > ENDED_FOR_GOOD_MS) return { status: 200, body: { state: 'expired' } }
    if (over) {
      // A row ended by the clock can still have a session that was paid in its last moments: it is being confirmed,
      // not expired. When Stripe cannot be asked it is expired, as the row says.
      const state = payments === null ? 'open' : await ask().catch(() => 'open' as const)
      return { status: 200, body: { state: state === 'confirming' ? 'confirming' : 'expired' } }
    }
    if (payments === null) {
      deps.log('Store order status: Stripe is not connected (the secret key)')
      return RETRY
    }
    try {
      return { status: 200, body: { state: await ask() } }
    } catch (error) {
      deps.log(`Store order status: session ${named(sessionId)} could not be read: ${why(error)}`)
      return RETRY
    }
  }
}
