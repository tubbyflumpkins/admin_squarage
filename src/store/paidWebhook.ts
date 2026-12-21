import { sql, type SQL } from 'drizzle-orm'
import { postgresCodeOf } from '@/lib/action'
import { revalidateOffice } from '@/lib/revalidate'
import { database } from '@/orders/write'
import type { EventBatch, EventRow } from '@/payments/statements'
import type { StripeEvent } from '@/payments/stripe'
import type { Outcome } from '@/payments/payment'
import { checkoutPayments, promotionCodes } from '@/payments/stripe'
import { checkoutRowOf, leftOfLinkStatement, openCheckoutOf, openOfLinkStatement, readStatement } from './checkoutRowParse'
import { liveLinkStore } from './linkRead'
import { fulfilCheckoutEvent as fulfil, type CheckoutRead, type CheckoutReader, type CheckoutWebhookDeps, type CodeWebhook, type LinkWebhook } from './paidFulfil'
import { CHANGED, looseOwnerTask } from './paidStatements'

export type { CheckoutRead, CheckoutReader, CodeWebhook, LinkWebhook }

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

/** A link's world on this server: labs' rows, the sessions of the link's other open checkouts, and Stripe's expiry. */
export function liveLinkWebhook(): LinkWebhook {
  const store = liveLinkStore()
  return {
    rows: store.rows,
    openSessions: async (token, exceptId) => {
      const answer = await database().execute(openOfLinkStatement(token))
      return answer.rows.flatMap((found) => {
        const row = openCheckoutOf(found)
        return row !== null && row.id !== exceptId && row.sessionId !== null ? [row.sessionId] : []
      })
    },
    leftSessions: async (token, exceptId) => {
      const answer = await database().execute(leftOfLinkStatement(token, exceptId))
      return answer.rows.flatMap((found) => (typeof found.stripe_session_id === 'string' && found.stripe_session_id !== '' ? [found.stripe_session_id] : []))
    },
    expireSession: async (sessionId) => {
      const payments = checkoutPayments()
      if (payments === null) throw new Error('Stripe is not connected.')
      await payments.expireSession(sessionId)
    },
  }
}

/** The number of the order with this id, or null (a paid event recorded already asks, to send a confirmation still waiting). */
export async function liveOrderNumber(orderId: string): Promise<number | null> {
  const answer = await database().execute(sql`select o.number from orders o where o.id = ${orderId} limit 1`)
  const number = (answer.rows[0] as { number?: unknown } | undefined)?.number
  return number === null || number === undefined ? null : Number(number)
}

/** Statements as one batch, which the driver sends as one transaction. */
async function sendTogether(statements: SQL[]): Promise<void> {
  const store = database()
  const [first, ...rest] = statements
  await store.batch([store.execute(first), ...rest.map((statement) => store.execute(statement))])
}

/**
 * The owner's task for a code left on, written once: its two statements (looseOwnerTask: the title's lock, then the
 * insert if absent) go as ONE transaction, and the office's pages are refreshed whatever the write's promise does
 * (when its answer is lost it may have committed all the same), as every other write of the webhook is.
 */
export async function raiseLooseTask(title: string, at: Parameters<CodeWebhook['raiseTask']>[1], send: (statements: SQL[]) => Promise<void> = sendTogether, refresh: () => void = revalidateOffice): Promise<void> {
  try {
    await send(looseOwnerTask(title, at))
  } finally {
    refresh()
  }
}

/** The welcome codes on this server: a subscriber's row found by the promotion code's id, and Stripe's switch. */
export function liveCodeWebhook(): CodeWebhook {
  return {
    // At most one row: the unique index of migration 0007
    ownCode: async (promotionCodeId) => {
      const answer = await database().execute(sql`select s.discount_code from email_subscribers s where s.stripe_promotion_code_id = ${promotionCodeId} limit 1`)
      const [row] = answer.rows as { discount_code?: unknown }[]
      return row === undefined ? null : { code: typeof row.discount_code === 'string' ? row.discount_code : null }
    },
    switchOff: async (promotionCodeId) => {
      const codes = promotionCodes()
      if (codes === null) throw new Error('Stripe is not connected.')
      const answer = await codes.deactivatePromotionCode(promotionCodeId)
      if (answer.kind !== 'off') throw new Error('Stripe did not switch the code off.')
    },
    raiseTask: (title, at) => raiseLooseTask(title, at),
  }
}

/** The event's glue with the real error test: the guard's code (CHANGED) as Postgres answers it. */
export function fulfilCheckoutEvent(event: StripeEvent, checkoutId: string, deps: Omit<CheckoutWebhookDeps, 'isChanged' | 'readCheckout'> & { readCheckout?: CheckoutReader }, run: (batch: EventBatch) => Promise<{ handled: Outcome | 'duplicate'; number: number | null }>, record: EventRow) {
  return fulfil(event, checkoutId, { ...deps, readCheckout: deps.readCheckout ?? liveReadCheckout, orderNumber: deps.orderNumber ?? liveOrderNumber, links: deps.links ?? liveLinkWebhook(), codes: deps.codes ?? liveCodeWebhook(), isChanged: (error) => postgresCodeOf(error) === CHANGED }, run, record)
}
