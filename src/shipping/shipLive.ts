import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { after } from 'next/server'
import { db } from '@/db'
import { sendRow } from '@/mail/orderMailLive'
import type { BuyDeps, BuyShippo, BuyStore, Row } from './buy'
import { addressIs, beginBuying, buyable, completeBought, keepPending, keepReleased, queueShippedEmail, recordFound, releaseBuying, withOrderStep } from './shipStatements'
import { findPurchase, getRate, getShipment, getTransactionWithSiblings, guardedKey, listRateTransactions, purchaseLabel } from './shippo'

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
    // Not taken: the order cannot get a label now, another press holds the turn (or made a shipment a moment ago), or the page showed other live shipments than there are
    const [facts] = (
      await database().execute(sql`
        select (${buyable}) as eligible,
          exists (select 1 from shipments s where s.order_id = o.id and s.status = 'buying') as buying,
          (select count(*) from shipments s where s.order_id = o.id and s.status not in ('voided', 'buying'))::int as live,
          (${addressIs(input.to)}) as same_address
        from orders o where o.id = ${input.orderId}`)
    ).rows
    if (facts === undefined || facts.eligible !== true) return 'ineligible'
    if (facts.buying === true) return 'busy'
    if (facts.same_address !== true) return 'changed'
    return Number(facts.live) !== input.known ? 'stale' : 'busy'
  },
  async release(id) {
    await database().execute(releaseBuying(id))
  },
  async keepReleased(id, transactionId, labelUrl) {
    return (await database().execute(keepReleased(id, transactionId, labelUrl))).rows.length > 0
  },
  async recordFound(id, labelUrl, transactionId, facts) {
    return (await database().execute(recordFound(id, labelUrl, transactionId, facts))).rows.length > 0
  },
  async loadReleased(id) {
    const [row] = (await database().execute(sql`select s.id, s.order_id, s.carrier, s.service, s.shippo_transaction_id, s.created_at, s.label_url from shipments s where s.id = ${id} and s.status = 'voided' and s.label_url like '%"released"%'`)).rows
    return row === undefined ? null : rowOf(row)
  },
  async keepPending(id, transactionId) {
    await database().execute(keepPending(id, transactionId))
  },
  async complete(done) {
    // The label is bought, so the order is shipped: its step follows in the same transaction (the write's answer stays at index 1)
    const [answer] = (await batch(withOrderStep(done.id, completeBought(done))))[1].rows
    return { done: Number(answer?.done) === 1, emailId: Number(answer?.queued) === 1 ? done.emailId : null }
  },
  async queueEmail(shipmentId, emailId) {
    const [row] = (await database().execute(queueShippedEmail(emailId, shipmentId))).rows
    return row === undefined ? null : String(row.id)
  },
  async load(id): Promise<Row | null> {
    const [row] = (
      await database().execute(sql`select s.id, s.order_id, s.carrier, s.service, s.shippo_transaction_id, s.created_at, s.label_url from shipments s where s.id = ${id} and s.status = 'buying'`)
    ).rows
    return row === undefined ? null : rowOf(row)
  },
}

function rowOf(row: Record<string, unknown>): Row {
  const at = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at))
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
  return { id: String(row.id), orderId: String(row.order_id), carrier: text(row.carrier), service: text(row.service), shippoTransactionId: text(row.shippo_transaction_id), createdAt: at, labelUrl: text(row.label_url) }
}

export const liveShippo: BuyShippo = {
  ready: () => void guardedKey(),
  rate: (rateId) => getRate(rateId),
  shipment: (id) => getShipment(id),
  rateTransactions: (rateId) => listRateTransactions(rateId),
  purchase: (input) => purchaseLabel(input),
  find: (shipmentId, since) => findPurchase(shipmentId, since),
  transaction: (id) => getTransactionWithSiblings(id),
  async rateInfo(rateId) {
    const rate = await getRate(rateId)
    const parcelCount = rate.shipmentId === null ? null : await getShipment(rate.shipmentId).then((one) => one.parcels.length, () => null)
    return { amountCents: rate.amountCents, parcelCount }
  },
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
