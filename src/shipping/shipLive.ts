import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { after } from 'next/server'
import { db } from '@/db'
import { sendRow } from '@/mail/orderMailLive'
import type { BuyDeps, BuyShippo, BuyStore, Row } from './buy'
import { beginBuying, completeBought, keepPending, queueShippedEmail, releaseBuying } from './shipStatements'
import { findPurchase, getRate, getTransaction, guardedKey, purchaseLabel } from './shippo'

// The buy rule as this server runs it: the real database and Shippo behind buy.ts. The database writes are the
// statements of shipStatements.ts, a batch where they must not race. Not a 'use server' file.

type Answered = { rows: Record<string, unknown>[] }

export function database() {
  if (!db) throw new Error('No database: the shipment cannot be saved.')
  return db
}

/** One batch, one transaction. */
export async function batch(statements: readonly [SQL, ...SQL[]]): Promise<Answered[]> {
  const store = database()
  const [first, ...rest] = statements
  return (await store.batch([store.execute(first), ...rest.map((statement) => store.execute(statement))])) as Answered[]
}

export const liveBuyStore: BuyStore = {
  async begin(input) {
    const answers = await batch(beginBuying(input))
    if (answers[1].rows.length > 0) return 'began'
    // Not taken: another press holds the turn (or made a shipment a moment ago), or the order cannot get a label now
    const [eligible] = (
      await database().execute(sql`select 1 as yes from orders o where o.id = ${input.orderId} and o.paid_day is not null and o.cancelled_at is null and o.delivery = 'shipping'`)
    ).rows
    return eligible === undefined ? 'ineligible' : 'busy'
  },
  async release(id) {
    await database().execute(releaseBuying(id))
  },
  async keepPending(id, transactionId) {
    await database().execute(keepPending(id, transactionId))
  },
  async complete(done) {
    const [answer] = (await database().execute(completeBought(done))).rows
    return { done: Number(answer?.done) === 1, emailId: Number(answer?.queued) === 1 ? done.emailId : null }
  },
  async load(id): Promise<Row | null> {
    const [row] = (
      await database().execute(sql`select s.id, s.order_id, s.carrier, s.service, s.shippo_transaction_id, s.created_at from shipments s where s.id = ${id} and s.status = 'buying'`)
    ).rows
    if (row === undefined) return null
    const at = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at))
    return { id: String(row.id), orderId: String(row.order_id), carrier: row.carrier === null ? null : String(row.carrier), service: row.service === null ? null : String(row.service), shippoTransactionId: row.shippo_transaction_id === null ? null : String(row.shippo_transaction_id), createdAt: at }
  },
}

export const liveShippo: BuyShippo = {
  ready: () => void guardedKey(),
  rate: (rateId) => getRate(rateId),
  purchase: (input) => purchaseLabel(input),
  find: (shipmentId, since) => findPurchase(shipmentId, since),
  transaction: (id) => getTransaction(id),
}

export function liveBuyDeps(): BuyDeps {
  return { store: liveBuyStore, shippo: liveShippo, newId: () => crypto.randomUUID(), now: () => new Date() }
}

/** Sends the shipped email row after the response, by the one guarded sender. Never rejects, never says why: the row says. */
export function sendAfterResponse(emailId: string | null): void {
  if (emailId === null) return
  try {
    after(async () => {
      try {
        await sendRow(emailId)
      } catch {
        // The row records what became of it; a failure here is only the Emails tab's to show
      }
    })
  } catch {
    // Outside a request (a script): the row waits for Send now
  }
}

/** The shipped email row of a shipment: queued now if it has none, and its id; null when none can be (no address on the order, a voided or unsettled shipment). */
export async function ensureShippedEmail(shipmentId: string): Promise<string | null> {
  const queued = (await database().execute(queueShippedEmail(crypto.randomUUID(), shipmentId))).rows[0]
  if (queued !== undefined) return String(queued.id)
  const [existing] = (await database().execute(sql`select id from order_emails where shipment_id = ${shipmentId} and kind = 'shipped' limit 1`)).rows
  return existing === undefined ? null : String(existing.id)
}
