import 'server-only'
import { isProduction } from '@/lib/production'
import type { SQL } from 'drizzle-orm'
import { dayOfInstant, todayInStudio } from '@/kit/days'
import { postgresCodeOf } from '@/lib/action'
import { revalidateOffice } from '@/lib/revalidate'
import { orderPageOn, orderSiteUrl } from '@/mail/orderPage'
import { dueDayFor } from '@/orders/rules'
import { database, type Row } from '@/orders/write'
import { getBuildOwnerId, getLeadTimeDays } from '@/settings/queries'
import { checkoutIdOf } from '@/store/paidCheckout'
import { fulfilCheckoutEvent, liveOrderNumber, liveReadCheckout, type CheckoutReader, type CodeWebhook, type LinkWebhook } from '@/store/paidWebhook'
import { effectOf, objectIdOf, type PaidSession } from './events'
import { OUTCOMES, apiVersionTitle, type Outcome } from './payment'
import {
  apiVersionTask,
  chargeOrderRead,
  disputeBatch,
  disputeClosedBatch,
  expiredBatch,
  failedBatch,
  paidSessionBatch,
  pendingBatch,
  recordOnly,
  refundBatch,
  type EventBatch,
  type EventRow,
} from './statements'
import { BadSignature, STRIPE_API_VERSION, type EventReader, type StripeEvent } from './stripe'

// Stripe's webhook (POST /api/stripe/webhook): the only thing that marks an order paid from Stripe. The
// signature is checked over the raw body before anything is parsed or read; then the event's effect (events.ts)
// is one batch (statements.ts) with the event's row, so a second delivery, or two at once, changes nothing.
// Answers 400 for a body whose signature does not verify, 200 for every verified event whatever it did, 500
// only when the signing secret is missing or a write failed, so Stripe retries, and 503 for a refund or dispute
// that came before its payment was recorded (waitsForItsPayment), written nowhere, so Stripe sends it again. Logs name an event by its id's
// last 6 characters and an order by its number: never a customer's email or address, never a write's error
// message (a failed query's carries its parameters).

/** The Postgres code recordEvent fails its batch with when the event was recorded already (division_by_zero). */
const DUPLICATE = '22012'

/** What handling an event came to: its outcome, or `duplicate` (recorded already: nothing was written). */
export type Handled = Outcome | 'duplicate'

export type WebhookDeps = {
  /** Sends one batch as one transaction; each statement's rows. */
  send: (statements: SQL[]) => Promise<Row[][]>
  buildOwnerId: () => Promise<string | null>
  leadTimeDays: () => Promise<number>
  now: () => Date
  /** Whether an order holds this payment, and the number of the order `orderId` names while it holds no payment id (chargeOrderRead). */
  chargeOrder: (paymentIntentId: string, orderId: string | null) => Promise<ChargeOrder>
  /** This is production (isProduction, src/lib/production.ts): only live events act there, and only test events elsewhere. */
  production: boolean
  /**
   * The website's origin as order emails read it (orderSiteUrl), or null: its order page is not switched on, and a
   * paid office order queues no confirmation (orderPageOn, the test buildOrderEmail refuses by).
   */
  siteUrl: string | null
  /** A website checkout's row, as the webhook reads it before a paid session is checked against it (liveReadCheckout when left out). */
  readCheckout?: CheckoutReader
  /** A link's world for a paid link checkout: the link as it is now, and its other sessions (liveLinkWebhook when left out). */
  links?: LinkWebhook
  /** The welcome codes for a paid cart: whether a promotion code is admin's own, and Stripe's switch (liveCodeWebhook when left out). */
  codes?: CodeWebhook
  /**
   * The number of the order with this id, for a paid event recorded already: a website checkout's (liveOrderNumber when
   * left out) and a pay link's (asked only when set, as on this server).
   */
  orderNumber?: (orderId: string) => Promise<number | null>
  /** Work to run after the answer (the route schedules it): handleWebhook sets it, collecting what a payment defers. */
  defer?: (work: () => Promise<void>) => void
}

/** The webhook's dependencies on this server: the database, the settings, the clock, whether this is production. */
export function liveWebhookDeps(env: { [name: string]: string | undefined } = process.env): WebhookDeps {
  return {
    async send(statements) {
      const store = database()
      const [first, ...rest] = statements
      try {
        const answers = (await store.batch([store.execute(first), ...rest.map((statement) => store.execute(statement))])) as { rows: Row[] }[]
        return answers.map((answer) => answer.rows)
      } finally {
        // As writeOrder does: whatever the batch took, and when its answer is lost, the pages are refreshed
        revalidateOffice()
      }
    },
    buildOwnerId: getBuildOwnerId,
    leadTimeDays: getLeadTimeDays,
    now: () => new Date(),
    async chargeOrder(paymentIntentId, orderId) {
      const answer = (await database().execute(chargeOrderRead(paymentIntentId, orderId))) as { rows: Row[] }
      const [row] = answer.rows
      return {
        held: row?.held === true,
        named: row?.named === null || row?.named === undefined ? null : Number(row.named),
        paying: row?.paying === true,
        checkoutWaiting: row?.checkout_waiting === true,
        checkoutPaying: row?.checkout_paying === true,
      }
    },
    production: isProduction(env),
    siteUrl: orderSiteUrl(env),
    readCheckout: liveReadCheckout,
    orderNumber: liveOrderNumber,
  }
}

const named = (id: string) => `…${id.slice(-6)}`

/**
 * What chargeOrderRead finds: an order holds the charge's payment; the number of the order the charge names,
 * while that order holds no payment id; whether any order is being paid (an open stored session, no payment id).
 */
export type ChargeOrder = {
  held: boolean
  named: number | null
  paying: boolean
  /** The checkout the charge's order id names has no order yet: its payment's event has not been recorded (a website checkout). */
  checkoutWaiting?: boolean
  /** Some open checkout with a session has no order yet (the dispute's version of `paying`). */
  checkoutPaying?: boolean
}

/**
 * How long a refund or dispute that finds no order holding its payment is sent back to Stripe to try again: an
 * hour from the event's `created`. Stripe retries a live endpoint at about 5 minutes, 30 minutes and 2 hours, so
 * after an hour the event is recorded: a dispute `no_order` (with its task), a refund `refund_ahead` while what it
 * names still waits for its payment (kept, with a task, and applied by the batch that records the payment:
 * statements.ts, "A refund ahead of its order"), `no_order` otherwise.
 */
export const EARLY_CHARGE_RETRY_SECONDS = 60 * 60

/**
 * A refund or dispute that came before its payment was recorded: Stripe made `charge.dispute.created` a second
 * before `checkout.session.completed` for a card disputed at once (the second real-Stripe proof), and a refund or
 * dispute may come while the payment's own event is still being retried. True, so the webhook writes nothing and
 * answers 503, only when no order holds its payment, the event is less than EARLY_CHARGE_RETRY_SECONDS old by
 * this server's clock, and (a refund) its charge's metadata.order_id names an order that exists and holds no
 * payment id yet (one holding a payment is not waiting: the refund is of a duplicate or replaced one). A dispute cannot
 * name its order without asking Stripe (events.ts), so it waits only while some order is being paid (`paying`: an
 * open stored session and no payment id): an instant dispute can race only its own payment, whose order still
 * holds its session until the payment lands. Every other case is as before.
 */
export function waitsForItsPayment(
  effect: { kind: 'refund'; orderId: string | null } | { kind: 'dispute' },
  createdSeconds: number,
  now: Date,
  found: ChargeOrder,
): boolean {
  if (found.held || !isYoung(createdSeconds, now)) return false
  if (effect.kind === 'dispute') return found.paying || found.checkoutPaying === true
  return effect.orderId !== null && (found.named !== null || found.checkoutWaiting === true)
}

const isYoung = (createdSeconds: number, now: Date) => now.getTime() / 1000 - createdSeconds < EARLY_CHARGE_RETRY_SECONDS

/** chargeOrderRead failed: answered 500 like a failed write (Stripe sends it again), but logged as a read. `cause` is the read's error. */
class ChargeOrderReadFailed extends Error {
  constructor(readonly cause: unknown) {
    super('The read of the order a charge event names failed.')
    this.name = 'ChargeOrderReadFailed'
  }
}

/** The webhook's answer for an early refund or dispute: nothing recorded, Stripe asked to send it again. */
const WAIT = 'wait' as const
const OUTCOME_SET: ReadonlySet<string> = new Set(OUTCOMES)

/** Sends an event's batch; what recordEvent answered (`outcome`, the order's `number`), or `duplicate`. */
async function run(batch: EventBatch, deps: WebhookDeps): Promise<{ handled: Handled; number: number | null }> {
  let answers: Row[][]
  try {
    answers = await deps.send(batch.statements)
  } catch (error) {
    if (postgresCodeOf(error) === DUPLICATE) return { handled: 'duplicate', number: null }
    throw error
  }
  const [row] = answers[batch.recordAt] ?? []
  const outcome = String(row?.outcome ?? '')
  if (!OUTCOME_SET.has(outcome)) throw new Error('The event was recorded with no outcome.')
  // A paid checkout's order is made by its own batch, so its number is in a later statement's answer
  const [numbered] = batch.numberAt === undefined ? [row] : (answers[batch.numberAt] ?? [])
  return { handled: outcome as Outcome, number: numbered?.number === null || numbered?.number === undefined ? null : Number(numbered.number) }
}

/** The event as its row records it. */
const rowOf = (event: StripeEvent): EventRow => ({ id: event.id, type: event.type, objectId: objectIdOf(event) })

/**
 * A paid Checkout Session becomes a paid order, in one batch (paidSessionBatch): the event recorded, the order
 * locked, the Stripe columns set, the email and address filled only where empty, Stripe Tax's amount as the tax
 * when it worked it out, no bank payment clearing and no open session, then payOrder (paid via `stripe`, on the
 * day the event says the money was confirmed, due after the lead time) and the build tasks reconciled. An order
 * paid already by hand, cancelled, or with nothing to pay keeps its state, records what Stripe took and gets one
 * "Refund a Stripe payment" task. No order: `no_order`. A verified payment is never refused: the money was taken.
 */
export async function fulfilPaidSession(paid: PaidSession, event: StripeEvent, deps: WebhookDeps): Promise<{ handled: Handled; number: number | null }> {
  const [ownerId, leadDays] = await Promise.all([deps.buildOwnerId(), deps.leadTimeDays()])
  const paidDay = dayOfInstant(new Date(event.created * 1000))
  const at = { created: event.created, paidDay, dueDay: dueDayFor(paidDay, leadDays), ownerId, today: todayInStudio(deps.now()) }
  return run(paidSessionBatch(rowOf(event), paid, at, { confirmation: orderPageOn(deps.siteUrl) }), deps)
}

/**
 * The id a wrong-mode event is recorded under: its own, prefixed. Two servers on one database (a preview beside
 * production on the same copy, say) may both receive one event; recorded under its own id by the wrong one first,
 * the right one's delivery would be a duplicate and the payment lost. Prefixed, it can never stand in for it,
 * and a second wrong-mode delivery is still a duplicate of its own row.
 */
export const WRONG_MODE_PREFIX = 'wrong-mode:'

/**
 * A refund or dispute's effect: WAIT (nothing sent) when it came before its payment (waitsForItsPayment), else its
 * batch as always. Read only while the event is young, so an old one costs no extra read.
 */
async function chargeEvent(
  effect: { kind: 'refund'; paymentIntentId: string; orderId: string | null } | { kind: 'dispute'; paymentIntentId: string },
  event: StripeEvent,
  deps: WebhookDeps,
  batch: () => Promise<EventBatch>,
): Promise<{ handled: Handled; number: number | null } | { handled: typeof WAIT; number: number | null }> {
  if (isYoung(event.created, deps.now())) {
    const found = await deps.chargeOrder(effect.paymentIntentId, effect.kind === 'refund' ? effect.orderId : null).catch((error: unknown) => {
      throw new ChargeOrderReadFailed(error)
    })
    if (waitsForItsPayment(effect, event.created, deps.now(), found)) return { handled: WAIT, number: found.named }
  }
  return run(await batch(), deps)
}

/**
 * A paid session's event that was recorded already: the order's number is read again, so the route sends a
 * confirmation still waiting (the first delivery may never have reached its send; the send takes only a waiting row,
 * so twice sends once). The read never changes the answer: failing, it is as if there were no number.
 */
async function paidAgain(done: { handled: Handled; number: number | null }, orderId: string | null, deps: WebhookDeps): Promise<{ handled: Handled; number: number | null }> {
  if (done.handled !== 'duplicate' || orderId === null || !deps.orderNumber) return done
  return { handled: 'duplicate', number: await deps.orderNumber(orderId).catch(() => null) }
}

/** The event's effect, as one batch, and what it came to. */
async function apply(event: StripeEvent, deps: WebhookDeps): Promise<{ handled: Handled | typeof WAIT; number: number | null }> {
  const row = rowOf(event)
  if (event.livemode !== deps.production) {
    return run(recordOnly({ ...row, id: `${WRONG_MODE_PREFIX}${row.id}` }, event.livemode ? 'live_outside_production' : 'test_in_production'), deps)
  }
  // A session naming a website checkout (metadata.checkout_id) is that checkout's event, whatever else it names
  const checkoutId = checkoutIdOf(event)
  if (checkoutId !== null) return fulfilCheckoutEvent(event, checkoutId, deps, (batch) => run(batch, deps), rowOf(event))
  const effect = effectOf(event)
  switch (effect.kind) {
    case 'pay':
      return paidAgain(await fulfilPaidSession(effect.paid, event, deps), effect.paid.orderId, deps)
    case 'pending':
      return run(pendingBatch(row, effect, { created: event.created, ownerId: await deps.buildOwnerId() }), deps)
    case 'fail':
      return run(failedBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }), deps)
    case 'expired':
      return run(expiredBatch(row, effect, { ownerId: await deps.buildOwnerId() }), deps)
    case 'refund':
      return chargeEvent(effect, event, deps, async () => refundBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }))
    case 'dispute':
      return chargeEvent(effect, event, deps, async () => disputeBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }))
    case 'dispute_closed':
      // Never waits for its payment: a dispute closes days after the payment it is about
      return run(disputeClosedBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }), deps)
    case 'unmatched':
      return run(recordOnly(row, 'no_order'), deps)
    case 'ignore':
      return run(recordOnly(row, 'ignored'), deps)
  }
}

/**
 * The API version an event was rendered at, when it is not the one the app is pinned to (STRIPE_API_VERSION): cut
 * to what a version is written with, for a log line. Null when it is the pinned one, or the event names none.
 */
export function otherApiVersion(event: Pick<StripeEvent, 'apiVersion'>): string | null {
  const got = event.apiVersion
  if (got === null || got === undefined || got === STRIPE_API_VERSION) return null
  return got.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'unknown'
}

/**
 * An event at another API version than the pinned one: a snapshot event takes its endpoint's version, and the handler
 * reads fields where the pinned version puts them (the shipping address above all), so a wrong endpoint would make
 * orders with no address and nothing naming the cause. One log line (the type and the two versions, nothing else)
 * and the owner's task, at most one a day (apiVersionTask). Never stops the event: it is handled all the same, and
 * a task that cannot be written is one more line. Only for an event of this server's own mode (the other mode's
 * events are recorded and change nothing).
 */
async function sayOtherVersion(event: StripeEvent, deps: WebhookDeps): Promise<void> {
  const got = otherApiVersion(event)
  if (got === null || event.livemode !== deps.production) return
  console.error(`Stripe webhook: a ${event.type.slice(0, 60)} event came at API version ${got}; admin expects ${STRIPE_API_VERSION}.`)
  try {
    const at = { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }
    await deps.send(apiVersionTask(apiVersionTitle(event.livemode, STRIPE_API_VERSION), at))
  } catch (error) {
    console.error(`Stripe webhook: the task about the API version could not be written: ${error instanceof Error ? error.name : 'unknown error'}`)
  }
}

/**
 * Stripe's POST, from its raw body and Stripe-Signature header. No reader (no STRIPE_WEBHOOK_SECRET): 500 with
 * nothing read. A signature that does not verify (wrong, missing, changed body, older than the SDK's
 * tolerance): 400, nothing written. A verified event: 200, whatever it did (ignored, a duplicate, no order).
 * A write that failed: 500, so Stripe sends it again. A refund or dispute that came before its payment
 * (waitsForItsPayment): 503, nothing written, one fixed line, so Stripe sends it again. `paidOrderNumber` is set
 * when the event paid an order (a website checkout's, which it makes, or a pay link's), and when such a paid event was
 * recorded already and its order is found (the first delivery may never have reached its after-work): the route sends that order's confirmation
 * after the answer, only if it is still waiting (src/mail/orderMail.ts).
 * `later` is other work a payment hands over to run after the answer too (sessions expired, a code switched off), best effort.
 * An event at another API version than the pinned one is handled as any other, with a log line and a task (sayOtherVersion).
 */
export async function handleWebhook(rawBody: string, signature: string, reader: EventReader | null, deps?: WebhookDeps): Promise<{ status: 200 | 400 | 500 | 503; paidOrderNumber?: number; later?: (() => Promise<void>)[] }> {
  if (!reader) {
    console.error('Stripe webhook: STRIPE_WEBHOOK_SECRET is not set, so no event can be verified.')
    return { status: 500 }
  }
  let event: StripeEvent
  try {
    event = reader.read(rawBody, signature)
  } catch (error) {
    if (error instanceof BadSignature) {
      // A fixed line, nothing from the request: a run of these means a wrong STRIPE_WEBHOOK_SECRET, or a forger
      console.error('Stripe webhook: a body was refused, its signature did not verify.')
      return { status: 400 }
    }
    console.error(`Stripe webhook: the event could not be read: ${error instanceof Error ? error.name : 'unknown error'}`)
    return { status: 500 }
  }
  const what = `Stripe event ${named(event.id)} (${event.type.slice(0, 60)})`
  const live = deps ?? liveWebhookDeps()
  // Said first, and apart from the event's own batch: whatever becomes of the event, the owner is told
  await sayOtherVersion(event, live)
  try {
    const later: (() => Promise<void>)[] = []
    const { handled, number } = await apply(event, { ...live, defer: (work) => void later.push(work) })
    if (handled === WAIT) {
      // A fixed line: the type and the order's number, nothing else (no event id: the retry would log it again)
      console.log(`Stripe webhook: a ${event.type} came before its payment was recorded${number === null ? '' : `, for order #${number}`}. Answered 503 so Stripe sends it again.`)
      return { status: 503 }
    }
    console.log(`${what}: ${handled}${number === null ? '' : `, order #${number}`}`)
    // A payment made an order: its confirmation email is waiting, and the route sends it once Stripe has its answer.
    // The same for a paid event recorded already (only a paid checkout's or a paid session's answers `duplicate` with a number)
    const made = (handled === 'paid' || handled === 'paid_differs' || handled === 'duplicate') && number !== null ? { paidOrderNumber: number } : {}
    return { status: 200, ...made, ...(later.length > 0 ? { later } : {}) }
  } catch (error) {
    if (error instanceof ChargeOrderReadFailed) {
      console.error(`${what}: the read of its order failed, so it is sent again: ${error.cause instanceof Error ? error.cause.name : 'unknown error'}`)
      return { status: 500 }
    }
    console.error(`${what}: the write failed: ${error instanceof Error ? error.name : 'unknown error'}`)
    return { status: 500 }
  }
}

/** The largest body read, in bytes: a snapshot event is a few kilobytes. */
export const MAX_WEBHOOK_BYTES = 64 * 1024

/**
 * The request's body as text, read no further than `maxBytes` (counted on the bytes read, whatever
 * Content-Length says), or null past it or when it cannot be read. Decoded as UTF-8: bytes that are not change,
 * so their signature does not verify.
 */
export async function readRawBody(request: Request, maxBytes = MAX_WEBHOOK_BYTES): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}
