import { randomUUID } from 'node:crypto'
import { dayOfInstant, todayInStudio } from '@/kit/days'
import { dueDayFor } from '@/orders/rules'
import { recordOnly, type EventBatch, type EventRow } from '@/payments/statements'
import type { StripeEvent } from '@/payments/stripe'
import type { Outcome } from '@/payments/payment'
import type { CheckoutRow } from './checkoutRowParse'
import { checkoutEffectOf, checkPaid, orderRecordOf } from './paidCheckout'
import { checkoutExpiredBatch, paidCheckoutBatch, unknownCheckoutBatch, unreadablePaymentBatch, unusableCheckoutBatch } from './paidStatements'

// What the webhook does with an event that names a website checkout (`metadata.checkout_id`). The pure parts are
// paidCheckout.ts (what the event says, the checks, the order's fields), the SQL is paidStatements.ts; this is
// the glue: read the row, work the checks out from it, and send the batch, reading the row again when the batch's
// guard says it changed in between. No database and no server-only import here, so a browser spec can drive it
// against the tests' database with its own reader and sender (paidWebhook.ts binds the real ones).

/** A checkout's row as the webhook reads it, with the project it minted; or why there is none. */
export type CheckoutRead = { row: CheckoutRow; projectId: string | null } | 'none' | 'unreadable'
export type CheckoutReader = (checkoutId: string) => Promise<CheckoutRead>

/** How many times a paid session is checked again against a row that changed under it. */
const ATTEMPTS = 3

export type CheckoutWebhookDeps = {
  buildOwnerId: () => Promise<string | null>
  leadTimeDays: () => Promise<number>
  now: () => Date
  readCheckout: CheckoutReader
  /** Whether a failed write is the guard's (the row changed since it was read): the code `22P02`. */
  isChanged: (error: unknown) => boolean
}

type Ran = { handled: Outcome | 'duplicate'; number: number | null }

/**
 * A session event naming `checkoutId`. Paid: the order, checked against the row, in one batch (paidCheckoutBatch).
 * Money that arrived is never dropped and never left without a record the owner sees:
 * - a checkout that does not exist: recorded `no_checkout`, with a task;
 * - a row that cannot be used (unreadable, no order id, no lines, or a link's: the links task replaces that
 *   seam below): recorded `unreadable_checkout`, with a task;
 * - a session whose core cannot be read: recorded `unreadable`, with a task.
 * All three answer 200: a retry would find the same thing. Only what a retry can fix (the database or the batch
 * failing) throws. Expired: the row ends if it is the current session's and its time is up. Unpaid or async-failed
 * (a website cart excludes bank debit): recorded `ignored`, nothing else.
 */
export async function fulfilCheckoutEvent(event: StripeEvent, checkoutId: string, deps: CheckoutWebhookDeps, run: (batch: EventBatch) => Promise<Ran>, record: EventRow): Promise<Ran> {
  const effect = checkoutEffectOf(event)
  if (effect.kind === 'ignored' || effect.kind === 'not_paid') return run(recordOnly(record, 'ignored'))
  if (effect.kind === 'expired') return run(checkoutExpiredBatch(record, { checkoutId, sessionId: effect.sessionId }))

  const [ownerId, leadDays] = await Promise.all([deps.buildOwnerId(), deps.leadTimeDays()])
  const paidDay = dayOfInstant(new Date(event.created * 1000))
  const at = { created: event.created, paidDay, dueDay: dueDayFor(paidDay, leadDays), ownerId, today: todayInStudio(deps.now()) }
  if (effect.kind === 'unreadable_paid') return run(unreadablePaymentBatch(record, checkoutId, effect.reference, at))

  const { facts } = effect
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const found = await deps.readCheckout(checkoutId)
    let batch: EventBatch
    if (found === 'none') {
      batch = unknownCheckoutBatch(record, checkoutId, facts.paymentIntentId, at)
    } else if (found === 'unreadable' || found.row.orderId === null || found.row.lines.length === 0 || found.row.kind !== 'cart') {
      // SEAM (task A5, a custom link's checkout): a paid `link` row is recorded with a task until the links task makes its order here
      batch = unusableCheckoutBatch(record, checkoutId, facts.paymentIntentId, at)
    } else {
      const { row } = found
      const flags = checkPaid(row, facts)
      const ids = { projectId: found.projectId ?? randomUUID(), lineIds: row.lines.map(() => randomUUID()), emailId: randomUUID() }
      batch = paidCheckoutBatch(record, { row, marker: row.marker }, facts, flags, orderRecordOf(row, facts, flags), at, ids)
    }
    try {
      return await run(batch)
    } catch (error) {
      if (!deps.isChanged(error)) throw error
    }
  }
  throw new Error('The checkout kept changing while its payment was recorded.')
}
