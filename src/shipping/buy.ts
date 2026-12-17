import { ShippoError, type Found, type LabelRate, type Purchase, type Transaction } from './shippo'
import { encodeLabels } from './labels'

// THE BUY RULE: a label that was paid for is never lost and never bought twice. Pure of the database and of Shippo
// (both are handed in), so every test stands them in and the rule is read here, in one place.
//
// The states of a shipment's row while a label is bought:
//
//   (none) --begin--> buying --Shippo: bought----------> shipped        (the row holds what Shippo charged and every label)
//                       |  \--Shippo: failed (its words)-> (row gone)      (nothing was bought)
//                       |  \--Shippo: still making it----> buying          (its transaction id kept; "Check again" finishes it)
//                       |  \--no answer (time out, drop, 5xx, an answer that is not a transaction)-> buying
//                       |       "Check again" asks Shippo for the transaction marked with this row's id:
//                       |         found, made ------------------> shipped
//                       |         found, failed ----------------> (row gone, Shippo's words)
//                       |         found, still making ----------> buying
//                       |         the whole list read, none, the row older than UNSETTLED_MS -> (row gone)
//                       |         the list cannot be read, or the row is younger ----------> buying
//
// `begin` writes the row before Shippo is called, in a batch behind the order's lock that fails if the order already
// has a `buying` row (two presses, two tabs, two users: one row). The purchase is marked (`metadata`) with the row's
// id so it can be found again. A row is released only on Shippo's plain word, never on a guess.

export const BUSY = 'A label was bought, or is being bought, for this order a moment ago. Look at its shipments first.'
export const NOT_SET_UP = 'Shippo is not set up on this machine.'
export const NO_ANSWER = 'We could not confirm this label. Check again.'
export const PRICE_CHANGED = 'The price changed. Get label prices again.'
export const NOT_NOW = 'This order cannot get a label now. It must be paid, not cancelled, and a carrier delivery.'
export const NOT_SAVED = 'The label was bought but did not save here. Check again.'
export const NOT_FOUND_YET = 'Shippo has no record of it yet. Wait a minute, then check again.'

/** A row younger than this is never released on "not found": a purchase that took long may still be landing at Shippo. */
export const UNSETTLED_MS = 2 * 60 * 1000

export type Row = { id: string; orderId: string; carrier: string | null; service: string | null; shippoTransactionId: string | null; createdAt: Date }

/** What the rule needs of the database. Each answers whether it changed a row. */
export interface BuyStore {
  /** The buying row, if the order took its turn: `busy` (another press holds it), `ineligible` (the order cannot get a label now) */
  begin(input: { id: string; orderId: string; carrier: string; service: string }): Promise<'began' | 'busy' | 'ineligible'>
  /** Row gone: nothing was bought */
  release(id: string): Promise<void>
  /** Shippo holds an unfinished purchase: remember its transaction */
  keepPending(id: string, transactionId: string): Promise<void>
  /** The row completed, and the shipped email row queued when `emailId` is given; the email row's id when one was queued, null when not. Throws when the database cannot be written. */
  complete(done: Completion): Promise<{ done: boolean; emailId: string | null }>
  load(id: string): Promise<Row | null>
}

export type Completion = {
  id: string
  carrier: string | null
  service: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  labelUrl: string | null
  transactionId: string
  costCents: number | null
  emailId: string | null
}

/** What the rule needs of Shippo (shippo.ts' functions, handed in). */
export interface BuyShippo {
  /** Throws `refused` when the key guard says no */
  ready(): void
  rate(rateId: string): Promise<LabelRate>
  purchase(input: { rateId: string; shipmentId: string; parcelCount: number }): Promise<Purchase>
  find(shipmentId: string, since: Date): Promise<Found>
  transaction(id: string): Promise<Transaction>
}

export type BuyDeps = { store: BuyStore; shippo: BuyShippo; newId: () => string; now: () => Date }

/** The answer to a press: the shipment's id and the email row to send, or the words to show. `unsettled` marks a row left `buying`. */
export type BuyAnswer = { ok: true; shipmentId: string; emailId: string | null } | { ok: false; message: string; shipmentId?: string; unsettled?: boolean }

const wordsOf = (messages: readonly string[], fallback: string) => (messages.length > 0 ? messages.join(' ') : fallback)

/** The completion of a row from what Shippo made: the first transaction is the shipment's, every label is kept. */
export function completionOf(id: string, transactions: readonly Transaction[], fallbackCostCents: number | null, emailId: string | null): Completion {
  const made = transactions.filter((one) => one.state === 'success')
  const [first] = made
  const urls = made.flatMap((one) => (one.labelUrl === null ? [] : [one.labelUrl]))
  return {
    id,
    carrier: first.carrier,
    service: first.service,
    trackingNumber: first.trackingNumber,
    trackingUrl: first.trackingUrl,
    labelUrl: encodeLabels(urls, made.map((one) => one.id)),
    transactionId: first.id,
    // One rate pays for the shipment, whatever its number of boxes: its amount is on every transaction of it
    costCents: first.amountCents ?? fallbackCostCents,
    emailId,
  }
}

/** Saves a purchase that was made. Never throws: a database that fails here leaves the row `buying`, and "Check again" completes it. */
async function save(deps: BuyDeps, done: Completion): Promise<BuyAnswer> {
  try {
    const saved = await deps.store.complete(done)
    return { ok: true, shipmentId: done.id, emailId: saved.emailId }
  } catch {
    return { ok: false, message: NOT_SAVED, shipmentId: done.id, unsettled: true }
  }
}

/**
 * The second press: buy the label for a rate. Nothing is bought until the price Shippo holds now equals the price the person saw.
 */
export async function buyLabel(input: { orderId: string; rateId: string; expectedCents: number; parcelCount: number; emailCustomer: boolean }, deps: BuyDeps): Promise<BuyAnswer> {
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP }
  }
  let rate: LabelRate
  try {
    rate = await deps.shippo.rate(input.rateId)
  } catch (error) {
    const gone = error instanceof ShippoError && error.kind === 'rejected'
    return { ok: false, message: gone ? 'That price is no longer there. Get label prices again.' : 'Shippo could not be asked. Nothing was bought. Try again.' }
  }
  if (rate.amountCents !== input.expectedCents) return { ok: false, message: PRICE_CHANGED }

  const id = deps.newId()
  let began: 'began' | 'busy' | 'ineligible'
  try {
    began = await deps.store.begin({ id, orderId: input.orderId, carrier: rate.carrier, service: rate.service })
  } catch {
    return { ok: false, message: 'That did not save. Nothing was bought. Try again.' }
  }
  if (began === 'busy') return { ok: false, message: BUSY }
  if (began === 'ineligible') return { ok: false, message: NOT_NOW }

  const emailId = input.emailCustomer ? deps.newId() : null
  let purchase: Purchase
  try {
    purchase = await deps.shippo.purchase({ rateId: input.rateId, shipmentId: id, parcelCount: input.parcelCount })
  } catch {
    // No answer: the purchase may have been made. The row stays; "Check again" asks Shippo
    return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
  }
  switch (purchase.kind) {
    case 'bought':
      return save(deps, completionOf(id, purchase.transactions, rate.amountCents, emailId))
    case 'failed':
      try {
        await deps.store.release(id)
      } catch {
        return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
      }
      return { ok: false, message: wordsOf(purchase.messages, 'Shippo did not make the label.') }
    case 'pending':
      if (purchase.transactionId !== null) await deps.store.keepPending(id, purchase.transactionId).catch(() => {})
      return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
  }
}

/**
 * "Check again" on a row that is still `buying`: asks Shippo what became of the purchase and settles the row only on Shippo's plain word.
 * (A completed row has nothing to check: `ok` with no email.) The shipped email is not queued here: the press that bought it is gone, and the row
 * shows "Email not sent" with Send now.
 */
export async function checkPurchase(shipmentId: string, deps: BuyDeps): Promise<BuyAnswer> {
  const row = await deps.store.load(shipmentId).catch(() => null)
  if (row === null) return { ok: true, shipmentId, emailId: null }
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP, shipmentId, unsettled: true }
  }
  let transactions: Transaction[]
  try {
    if (row.shippoTransactionId !== null) {
      transactions = [await deps.shippo.transaction(row.shippoTransactionId)]
    } else {
      const found = await deps.shippo.find(row.id, row.createdAt)
      if (found.kind === 'absent') {
        if (deps.now().getTime() - row.createdAt.getTime() < UNSETTLED_MS) return { ok: false, message: NOT_FOUND_YET, shipmentId, unsettled: true }
        await deps.store.release(row.id)
        return { ok: false, message: 'Shippo has no label for that press. Nothing was bought. You can get label prices again.' }
      }
      transactions = found.transactions
    }
  } catch {
    return { ok: false, message: NO_ANSWER, shipmentId, unsettled: true }
  }
  const [first] = transactions
  if (first.state === 'success') return save(deps, completionOf(row.id, transactions, null, null))
  if (first.state === 'failed') {
    await deps.store.release(row.id).catch(() => {})
    return { ok: false, message: wordsOf(first.messages, 'Shippo did not make the label.') }
  }
  // Still being made, given back already, or a word we do not know: it is not ours to release
  return { ok: false, message: 'Shippo has not finished this label. Check again in a minute.', shipmentId, unsettled: true }
}
