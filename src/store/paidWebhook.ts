import { sql } from 'drizzle-orm'
import { postgresCodeOf } from '@/lib/action'
import { database } from '@/orders/write'
import type { EventBatch, EventRow } from '@/payments/statements'
import type { StripeEvent } from '@/payments/stripe'
import type { Outcome } from '@/payments/payment'
import { checkoutRowOf, readStatement } from './checkoutRowParse'
import { fulfilCheckoutEvent as fulfil, type CheckoutRead, type CheckoutReader, type CheckoutWebhookDeps } from './paidFulfil'
import { CHANGED } from './paidStatements'

export type { CheckoutRead, CheckoutReader }

// The real reader and error test for paidFulfil.ts (the glue): this file is the server's, with the database.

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

/** The event's glue with the real error test: the guard's code (CHANGED) as Postgres answers it. */
export function fulfilCheckoutEvent(event: StripeEvent, checkoutId: string, deps: Omit<CheckoutWebhookDeps, 'isChanged' | 'readCheckout'> & { readCheckout?: CheckoutReader }, run: (batch: EventBatch) => Promise<{ handled: Outcome | 'duplicate'; number: number | null }>, record: EventRow) {
  return fulfil(event, checkoutId, { ...deps, readCheckout: deps.readCheckout ?? liveReadCheckout, isChanged: (error) => postgresCodeOf(error) === CHANGED }, run, record)
}
