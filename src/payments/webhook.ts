import 'server-only'
import type { SQL } from 'drizzle-orm'
import { dayOfInstant, todayInStudio } from '@/kit/days'
import { postgresCodeOf } from '@/lib/action'
import { revalidateOffice } from '@/lib/revalidate'
import { dueDayFor } from '@/orders/rules'
import { database, type Row } from '@/orders/write'
import { getBuildOwnerId, getLeadTimeDays } from '@/settings/queries'
import { effectOf, objectIdOf, type PaidSession } from './events'
import { OUTCOMES, type Outcome } from './payment'
import {
  disputeBatch,
  expiredBatch,
  failedBatch,
  paidSessionBatch,
  pendingBatch,
  recordOnly,
  refundBatch,
  type EventBatch,
  type EventRow,
} from './statements'
import { BadSignature, type EventReader, type StripeEvent } from './stripe'

// Stripe's webhook (POST /api/stripe/webhook): the only thing that marks an order paid from Stripe. The
// signature is checked over the raw body before anything is parsed or read; then the event's effect (events.ts)
// is one batch (statements.ts) with the event's row, so a second delivery, or two at once, changes nothing.
// Answers 400 for a body whose signature does not verify, 200 for every verified event whatever it did, and 500
// only when the signing secret is missing or a write failed, so Stripe retries. Logs name an event by its id's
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
  /** VERCEL_ENV is production: only live events act there, and only test events elsewhere. */
  production: boolean
}

/** The webhook's dependencies on this server: the database, the settings, the clock, VERCEL_ENV. */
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
    production: env.VERCEL_ENV === 'production',
  }
}

const named = (id: string) => `…${id.slice(-6)}`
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
  return { handled: outcome as Outcome, number: row?.number === null || row?.number === undefined ? null : Number(row.number) }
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
  return run(paidSessionBatch(rowOf(event), paid, at), deps)
}

/**
 * The id a wrong-mode event is recorded under: its own, prefixed. Two servers on one database (a preview beside
 * production on the same copy, say) may both receive one event; recorded under its own id by the wrong one first,
 * the right one's delivery would be a duplicate and the payment lost. Prefixed, it can never stand in for it,
 * and a second wrong-mode delivery is still a duplicate of its own row.
 */
export const WRONG_MODE_PREFIX = 'wrong-mode:'

/** The event's effect, as one batch, and what it came to. */
async function apply(event: StripeEvent, deps: WebhookDeps): Promise<{ handled: Handled; number: number | null }> {
  const row = rowOf(event)
  if (event.livemode !== deps.production) {
    return run(recordOnly({ ...row, id: `${WRONG_MODE_PREFIX}${row.id}` }, event.livemode ? 'live_outside_production' : 'test_in_production'), deps)
  }
  const effect = effectOf(event)
  switch (effect.kind) {
    case 'pay':
      return fulfilPaidSession(effect.paid, event, deps)
    case 'pending':
      return run(pendingBatch(row, effect, { created: event.created, ownerId: await deps.buildOwnerId() }), deps)
    case 'fail':
      return run(failedBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }), deps)
    case 'expired':
      return run(expiredBatch(row, effect, { ownerId: await deps.buildOwnerId() }), deps)
    case 'refund':
      return run(refundBatch(row, effect), deps)
    case 'dispute':
      return run(disputeBatch(row, effect, { ownerId: await deps.buildOwnerId(), today: todayInStudio(deps.now()) }), deps)
    case 'unmatched':
      return run(recordOnly(row, 'no_order'), deps)
    case 'ignore':
      return run(recordOnly(row, 'ignored'), deps)
  }
}

/**
 * Stripe's POST, from its raw body and Stripe-Signature header. No reader (no STRIPE_WEBHOOK_SECRET): 500 with
 * nothing read. A signature that does not verify (wrong, missing, changed body, older than the SDK's
 * tolerance): 400, nothing written. A verified event: 200, whatever it did (ignored, a duplicate, no order).
 * A write that failed: 500, so Stripe sends it again.
 */
export async function handleWebhook(rawBody: string, signature: string, reader: EventReader | null, deps?: WebhookDeps): Promise<{ status: 200 | 400 | 500 }> {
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
  try {
    const { handled, number } = await apply(event, deps ?? liveWebhookDeps())
    console.log(`${what}: ${handled}${number === null ? '' : `, order #${number}`}`)
    return { status: 200 }
  } catch (error) {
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
