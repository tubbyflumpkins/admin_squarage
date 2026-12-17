import type { ExpectedTo } from './shipStatements'
import { ShippoError, labelStands, type Found, type LabelRate, type Purchase, type ShippoShipment, type Transaction } from './shippo'
import { RELEASE_AFTER_MS, decodeLabels, encodeLabels, reencode, orderMark, plainName, shipmentDifference, type ExpectedShipment } from './labels'

// THE BUY RULE: a label that was paid for is never lost and never bought twice. Pure of the database and of Shippo
// (both are handed in), so every test stands them in and the rule is read here, in one place.
//
// Before a row is written, the rate is tied to THIS order as it is now: Shippo's own shipment for the rate must carry this order's mark, the address
// the order holds now and the parcels the press says (so a rate from another order, or quoted before an address or the boxes changed, buys nothing), the
// price must be the price shown, the order must not be refunded in full, the page must have shown the live shipments the order has (a second label
// is only a deliberate one), and the rate must have no transaction at Shippo yet.
//
// The states of a shipment's row while a label is bought:
//
//   (none) --begin--> buying --Shippo: bought----------> shipped        (what Shippo charged, every label, the boxes)
//                       |  \--Shippo: failed (its words, 400 401 403 404 422 429 and an ERROR transaction)-> (row gone)
//                       |  \--Shippo: still making it----> buying        (its transaction id kept)
//                       |  \--no answer (time out, drop, 5xx, 408, 409, an answer that is not a transaction)-> buying
//                       |       "Check again" asks Shippo for the transaction marked with this row's id (or by its id; an id Shippo answers 404 for
//                       |       is looked for by the mark instead):
//                       |         found, made ------------------> shipped (every label of the rate, the cost, the boxes)
//                       |         found, given back already ----> voided  (a record that money went and came back)
//                       |         found, failed ----------------> (row gone, Shippo's words)
//                       |         found, still making ----------> buying
//                       |         found, a state we do not know -> buying (said with Shippo's word)
//                       |         not found, list read to its end -> buying (NEVER released by a check)
//                       |         list unreadable --------------> buying
//                       |       the owner's "Release" press, only from RELEASE_AFTER_MS on, and only after a fresh full read says not found
//                       |       (or the state is unknown): -> (row gone)
//
// `begin` writes the row before Shippo is called, in a batch behind the order's lock that fails if the order already has a `buying` row. The purchase is
// marked (`metadata`) with the row's id so it can be found again. Nothing releases a row on a clock alone: a purchase may still land at Shippo long after
// our request gave up, and a release lets the office buy another label for the order.

export const BUSY = 'A label was bought, or is being bought, for this order a moment ago. Look at its shipments first.'
export const NOT_SET_UP = 'Shippo is not set up on this machine.'
export const NO_ANSWER = 'We could not confirm this label. Check again.'
export const PRICE_CHANGED = 'The price changed. Get label prices again.'
export const NOT_NOW = 'This order cannot get a label now. It must be paid, not cancelled, not refunded, and a carrier delivery.'
export const NOT_SAVED = 'The label was bought but did not save here. Check again.'
export const CHANGED = 'The address or boxes changed. Get label prices again.'
export const ADDRESS_CHANGED = 'The address changed. Get label prices again.'
export const BOXES_CHANGED = 'The boxes changed. Get label prices again.'
export const USPS_NEEDS_EMAIL = "USPS needs the studio's email. Add it in Settings, Ships from."
export const WRONG_ORDER = 'These prices were asked for another order. Get label prices again.'
export const STALE = 'This order already has a label. Reload the page.'
export const ALREADY_USED = 'This price was already used. Check again or get new prices.'
/** The rate's only transactions are ones Shippo refused: nothing was made, so there is nothing to check. A rate is bought once, so new prices it is. */
export const REFUSED_BEFORE = 'Shippo refused this price before. Get label prices again.'
export const NOT_FOUND_YET = 'Shippo has no record of this label yet. Check again later.'
export const NOT_FOUND_OLD = 'Shippo has no record of this label. You can release it.'
export const TOO_YOUNG = 'This can be released only 30 minutes after it was tried.'

export { RELEASE_AFTER_MS }

export type Row = { id: string; orderId: string; carrier: string | null; service: string | null; shippoTransactionId: string | null; createdAt: Date; /** The stored labels (a released attempt keeps its mark here) */ labelUrl?: string | null }

/** What the rule needs of the database. */
export interface BuyStore {
  /** The buying row, if the order took its turn: `busy` (another press holds it), `ineligible` (the order cannot get a label now), `stale` (it has other live shipments than the page showed), `changed` (its address is no longer the one the rate was compared with) */
  begin(input: { id: string; orderId: string; carrier: string; service: string; known: number; to: ExpectedTo }): Promise<'began' | 'busy' | 'ineligible' | 'stale' | 'changed'>
  /** Row gone: Shippo said it made nothing */
  release(id: string): Promise<void>
  /** The owner's release: the row is KEPT as a voided record carrying this mark; true only when this call changed the row */
  keepReleased(id: string, transactionId: string | null, labelUrl: string): Promise<boolean>
  /** A released attempt (voided, marked released), or null */
  loadReleased(id: string): Promise<Row | null>
  /** A label turned up for a released attempt: write its labels into the stored labels */
  recordFound(id: string, labelUrl: string, transactionId: string, facts: { costCents: number | null; carrier: string | null; service: string | null; trackingNumber: string | null; trackingUrl: string | null }): Promise<boolean>
  /** Shippo holds an unfinished purchase: remember its transaction */
  keepPending(id: string, transactionId: string): Promise<void>
  /** The row completed, and the shipped email row queued when `emailId` is given; the email row's id when one was queued, null when not. Throws when the database cannot be written. */
  complete(done: Completion): Promise<{ done: boolean; emailId: string | null }>
  /** The shipped email row for a shipment that was completed by someone else first: its id when queued, null when not */
  queueEmail(shipmentId: string, emailId: string): Promise<string | null>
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
  voided?: boolean
}

/** What the rule needs of Shippo (shippo.ts' functions, handed in). */
export interface BuyShippo {
  /** Throws `refused` when the key guard says no */
  ready(): void
  rate(rateId: string): Promise<LabelRate>
  /** Shippo's own shipment of a rate: its mark, address and parcels */
  shipment(shipmentId: string): Promise<ShippoShipment>
  /** Every transaction of the rate, in any state */
  rateTransactions(rateId: string): Promise<Transaction[]>
  purchase(input: { rateId: string; shipmentId: string; parcelCount: number }): Promise<Purchase>
  find(shipmentId: string, since: Date): Promise<Found>
  /** The transaction and every other label of its rate */
  transaction(id: string): Promise<Transaction[]>
  /** A rate's price and its shipment's number of parcels, for a purchase found again: parcels null when it cannot be read */
  rateInfo(rateId: string): Promise<{ amountCents: number; parcelCount: number | null }>
}

export type BuyDeps = { store: BuyStore; shippo: BuyShippo; newId: () => string; now: () => Date }

/** The answer to a press: the shipment's id and the email row to send, or the words to show. `unsettled` marks a row left `buying`. */
export type BuyAnswer =
  | { ok: true; shipmentId: string; emailId: string | null; outcome: 'saved' | 'released' | 'found' | 'unchanged' }
  | { ok: false; message: string; shipmentId?: string; unsettled?: boolean }

/** A carrier Shippo names USPS. */
export const USPS = /usps/i

/** What Shippo says when a carrier account is not switched on: matched on its own sentence ("not yet registered", "Activate Account"), for any carrier. */
const NOT_SWITCHED_ON = /not (yet )?registered|activate account/i

/** The studio's own line first when Shippo's refusal is a carrier that is not switched on, then Shippo's sentence. */
export function refusalWords(carrier: string, messages: readonly string[]): string {
  const theirs = wordsOf(messages, 'Shippo did not make the label.')
  return NOT_SWITCHED_ON.test(messages.join(' ')) ? `${plainName(carrier)} is not switched on in Shippo yet. Switch it on in Shippo's carrier settings, or pick another service.\n${theirs}` : theirs
}

const wordsOf = (messages: readonly string[], fallback: string) => (messages.length > 0 ? messages.join(' ') : fallback)

/**
 * The completion of a row from what Shippo made: the first transaction is the shipment's, every label is kept, with the number of boxes when known. A
 * label given back already (`voided`) completes the row as a record of money that went and came back.
 */
export function completionOf(id: string, transactions: readonly Transaction[], fallbackCostCents: number | null, emailId: string | null, boxes: number | null = null, voided = false): Completion {
  const made = voided ? [...transactions] : transactions.filter(labelStands)
  const [first] = made
  const urls = made.flatMap((one) => (one.labelUrl === null ? [] : [one.labelUrl]))
  return {
    id,
    carrier: first.carrier === null ? null : plainName(first.carrier),
    service: first.service === null ? null : plainName(first.service),
    trackingNumber: first.trackingNumber,
    trackingUrl: first.trackingUrl,
    labelUrl: encodeLabels(urls, made.map((one) => one.id), boxes, voided ? made.map((one) => one.id) : []),
    transactionId: first.id,
    // One rate pays for the shipment, whatever its number of boxes: its amount is on every transaction of it
    costCents: first.amountCents ?? fallbackCostCents,
    emailId: voided ? null : emailId,
    ...(voided ? { voided: true } : {}),
  }
}

/**
 * Saves a purchase that was made. Never throws: a database that fails here leaves the row `buying`, and "Check again" completes it. A row a concurrent
 * Check again completed first still gets the email this press ticked.
 */
async function save(deps: BuyDeps, done: Completion, outcome: 'saved' = 'saved'): Promise<BuyAnswer> {
  try {
    const saved = await deps.store.complete(done)
    let emailId = saved.emailId
    if (!saved.done && done.emailId !== null) emailId = await deps.store.queueEmail(done.id, done.emailId).catch(() => null)
    return { ok: true, shipmentId: done.id, emailId, outcome }
  } catch {
    return { ok: false, message: NOT_SAVED, shipmentId: done.id, unsettled: true }
  }
}

/** What the press says it is buying, and for whom: the order's mark, the address it holds now, the boxes typed, and how many live shipments the page showed. */
export type BuyInput = {
  orderId: string
  rateId: string
  expectedCents: number
  expected: Pick<ExpectedShipment, 'to' | 'parcels'>
  known: number
  emailCustomer: boolean
  /** The studio's own email is set in Settings (USPS refuses a label without one): the server decides, not only the screen */
  studioEmail: boolean
}

/**
 * The second press: buy the label for a rate. Nothing is written or bought until the rate is this order's, as it is now, at the price shown.
 */
export async function buyLabel(input: BuyInput, deps: BuyDeps): Promise<BuyAnswer> {
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP }
  }
  const asked = 'Shippo could not be asked. Nothing was bought. Try again.'
  let rate: LabelRate
  let held: ShippoShipment
  try {
    rate = await deps.shippo.rate(input.rateId)
    if (rate.amountCents !== input.expectedCents) return { ok: false, message: PRICE_CHANGED }
    if (!input.studioEmail && USPS.test(rate.carrier)) return { ok: false, message: USPS_NEEDS_EMAIL }
    if (rate.shipmentId === null) return { ok: false, message: CHANGED }
    held = await deps.shippo.shipment(rate.shipmentId)
  } catch (error) {
    const gone = error instanceof ShippoError && error.kind === 'rejected'
    return { ok: false, message: gone ? 'That price is no longer there. Get label prices again.' : asked }
  }
  const difference = shipmentDifference(held, { mark: orderMark(input.orderId), to: input.expected.to, parcels: input.expected.parcels })
  if (difference !== null) return { ok: false, message: difference === 'order' ? WRONG_ORDER : difference === 'address' ? ADDRESS_CHANGED : BOXES_CHANGED }
  try {
    const used = await deps.shippo.rateTransactions(input.rateId)
    if (used.length > 0) return { ok: false, message: used.every((one) => one.state === 'failed') ? REFUSED_BEFORE : ALREADY_USED }
  } catch {
    return { ok: false, message: asked }
  }

  const id = deps.newId()
  let began: 'began' | 'busy' | 'ineligible' | 'stale' | 'changed'
  try {
    began = await deps.store.begin({ id, orderId: input.orderId, carrier: plainName(rate.carrier), service: plainName(rate.service), known: input.known, to: input.expected.to })
  } catch {
    return { ok: false, message: 'That did not save. Nothing was bought. Try again.' }
  }
  if (began === 'busy') return { ok: false, message: BUSY }
  if (began === 'ineligible') return { ok: false, message: NOT_NOW }
  if (began === 'stale') return { ok: false, message: STALE }
  if (began === 'changed') return { ok: false, message: ADDRESS_CHANGED }

  const emailId = input.emailCustomer ? deps.newId() : null
  // The number of boxes is Shippo's, from the shipment it holds, never the browser's
  const boxes = held.parcels.length
  let purchase: Purchase
  try {
    purchase = await deps.shippo.purchase({ rateId: input.rateId, shipmentId: id, parcelCount: boxes })
  } catch {
    // No answer: the purchase may have been made. The row stays; "Check again" asks Shippo
    return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
  }
  switch (purchase.kind) {
    case 'bought':
      return save(deps, completionOf(id, purchase.transactions, rate.amountCents, emailId, boxes))
    case 'failed':
      try {
        await deps.store.release(id)
      } catch {
        return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
      }
      return { ok: false, message: refusalWords(rate.carrier, purchase.messages) }
    case 'pending':
      if (purchase.transactionId !== null) await deps.store.keepPending(id, purchase.transactionId).catch(() => {})
      return { ok: false, message: NO_ANSWER, shipmentId: id, unsettled: true }
  }
}

/** What Shippo says of a row's purchase, as far as it can be read. Throws when it cannot be. */
type Seen = { kind: 'absent' } | { kind: 'found'; transactions: Transaction[] }

async function look(row: Row, deps: BuyDeps): Promise<Seen> {
  if (row.shippoTransactionId !== null) {
    try {
      return { kind: 'found', transactions: await deps.shippo.transaction(row.shippoTransactionId) }
    } catch (error) {
      // Shippo says it has no such transaction (a 404: one it dropped unfinished, or an id kept under another key). The row must not be stuck on an
      // id that can never be read: it is looked for by its mark, as a row with no id is. Any other failure is unclear, and stays a failure
      if (!(error instanceof ShippoError && error.kind === 'rejected' && error.status === 404)) throw error
    }
  }
  const found = await deps.shippo.find(row.id, row.createdAt)
  return found.kind === 'absent' ? { kind: 'absent' } : { kind: 'found', transactions: found.transactions }
}

/** What found transactions mean for the row. */
function readingOf(transactions: readonly Transaction[]): 'made' | 'refunded' | 'failed' | 'waiting' | 'unknown' {
  if (transactions.some(labelStands)) return 'made'
  if (transactions.some((one) => one.state === 'waiting')) return 'waiting'
  if (transactions.length > 0 && transactions.every((one) => one.state === 'refunded')) return 'refunded'
  if (transactions.some((one) => one.state === 'failed')) return 'failed'
  return 'unknown'
}

/** The completion of a found purchase: its cost from the transaction or else from the rate, the number of boxes from the rate's shipment. */
async function completeFound(row: Row, transactions: Transaction[], deps: BuyDeps, voided: boolean): Promise<BuyAnswer> {
  const [first] = transactions
  const info = first.rateId === null ? null : await deps.shippo.rateInfo(first.rateId).catch(() => null)
  return save(deps, completionOf(row.id, transactions, info?.amountCents ?? null, null, info?.parcelCount ?? null, voided))
}

/**
 * "Check again" on a row that is still `buying`: asks Shippo what became of the purchase. It settles the row only on a transaction Shippo shows (made, given
 * back, failed); a purchase it cannot find is NEVER released here, however old: see releaseUnconfirmed. The shipped email is not queued here (the press that
 * ticked the box is gone): the shipment shows "Email not sent" with Send now.
 */
export async function checkPurchase(shipmentId: string, deps: BuyDeps): Promise<BuyAnswer> {
  const row = await deps.store.load(shipmentId).catch(() => null)
  if (row === null) return { ok: true, shipmentId, emailId: null, outcome: 'saved' }
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP, shipmentId, unsettled: true }
  }
  let seen: Seen
  try {
    seen = await look(row, deps)
  } catch {
    return { ok: false, message: NO_ANSWER, shipmentId, unsettled: true }
  }
  if (seen.kind === 'absent') {
    const old = deps.now().getTime() - row.createdAt.getTime() >= RELEASE_AFTER_MS
    return { ok: false, message: old ? NOT_FOUND_OLD : NOT_FOUND_YET, shipmentId, unsettled: true }
  }
  const reading = readingOf(seen.transactions)
  if (reading === 'made') return completeFound(row, seen.transactions, deps, false)
  if (reading === 'refunded') return completeFound(row, seen.transactions, deps, true)
  if (reading === 'failed') {
    const failed = seen.transactions.find((one) => one.state === 'failed')!
    await deps.store.release(row.id).catch(() => {})
    return { ok: false, message: wordsOf(failed.messages, 'Shippo did not make the label.') }
  }
  if (reading === 'waiting') return { ok: false, message: 'Shippo has not finished this label. Check again in a minute.', shipmentId, unsettled: true }
  const word = seen.transactions[0]?.word || 'unknown'
  return { ok: false, message: `Shippo holds this label in a state we do not know (${word}). Check it in Shippo, then release.`, shipmentId, unsettled: true }
}

/**
 * The owner's "Release": only from RELEASE_AFTER_MS after the row was made, and only after a FRESH full read of Shippo: a transaction found is settled as
 * Check again settles it (made, given back), one still being made refuses, a failed one (Shippo made nothing) deletes the row. One in a state we do not
 * know, or none at all, KEEPS the row as a voided record of the attempt ("Released attempt", who and when, Shippo's word, its transaction id if any): a label
 * that turns up later can still be found and voided from it. A list that cannot be read never releases.
 */
export async function releaseUnconfirmed(shipmentId: string, by: string, deps: BuyDeps): Promise<BuyAnswer> {
  const row = await deps.store.load(shipmentId).catch(() => null)
  // A row that is not buying any more (released already, completed, gone): nothing changes, and the words say so
  if (row === null) return { ok: true, shipmentId, emailId: null, outcome: 'unchanged' }
  if (deps.now().getTime() - row.createdAt.getTime() < RELEASE_AFTER_MS) return { ok: false, message: TOO_YOUNG, shipmentId, unsettled: true }
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP, shipmentId, unsettled: true }
  }
  let seen: Seen
  try {
    seen = await look(row, deps)
  } catch {
    return { ok: false, message: NO_ANSWER, shipmentId, unsettled: true }
  }
  let transactionId = row.shippoTransactionId
  let word: string | undefined
  if (seen.kind === 'found') {
    const reading = readingOf(seen.transactions)
    if (reading === 'made') return completeFound(row, seen.transactions, deps, false)
    if (reading === 'refunded') return completeFound(row, seen.transactions, deps, true)
    if (reading === 'waiting') return { ok: false, message: 'Shippo has not finished this label. Check again in a minute.', shipmentId, unsettled: true }
    if (reading === 'failed') {
      try {
        await deps.store.release(row.id)
      } catch {
        return { ok: false, message: NO_ANSWER, shipmentId, unsettled: true }
      }
      return { ok: true, shipmentId, emailId: null, outcome: 'released' }
    }
    transactionId = seen.transactions[0]?.id ?? transactionId
    word = seen.transactions[0]?.word || undefined
  }
  const mark = encodeLabels([], transactionId === null ? [] : [transactionId], null, [], false, { at: deps.now().toISOString(), by, ...(word ? { word } : {}) })!
  let kept: boolean
  try {
    kept = await deps.store.keepReleased(row.id, transactionId, mark)
  } catch {
    return { ok: false, message: NO_ANSWER, shipmentId, unsettled: true }
  }
  // Released only when this press's own statement changed the row
  if (!kept) return { ok: false, message: 'This attempt changed while you looked. Look at the shipments again.', shipmentId, unsettled: true }
  return { ok: true, shipmentId, emailId: null, outcome: 'released' }
}

/**
 * "Check again" on a released attempt: asks Shippo for the attempt's transaction by its mark (or id). A label now there is written into the stored labels (the
 * row stays voided and the customer never sees it) and said loudly, so the office can void it, which refunds it.
 */
export async function checkReleased(shipmentId: string, deps: BuyDeps): Promise<BuyAnswer> {
  const row = await deps.store.loadReleased(shipmentId).catch(() => null)
  if (row === null) return { ok: true, shipmentId, emailId: null, outcome: 'saved' }
  try {
    deps.shippo.ready()
  } catch {
    return { ok: false, message: NOT_SET_UP, shipmentId }
  }
  let seen: Seen
  try {
    seen = await look(row, deps)
  } catch {
    return { ok: false, message: NO_ANSWER, shipmentId }
  }
  if (seen.kind === 'absent') return { ok: false, message: 'Shippo still has no record of this attempt.', shipmentId }
  const made = seen.transactions.filter(labelStands)
  if (made.length === 0) return { ok: false, message: 'Shippo has a record of this attempt but no label that can be used.', shipmentId }
  const stored = decodeLabels(row.labelUrl ?? null, row.shippoTransactionId)
  const labelUrl = reencode(stored, { urls: made.flatMap((one) => (one.labelUrl === null ? [] : [one.labelUrl])), transactionIds: made.map((one) => one.id), found: true })!
  try {
    // Its cost, carrier, service and tracking, like any recovered label: the amount from the transaction, else from the rate
    const info = made[0].rateId === null ? null : await deps.shippo.rateInfo(made[0].rateId).catch(() => null)
    await deps.store.recordFound(row.id, labelUrl, made[0].id, {
      costCents: made[0].amountCents ?? info?.amountCents ?? null,
      carrier: made[0].carrier === null ? null : plainName(made[0].carrier),
      service: made[0].service === null ? null : plainName(made[0].service),
      trackingNumber: made[0].trackingNumber,
      trackingUrl: made[0].trackingUrl,
    })
  } catch {
    return { ok: false, message: NOT_SAVED, shipmentId }
  }
  return { ok: true, shipmentId, emailId: null, outcome: 'found' }
}
