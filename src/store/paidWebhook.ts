import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { dayOfInstant, todayInStudio } from '@/kit/days'
import { postgresCodeOf } from '@/lib/action'
import { dueDayFor } from '@/orders/rules'
import { database } from '@/orders/write'
import { recordOnly, type EventBatch, type EventRow } from '@/payments/statements'
import type { StripeEvent } from '@/payments/stripe'
import type { Outcome } from '@/payments/payment'
import { checkoutRowOf, readStatement, type CheckoutRow } from './checkoutRows'
import { checkoutEffectOf, checkPaid, orderRecordOf } from './paidCheckout'
import { CHANGED, checkoutExpiredBatch, paidCheckoutBatch, unknownCheckoutBatch } from './paidStatements'

// What the webhook does with an event that names a website checkout (`metadata.checkout_id`). The pure parts are
// paidCheckout.ts (what the event says, the checks, the order's fields), the SQL is paidStatements.ts; this is
// the glue: read the row, work the checks out from it, and send the batch, reading the row again when the batch's
// guard says it changed in between. Logs say nothing but what the webhook already says: an event's last six
// characters, its type, the outcome and the order's number.

/** A checkout's row as the webhook reads it, with the project it minted; or why there is none. */
export type CheckoutRead = { row: CheckoutRow; projectId: string | null } | 'none' | 'unreadable'
export type CheckoutReader = (checkoutId: string) => Promise<CheckoutRead>

/** The row as this server's database holds it (two reads: the row's own, and the project id the row mints). */
export const liveReadCheckout: CheckoutReader = async (checkoutId) => {
  const store = database()
  const [found, project] = await Promise.all([store.execute(readStatement(checkoutId)), store.execute(sql`select c.project_id from checkouts c where c.id = ${checkoutId}`)])
  const [one] = found.rows
  if (one === undefined) return 'none'
  const row = checkoutRowOf(one)
  if (row === null) return 'unreadable'
  const projectId = (project.rows[0] as { project_id?: unknown } | undefined)?.project_id
  return { row, projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null }
}

/** How many times a paid session is checked again against a row that changed under it. */
const ATTEMPTS = 3

export type CheckoutWebhookDeps = {
  buildOwnerId: () => Promise<string | null>
  leadTimeDays: () => Promise<number>
  now: () => Date
  readCheckout?: CheckoutReader
}

type Ran = { handled: Outcome | 'duplicate'; number: number | null }

/**
 * A session event naming `checkoutId`. Paid: the order, checked against the row, in one batch (paidCheckoutBatch);
 * a checkout that does not exist: recorded, with a task; a row of a kind this code does not make orders from, or
 * one it cannot read, throws (the webhook answers 500 and Stripe sends the event again: nothing is recorded, and
 * the money is not guessed at). Expired: the row ends if it is the current session's and its time is up. Unpaid,
 * async-failed or unreadable: recorded `ignored`, nothing else.
 */
export async function fulfilCheckoutEvent(event: StripeEvent, checkoutId: string, deps: CheckoutWebhookDeps, run: (batch: EventBatch) => Promise<Ran>, record: EventRow): Promise<Ran> {
  const effect = checkoutEffectOf(event)
  if (effect.kind === 'unreadable' || effect.kind === 'not_paid') return run(recordOnly(record, 'ignored'))
  if (effect.kind === 'expired') return run(checkoutExpiredBatch(record, { checkoutId, sessionId: effect.sessionId }))

  const { facts } = effect
  const read = deps.readCheckout ?? liveReadCheckout
  const [ownerId, leadDays] = await Promise.all([deps.buildOwnerId(), deps.leadTimeDays()])
  const paidDay = dayOfInstant(new Date(event.created * 1000))
  const at = { created: event.created, paidDay, dueDay: dueDayFor(paidDay, leadDays), ownerId, today: todayInStudio(deps.now()) }

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const found = await read(checkoutId)
    if (found === 'unreadable') throw new Error('The checkout row could not be read.')
    let batch: EventBatch
    if (found === 'none') {
      batch = unknownCheckoutBatch(record, checkoutId, facts.paymentIntentId, at)
    } else {
      const { row } = found
      if (row.kind !== 'cart' || row.orderId === null) throw new Error('A checkout of another kind was paid.')
      const flags = checkPaid(row, facts)
      const ids = { projectId: found.projectId ?? randomUUID(), lineIds: row.lines.map(() => randomUUID()), emailId: randomUUID() }
      batch = paidCheckoutBatch(record, { row, marker: row.marker }, facts, flags, orderRecordOf(row, facts, flags), at, ids)
    }
    try {
      return await run(batch)
    } catch (error) {
      if (postgresCodeOf(error) !== CHANGED) throw error
    }
  }
  throw new Error('The checkout kept changing while its payment was recorded.')
}
