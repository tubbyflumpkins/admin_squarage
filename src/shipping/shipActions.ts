'use server'

import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { NOT_SET_UP as MAIL_NOT_SET_UP } from '@/mail/orderMail'
import { sendRow } from '@/mail/orderMailLive'
import { NOT_NOW, USPS, buyLabel, checkPurchase, checkReleased, releaseUnconfirmed } from './buy'
import { HANDOFF, LABEL_STANDS, MAX_LABEL_BOXES, REFUND_ASKED_WORD, failedBoxNext, reencode, refundEach, refundMeaning, refundRecordOf, restFailedWords, orderMark, plainName, byHandSchema, byPrice, chosenService, decodeLabels, defaultRate, labelAddressProblem, labelsShort, parseShipTo, serviceInForce, trackedStatus, withShippoList, type PriceRow, type StoredLabels } from './labels'
import { productShippingSchema } from './productShipping'
import { getShippingSettings } from '@/settings/queries'
import { database, batch, ensureShippedEmail, liveBuyDeps, sendAfterResponse } from './shipLive'
import { boxInputOf, boxProblems, type BoxText } from './shippingSetup'
import { addByHandBatch, deliverShipment, handOffBatch, refundedInFull, rememberLabels, rememberRefunded, rememberSettled, removeHandShipment, trackShipment, undoDelivered, voidShipment, withOrderStep } from './shipStatements'
import { PURCHASE_MARK_PREFIX, SHIPPO_TIMEOUT_MS, ShippoError, failureClass, getTransaction, listLabelsOf, purchaseMark, quoteLabel, refundLabel, type Transaction } from './shippo'

// The office's shipping actions, on the order page and the Shipping page. Orders section only. Buying a label spends the studio's money:
// the rule is buy.ts (read its table), and these only hand it the real store and Shippo. Never a customer's name, address or email in a log:
// a failure is logged as its class alone.

const id = z.string().min(1).max(255)
const GONE = 'That order is gone.'
const SHIPMENT_GONE = 'That shipment is gone.'
const REFUNDED = 'This order was refunded. No label can be bought.'
/** How long to wait before asking Shippo once more when it answered with no rates. */
const EMPTY_RETRY_MS = 1_500
const NO_PRICES = 'Shippo sent no prices this time. Try again. If it keeps happening, check the address and the boxes.'
const SHIPPO_DOWN = 'Shippo could not be reached. Nothing changed. Try again.'
const boxText = z.object({ length: z.string().max(12), width: z.string().max(12), height: z.string().max(12), weight: z.string().max(12) })

function logFailure(what: string, error: unknown) {
  console.error(`Shipping: ${what}: ${failureClass(error)}`)
}

/**
 * The first thing wrong with the boxes typed, in words, or null. Each box is checked by the box rule, one at a time: how MANY boxes a label takes is the
 * label's own limit (MAX_LABEL_BOXES, in the action's schema), not a product's (a product is set up with at most 10; an order of several products has more).
 */
function boxesProblem(boxes: readonly BoxText[]): string | null {
  for (const [at, box] of boxes.entries()) {
    const problems = boxProblems(boxInputOf(box))
    if (problems !== null) return `Box ${at + 1}: ${problems.box ?? Object.values(problems.fields)[0]}`
    const parsed = productShippingSchema.safeParse({ kind: 'parcel', boxes: [{ lengthIn: Number(box.length), widthIn: Number(box.width), heightIn: Number(box.height), weightLb: Number(box.weight) }] })
    if (!parsed.success) return `Box ${at + 1}: ${parsed.error.issues[0]?.message ?? 'Check this box.'}`
  }
  return null
}

type OrderRow = { delivery: string; paid: boolean; cancelled: boolean; refunded: boolean; customerName: string; shipTo: string | null; shippingService: string | null; checkoutId: string | null }

async function readOrder(orderId: string): Promise<OrderRow | null> {
  const [row] = (
    await database().execute(sql`
      select o.delivery, o.paid_day is not null as paid, o.cancelled_at is not null as cancelled, ${refundedInFull} as refunded, o.customer_name, o.ship_to::text as ship_to, o.shipping_service, o.checkout_id
      from orders o where o.id = ${orderId}`)
  ).rows
  if (row === undefined) return null
  return {
    delivery: String(row.delivery),
    paid: row.paid === true,
    cancelled: row.cancelled === true,
    refunded: row.refunded === true,
    customerName: String(row.customer_name),
    shipTo: row.ship_to === null ? null : String(row.ship_to),
    shippingService: row.shipping_service === null ? null : String(row.shipping_service),
    checkoutId: row.checkout_id === null ? null : String(row.checkout_id),
  }
}

/** A shipment and its order, or null. */
async function readShipment(shipmentId: string) {
  const [row] = (
    await database().execute(sql`
      select s.id, s.order_id, s.status, s.shippo_transaction_id, s.label_url, (s.tracking_number is not null) as tracked
      from shipments s where s.id = ${shipmentId}`)
  ).rows
  return row === undefined ? null : { id: String(row.id), orderId: String(row.order_id), status: String(row.status), transactionId: row.shippo_transaction_id === null ? null : String(row.shippo_transaction_id), labelUrl: row.label_url === null ? null : String(row.label_url), tracked: row.tracked === true }
}

/**
 * THE LABELS OF A SHIPMENT, READ AGAIN FROM SHIPPO (review 2, I2): Shippo's own list of the rate the shipment was bought on, written into the stored
 * labels at once (compare and set on what this press read), whatever the press goes on to do. A purchase whose one read of the other labels failed or
 * came back short is saved with fewer labels than boxes, and each of them was paid for: so nothing that acts on "the labels of this shipment" trusts the
 * record alone. THROWS ShippoError when the list cannot be read: the caller refuses, it never goes on with the shorter list.
 */
async function readLabels(shipment: { id: string; labelUrl: string | null }, stored: StoredLabels): Promise<{ stored: StoredLabels; listed: Transaction[] }> {
  // Whose a listed label is goes by the rate (Shippo's other pieces of a shipment carry no mark). One that carries ANOTHER shipment's mark is that
  // shipment's, whatever the list says: it is never put on this record and never given back from here. The first is this row's own, read by its id
  const listed = (await listLabelsOf(stored.transactionIds[0])).filter((one, at) => at === 0 || !(one.mark.startsWith(PURCHASE_MARK_PREFIX) && one.mark !== purchaseMark(shipment.id)))
  const whole = withShippoList(stored, listed)
  if (whole !== stored) {
    const encoded = reencode(whole)
    if (encoded !== null) await database().execute(rememberLabels(shipment.id, encoded, shipment.labelUrl))
  }
  return { stored: whole, listed }
}

const LIST_UNREAD = "Shippo could not list this shipment's labels."

// ---------------------------------------------------------------------------------------------------------
// Press one: label prices

export type LabelPrices = { rates: PriceRow[]; defaultRateId: string | null; notice: string | null }

const pricesSchema = z.object({ orderId: id, boxes: z.array(boxText).min(1, 'Add at least one box.').max(MAX_LABEL_BOXES, `At most ${MAX_LABEL_BOXES} boxes.`) })

/**
 * "Get label prices": today's rates for the order's address and the boxes as typed. Nothing is bought. The service the customer chose is the default
 * when it is among them; when it is not, the others are shown and the notice says so.
 */
export async function getLabelPrices(input: unknown): Promise<ActionResult<LabelPrices>> {
  try {
    await requireSectionForAction('orders')
    const data = pricesSchema.parse(input)
    const order = await readOrder(data.orderId)
    if (!order) return fail(GONE)
    if (order.refunded) return fail(REFUNDED)
    if (!order.paid || order.cancelled || order.delivery !== 'shipping') return fail(NOT_NOW)
    const problem = boxesProblem(data.boxes)
    if (problem) return fail(problem)
    const shipTo = parseShipTo(order.shipTo)
    const addressProblem = labelAddressProblem(shipTo, order.customerName)
    if (addressProblem || shipTo === null) return fail(addressProblem ?? 'This order has no address.')
    const { shipFrom } = await getShippingSettings()
    if (shipFrom === null) return fail('Set the ship-from address in Settings first.')
    const hasEmail = (shipFrom.email ?? '').trim() !== ''
    let quote
    try {
      const ask = () => quoteLabel(
        {
          from: { name: shipFrom.name, street1: shipFrom.street1, ...(shipFrom.street2 ? { street2: shipFrom.street2 } : {}), city: shipFrom.city, state: shipFrom.state, zip: shipFrom.zip, phone: shipFrom.phone, ...(shipFrom.email ? { email: shipFrom.email } : {}) },
          to: { name: shipTo.name || order.customerName, street1: shipTo.address.line1, ...(shipTo.address.line2 ? { street2: shipTo.address.line2 } : {}), city: shipTo.address.city, state: shipTo.address.state.toUpperCase(), zip: shipTo.address.postal_code },
          parcels: data.boxes.map((box) => ({ lengthIn: Number(box.length), widthIn: Number(box.width), heightIn: Number(box.height), weightLb: Number(box.weight) })),
          mark: orderMark(data.orderId),
        },
        undefined,
      )
      quote = await ask()
      // An answer with no rates is asked for once more, quietly, after a short wait, whatever reason came with it (the same press worked a moment later on
      // Shippo's test account). No list of words decides which reasons pass by themselves: a second ask costs a moment and nothing else
      if (quote.rates.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, EMPTY_RETRY_MS))
        quote = await ask()
      }
    } catch (error) {
      logFailure('label prices', error)
      if (error instanceof ShippoError && error.kind === 'refused') return fail(`Shippo is not set up on this machine.`)
      return fail(error instanceof ShippoError && error.kind === 'rejected' ? 'Shippo could not price that address or those boxes. Check them.' : SHIPPO_DOWN)
    }
    // The cheapest of each service
    const cheapest = new Map<string, (typeof quote.rates)[number]>()
    for (const rate of quote.rates) {
      const key = `${rate.carrier}\u0000${rate.serviceToken}`
      const held = cheapest.get(key)
      if (held === undefined || rate.amountCents < held.amountCents) cheapest.set(key, rate)
    }
    const rates: PriceRow[] = byPrice([...cheapest.values()]).map((rate) => ({ rateId: rate.rateId, carrier: rate.carrier, service: plainName(rate.service), serviceToken: rate.serviceToken, amountCents: rate.amountCents, estimatedDays: rate.estimatedDays, needsEmail: !hasEmail && USPS.test(rate.carrier) }))
    if (rates.length === 0) {
      if (quote.messages.length === 0) return fail(NO_PRICES)
      // Twice empty, with a reason: said without a guess at why (a carrier down and an address it does not serve read the same here), Shippo's own words after it
      return fail(`Shippo sent no prices for that address and those boxes. Shippo said: ${quote.messages.join(' ')}`)
    }
    const offers = order.checkoutId === null ? null : (await database().execute(sql`select c.offers::text as offers from checkouts c where c.id = ${order.checkoutId}`)).rows[0]?.offers
    let stored: unknown = null
    try {
      stored = typeof offers === 'string' ? JSON.parse(offers) : null
    } catch {
      stored = null
    }
    const chosen = chosenService(stored, serviceInForce('shipping', order.shippingService))
    const picked = defaultRate(rates, chosen)
    const notice =
      picked !== null
        ? null
        : chosen !== null
          ? `The service the customer chose (${chosen.label}) is not offered today. Pick another.`
          : 'This order has no carrier service chosen. Pick one.'
    return ok({ rates, defaultRateId: picked?.rateId ?? null, notice })
  } catch (error) {
    return failureOf(error)
  }
}

// ---------------------------------------------------------------------------------------------------------
// Press two: buy

const buySchema = z.object({
  orderId: id,
  rateId: z.string().min(1).max(200),
  expectedCents: z.number().int().min(0).max(99_999_999),
  /** The boxes the prices were asked for: the rate must have been quoted for exactly these */
  boxes: z.array(boxText).min(1).max(MAX_LABEL_BOXES),
  /** How many live shipments the page showed: a second label is only a deliberate one */
  known: z.number().int().min(0).max(100),
  emailCustomer: z.boolean(),
})

/**
 * "Buy label": the rule of buy.ts, with the real store and Shippo. The rate must be this order's, quoted for the address it holds now and the boxes
 * sent (Shippo's own shipment is read and compared), the order must not be refunded in full. The shipped email, if asked, is sent after the response.
 */
export async function buyShippingLabel(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = buySchema.parse(input)
    const order = await readOrder(data.orderId)
    if (!order) return fail(GONE)
    if (order.refunded) return fail(REFUNDED)
    if (!order.paid || order.cancelled || order.delivery !== 'shipping') return fail(NOT_NOW)
    const problem = boxesProblem(data.boxes)
    if (problem) return fail(problem)
    const shipTo = parseShipTo(order.shipTo)
    const addressProblem = labelAddressProblem(shipTo, order.customerName)
    if (addressProblem || shipTo === null) return fail(addressProblem ?? 'This order has no address.')
    const answer = await buyLabel(
      {
        orderId: data.orderId,
        rateId: data.rateId,
        expectedCents: data.expectedCents,
        expected: {
          to: { name: shipTo.name || order.customerName, street1: shipTo.address.line1, street2: shipTo.address.line2 ?? '', city: shipTo.address.city, state: shipTo.address.state.toUpperCase(), zip: shipTo.address.postal_code },
          parcels: data.boxes.map((box) => ({ lengthIn: Number(box.length), widthIn: Number(box.width), heightIn: Number(box.height), weightLb: Number(box.weight) })),
        },
        known: data.known,
        emailCustomer: data.emailCustomer,
        studioEmail: ((await getShippingSettings()).shipFrom?.email ?? '').trim() !== '',
      },
      liveBuyDeps(),
    )
    revalidateOffice()
    if (!answer.ok) return fail(answer.message)
    sendAfterResponse(answer.emailId)
    return ok({ message: 'Label bought.' })
  } catch (error) {
    revalidateOffice()
    return failureOf(error)
  }
}

const byShipment = z.object({ shipmentId: id })

/** "Check again" on a purchase whose answer was lost: asks Shippo for the transaction marked with the row's id. */
export async function checkLabelPurchase(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    // A released attempt (kept as a voided record) is looked for again too: a label that turned up is said loudly
    const released = shipment?.status === 'voided' && decodeLabels(shipment.labelUrl, shipment.transactionId).released !== null
    const answer = released ? await checkReleased(data.shipmentId, liveBuyDeps()) : await checkPurchase(data.shipmentId, liveBuyDeps())
    revalidateOffice()
    if (!answer.ok) return fail(answer.message)
    return ok({ message: answer.outcome === 'found' ? 'Shippo now shows a label for this attempt. Void it to get it refunded.' : 'The label is saved.' })
  } catch (error) {
    revalidateOffice()
    return failureOf(error)
  }
}

/**
 * The owner's "Release", for a row Shippo has no record of (or holds in a state we do not know), 30 minutes or more after it was made, and only after a
 * fresh full read of Shippo. A label that turns out to exist is saved instead.
 */
export async function releaseLabelAttempt(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    const user = await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const answer = await releaseUnconfirmed(data.shipmentId, user.id, liveBuyDeps())
    revalidateOffice()
    if (!answer.ok) return fail(answer.message)
    return ok({ message: answer.outcome === 'released' ? 'Released, and kept as a record. You can get label prices again.' : answer.outcome === 'unchanged' ? 'Nothing changed. This attempt is not waiting any more.' : 'The label was there, and is saved.' })
  } catch (error) {
    revalidateOffice()
    return failureOf(error)
  }
}

// ---------------------------------------------------------------------------------------------------------
// Void, track, deliver

/**
 * The label given back: Shippo is asked for the refund of EVERY label of the shipment, each one's outcome kept. The labels are the ones SHIPPO holds for
 * the shipment's rate, read now (readLabels), never the stored list alone: if that read fails the void is refused and nothing is asked or marked. The
 * shipment is voided only when every label is refunded and none is still being made; until then the row remembers which were (in its stored labels),
 * the customer still sees it, and the card says "1 of 3 labels refunded. Void again to finish." A retry asks only for the rest. A shipment with no
 * Shippo label (by hand, a delivery done) is not voided here: see removeShipment.
 */
export async function voidLabel(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    if (shipment.status === 'buying') return fail('This label is not confirmed yet. Check it first.')
    const recorded = decodeLabels(shipment.labelUrl, shipment.transactionId)
    // A released attempt is voided already; only one whose label turned up in Shippo has anything to give back
    const releasedFound = shipment.status === 'voided' && recorded.released !== null && recorded.found
    // A voided shipment whose label Check refund found still good (a plain SUCCESS: the refund never registered) is asked again, each label by its own state
    const standing = shipment.status === 'voided' && recorded.released === null && recorded.refundWord !== null && refundMeaning(recorded.refundWord) === 'standing'
    if (shipment.status === 'voided' && !releasedFound && !standing) return ok()
    if (recorded.transactionIds.length === 0) return fail('This shipment has no label to void. Use Remove tracking.')
    // The card hides Void label on a delivered row; the server refuses it too (a wrong Mark delivered is undone first)
    if (shipment.status === 'delivered') return fail('This shipment is marked delivered. Undo delivered first.')
    // Shippo's own list of the shipment's labels first: a record saved short would give back one label and call the shipment voided
    let stored: StoredLabels
    let listed: Transaction[]
    try {
      ;({ stored, listed } = await readLabels(shipment, recorded))
    } catch (error) {
      if (!(error instanceof ShippoError)) throw error
      logFailure('void list', error)
      return fail(error.kind === 'refused' ? 'Shippo is not set up on this machine.' : `${LIST_UNREAD} Nothing was voided. Try again.`)
    }
    const ids = stored.transactionIds
    // A label Shippo is still making cannot be given back yet, and the shipment is not voided while one is
    const unfinished = listed.filter((one) => one.state === 'waiting').length
    const total = ids.length + unfinished
    const done = new Set(standing ? [] : stored.refunded)
    const trouble: string[] = []
    // What this press learned of each label, by Shippo's own word (or the word for a refund just accepted), and which labels gave no answer at all
    const learned = new Map<string, string>()
    const unanswered = new Set<string>()
    // The labels whose refund Shippo accepted at THIS press (a refund already under way before it carries the same word, and is not one of these)
    const accepted = new Set<string>()
    let refusedAny = false
    // The file of each label read this press, for the record of a partial void: only the labels that still stand are left to print
    const files = new Map<string, string | null>()
    for (const [at, transactionId] of ids.entries()) {
      if (done.has(transactionId)) continue
      try {
        // A label already given back needs no second request
        const held = await getTransaction(transactionId)
        files.set(transactionId, held.labelUrl)
        learned.set(transactionId, held.word)
        if (held.state === 'refunded') {
          done.add(transactionId)
          continue
        }
        const asked = await refundLabel(transactionId)
        if (asked.kind === 'refused') {
          refusedAny = true
          trouble.push(`${total > 1 ? `Label ${at + 1}: ` : ''}${asked.messages.length > 0 ? asked.messages.join(' ') : 'Shippo refused the refund. The label may have been used.'}`)
        } else {
          done.add(transactionId)
          accepted.add(transactionId)
          learned.set(transactionId, REFUND_ASKED_WORD)
        }
      } catch (error) {
        unanswered.add(transactionId)
        logFailure('void', error)
        const word = error instanceof ShippoError && error.kind === 'malformed' ? error.word : undefined
        const said = word ? `Shippo answered with a word we do not know (${word}). Nothing changed here. Look at it in Shippo.` : SHIPPO_DOWN
        trouble.push(`${total > 1 ? `Label ${at + 1}: ` : ''}${said}`)
      }
    }
    if (unfinished > 0) trouble.push(`Shippo has not finished making ${unfinished === 1 ? 'a label' : `${unfinished} labels`} of this shipment. Void again in a minute.`)
    if (done.size < total) {
      if (!standing && done.size > stored.refunded.length) {
        // A label whose state could not be read this press: every file stays (nothing is dropped on a guess)
        const left = ids.filter((id) => !done.has(id))
        const urls = left.every((id) => files.has(id)) ? left.flatMap((id) => files.get(id) ?? []) : stored.urls
        const remembered = reencode(stored, { transactionIds: ids, refunded: [...done], urls })
        if (remembered !== null) await database().execute(rememberRefunded(shipment.id, remembered, releasedFound))
      }
      if (standing) {
        // A voided shipment asked again that did not finish (re-review 2, S4): what the press learned is written, so the card says what is true now. A
        // label whose refund was accepted is no longer "still good"; one Shippo refused keeps its own word; one that gave no answer keeps the word on
        // record. Without this the card went on offering Void label for a label already asked, and "Void again to finish" could never finish.
        const before = stored.refundWords.length === ids.length ? stored.refundWords : ids.map(() => stored.refundWord ?? '')
        const words = ids.map((id, at) => learned.get(id) ?? before[at])
        const made = refundRecordOf(words)
        // A LABEL STILL BEING MADE (re-review 3, T1) is on no record yet, and with no box count on record nothing but Void label reads Shippo's list
        // again. So while one is, the record keeps the word that says a label still stands (Void label stays on the card, and the server takes the
        // press), and is never called final. The words of each label are still what this press learned
        const { settled, refundWord, refundWords } = unfinished > 0 ? { settled: false, refundWord: recorded.refundWord, refundWords: made.differ ? [...words] : [] } : made
        const remembered = reencode(stored, { transactionIds: ids, refunded: [...new Set([...stored.refunded, ...done])], settled, refundWord, refundWords, ...(accepted.size > 0 ? { askedAt: new Date().toISOString() } : {}) })
        if (remembered !== null && remembered !== shipment.labelUrl) await database().execute(rememberRefunded(shipment.id, remembered, true))
        revalidateOffice()
        // WHAT TO PRESS NEXT IS SAID FROM THE RECORD JUST WRITTEN. Void label is on the card only while a label is still good, so "Void again" is said
        // only then; a label that gave no answer where none is left still good is read again by Check refund. A label still being made says its own
        // "Void again in a minute." (the record above keeps Void label for it). A refusal is Shippo's answer, and is looked at in Shippo
        const stillGood = refundWord !== null && refundMeaning(refundWord) === 'standing'
        const again = unanswered.size > 0 || unfinished > 0
        const next = unanswered.size === 0 ? '' : stillGood ? 'Void again to finish. ' : ''
        const tail = refusedAny && !again ? ' Look at it in Shippo.' : unanswered.size > 0 && !stillGood ? ' Press Check refund to read it again.' : ''
        // Of the labels that needed asking this press: every one Shippo did not already show as given back or as being given back (re-review 3, T2)
        const asked = ids.filter((id) => !done.has(id) || accepted.has(id)).length
        const said = total > 1 && asked > 0 ? `Refund asked for ${accepted.size} of ${asked} labels. ${next}` : ''
        return fail(`${said}${trouble.join(' ')}${tail}`.trim())
      }
      revalidateOffice()
      const said = total > 1 ? `${done.size} of ${total} labels refunded. Void again to finish. ` : ''
      return fail(`${said}${trouble.join(' ')}`.trim())
    }
    if (releasedFound || standing) {
      // The row is voided already: its record alone changes (asked again today, the word that said the label stood is gone)
      const remembered = reencode(stored, { transactionIds: ids, refunded: [...done], askedAt: new Date().toISOString(), refundWord: null, refundWords: [], settled: false })
      if (remembered !== null) await database().execute(rememberRefunded(shipment.id, remembered, true))
    } else {
      // The day the refund was asked goes in the same statement as the void, so it is never missing: the card says "Refund asked <day>", and after 14 days that it is overdue
      await batch(voidShipment(shipment.orderId, shipment.id, reencode(stored, { transactionIds: ids, refunded: [...done], askedAt: new Date().toISOString() })))
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** "Remove tracking" / "Undo delivered": a shipment with no Shippo label (added by hand, or a local delivery or pickup marked done) is set to `voided`, kept as a record (its email record with it), and the order is waiting again. No call to Shippo. */
export async function removeShipment(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return ok()
    if (shipment.status === 'buying') return fail('This label is not confirmed yet. Check it first.')
    if (shipment.transactionId !== null || shipment.labelUrl !== null) return fail('This one has a Shippo label. Void it instead.')
    await batch(removeHandShipment(shipment.orderId, shipment.id))
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** "Refresh tracking": the carrier's word for a label bought through Shippo moves the shipment (on its way, delivered, ...). */
export async function refreshTracking(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    if (shipment.status === 'voided') {
      // "Check refund": Shippo's own word says whether every refund is final; remembered in the stored labels, no column
      let stored = decodeLabels(shipment.labelUrl, shipment.transactionId)
      if (stored.transactionIds.length === 0) return fail('This shipment has no label to check.')
      // A shipment voided with fewer labels on record than boxes is never done being checked: its refund being final says nothing of a label Shippo listed late
      const wasShort = (labelsShort(stored)?.missing ?? 0) > 0
      if (stored.settled && !wasShort) return ok({ message: 'The refund is final.' })
      // Shippo's list is read first, so a label nobody asked a refund for is found and said. When ONLY the list cannot be read (re-review 2, S6) the
      // press still answers, from the labels on record, and says the list could not be read: the record may know the refund is final
      let unread = ''
      const before = stored.transactionIds.length
      if (wasShort) {
        try {
          stored = (await readLabels(shipment, stored)).stored
        } catch (error) {
          if (!(error instanceof ShippoError)) throw error
          logFailure('refund list', error)
          if (error.kind === 'refused') return fail('Shippo is not set up on this machine.')
          unread = ` ${LIST_UNREAD} Try again.`
        }
      }
      // "Final", with what is known of the list this press: unread, still short of the boxes, or whole
      const finalWords = () => {
        const still = labelsShort(stored)
        return unread !== '' ? `The refund is final.${unread}` : still === null || still.missing === 0 ? 'The refund is final.' : `The refund is final. Shippo still lists ${still.read} of ${still.boxes - still.failed} labels.`
      }
      // The record knows the refund is final (a label the list added clears that, so nothing was added): said from the record
      if (stored.settled) return ok({ message: finalWords() })
      let words: string[]
      try {
        words = (await Promise.all(stored.transactionIds.map((one) => getTransaction(one)))).map((one) => one.word)
      } catch (error) {
        logFailure('refund', error)
        // A label the list just added is on record already: "Nothing changed" would not be true of this press
        return fail(stored.transactionIds.length > before ? 'Shippo listed another label, and it is on record now. Its refund could not be read. Press Check refund again.' : SHIPPO_DOWN)
      }
      // Shippo's own words, read for what they mean: only REFUNDED on every label is final; a rejection, a label still good or a word we do not know is never shown as success
      // Among several labels the word kept is the one the owner can act on (pickRefundWord), and each label's own word is kept beside it while they differ
      const { settled: final, refundWord: problem, refundWords: each, differ } = refundRecordOf(words)
      const next = reencode(stored, { settled: final, refundWord: problem, refundWords: each })
      const changed = final ? !stored.settled : problem !== stored.refundWord || each.join('|') !== stored.refundWords.join('|')
      if (next !== null && changed) await database().execute(rememberSettled(shipment.id, next))
      revalidateOffice()
      if (final) return ok({ message: finalWords() })
      if (differ) return ok({ message: `${refundEach(words)}${problem === null ? '' : refundMeaning(problem) === 'standing' ? ' Void it again, or look at it in Shippo.' : ' Look at it in Shippo.'}${unread}` })
      if (problem !== null) return ok({ message: `${refundMeaning(problem) === 'rejected' ? 'Shippo did not refund this label. Look at it in Shippo.' : refundMeaning(problem) === 'standing' ? LABEL_STANDS : `Shippo's word for the refund: ${problem}.`}${unread}` })
      return ok({ message: `Refund asked. Shippo has not settled it yet.${unread}` })
    }
    if (shipment.status === 'buying') return fail('This shipment has no tracking to refresh.')
    if (shipment.transactionId === null) return fail('This one was added by hand. Mark it delivered when it arrives.')
    // Fewer labels on record than boxes: the rest are read from Shippo's list first (and saved); a list that cannot be read is said, and the tracking still goes on
    let labels = ''
    const recorded = decodeLabels(shipment.labelUrl, shipment.transactionId)
    const short = labelsShort(recorded)
    if (short !== null && short.missing > 0) {
      try {
        labels = ` ${shortWords((await readLabels(shipment, recorded)).stored).words}`
      } catch (error) {
        if (!(error instanceof ShippoError)) throw error
        logFailure('labels', error)
        labels = ` Still ${short.read} of ${short.boxes} labels. Shippo could not list them.`
      }
      revalidateOffice()
    }
    let word: string | null
    let at: Date | null
    try {
      const held = await getTransaction(shipment.transactionId)
      word = held.trackingStatus
      at = held.trackingDate
    } catch (error) {
      logFailure('tracking', error)
      return fail(SHIPPO_DOWN)
    }
    const status = trackedStatus(word)
    if (status === null) return ok({ message: `No news from the carrier yet.${labels}` })
    await batch(withOrderStep(shipment.id, trackShipment(shipment.id, status, at)))
    revalidateOffice()
    // A row marked delivered is never moved back by a carrier's word (Undo delivered does that): say what is true, not "On its way."
    if (shipment.status === 'delivered' && status !== 'delivered') return ok({ message: `Marked delivered already.${labels}` })
    return ok({ message: `${status === 'delivered' ? 'Delivered.' : status === 'in_transit' ? 'On its way.' : 'Tracking updated.'}${labels}` })
  } catch (error) {
    return failureOf(error)
  }
}

/** What a read of the labels came to, in words: every label here, or how many there still are. */
function shortWords(stored: StoredLabels): { words: string } {
  const still = labelsShort(stored)
  return { words: still === null ? `All ${stored.transactionIds.length} labels are here now.` : still.missing === 0 ? restFailedWords(still) : `Still ${still.read} of ${still.boxes} labels.` }
}

/**
 * "Read labels again", on a shipment saved with fewer labels than boxes: Shippo's own list of the shipment's rate is read and the labels it holds are
 * written into the record, so each can be printed (and a void gives each back). Nothing is bought, refunded or sent.
 */
export async function readShipmentLabels(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    if (shipment.status === 'buying') return fail('This label is not confirmed yet. Check it first.')
    const stored = decodeLabels(shipment.labelUrl, shipment.transactionId)
    if (stored.transactionIds.length === 0) return fail('This shipment has no Shippo label to read.')
    let read: StoredLabels
    try {
      read = (await readLabels(shipment, stored)).stored
    } catch (error) {
      if (!(error instanceof ShippoError)) throw error
      logFailure('labels', error)
      return fail(error.kind === 'refused' ? 'Shippo is not set up on this machine.' : `${LIST_UNREAD} Nothing changed. Try again.`)
    }
    revalidateOffice()
    const still = labelsShort(read)
    if (still !== null) return fail(still.missing === 0 ? `${restFailedWords(still)} ${failedBoxNext(still)}` : `Shippo lists ${still.read} of ${still.boxes} labels. Try again in a minute, or look in Shippo.`)
    return ok({ message: read === stored ? 'Every label is here.' : shortWords(read).words })
  } catch (error) {
    return failureOf(error)
  }
}

/** "Mark delivered", by hand, on any live shipment. */
export async function markShipmentDelivered(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const rows = (await batch(withOrderStep(data.shipmentId, deliverShipment(data.shipmentId))))[1].rows
    revalidateOffice()
    if (rows.length > 0) return ok()
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    return fail(shipment.status === 'buying' ? 'This label is not confirmed yet. Check it first.' : 'A voided shipment cannot be marked delivered.')
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * "Undo delivered": a wrong press of Mark delivered is taken back, behind the order's lock, with no delivered day. A Shippo label goes back to where the
 * carrier says the parcel is (on its way, returned, failed) when the carrier can be asked and says one of those; otherwise to `shipped`, and Refresh
 * tracking sets the rest. A carrier's "delivered" is not taken here: the press was to undo it, and Refresh tracking may set it again. Tracking added by
 * hand goes back to `shipped` (nothing can be asked of it). Void label shows again. A local delivery or pickup done has its own Undo (removeShipment).
 */
export async function undoShipmentDelivered(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    if (shipment.transactionId === null && !shipment.tracked) return fail('This one has no tracking. Use its own Undo.')
    if (shipment.status !== 'delivered') return fail('This shipment is not marked delivered.')
    let to: 'shipped' | 'in_transit' | 'returned' | 'failure' = 'shipped'
    if (shipment.transactionId !== null) {
      try {
        // Best effort, so the short limit: a slow Shippo holds the press 5 s at most, then the row goes back to shipped
        const said = trackedStatus((await getTransaction(shipment.transactionId, { timeoutMs: SHIPPO_TIMEOUT_MS })).trackingStatus)
        if (said === 'in_transit' || said === 'returned' || said === 'failure') to = said
      } catch (error) {
        // The undo does not wait on the carrier: back to shipped, and Refresh tracking puts it right
        logFailure('tracking', error)
      }
    }
    const answers = await batch(undoDelivered(shipment.orderId, shipment.id, to))
    revalidateOffice()
    return answers[1].rows.length > 0 ? ok() : fail('Nothing changed. Look at the shipment again.')
  } catch (error) {
    return failureOf(error)
  }
}

// ---------------------------------------------------------------------------------------------------------
// By hand, and the two deliveries with no label

/** "Add tracking by hand": a carrier, a number and, if there is one, an https tracking address. A shipment of the whole order, shipped now. */
export async function addTrackingByHand(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byHandSchema.parse(input)
    const order = await readOrder(data.orderId)
    if (!order) return fail(GONE)
    if (order.refunded) return fail('This order was refunded. Tracking cannot be added.')
    if (!order.paid || order.cancelled || order.delivery !== 'shipping') return fail('Tracking can be added to a paid order that ships by carrier.')
    const emailId = data.emailCustomer ? crypto.randomUUID() : null
    const answers = await batch(addByHandBatch({ id: crypto.randomUUID(), orderId: data.orderId, carrier: data.carrier, trackingNumber: data.trackingNumber, trackingUrl: data.trackingUrl === '' ? null : data.trackingUrl, emailId }))
    const [answer] = answers[1].rows
    revalidateOffice()
    if (Number(answer?.added) !== 1) return fail('Tracking with that number is added already, or one was added a moment ago. Look at the shipments first.')
    if (Number(answer?.queued) === 1) sendAfterResponse(emailId)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

const handOffSchema = z.object({ orderId: id })

/**
 * "Mark delivered" / "Mark picked up": a local delivery or a pickup is done. One shipment row with no label, no carrier and no email.
 * No page calls this since the order page's Shipping card was trimmed: a local delivery or a pickup has no card, and is handed over on
 * its Status row (the order's step). The rows it made before are still shown, with their Undo delivered (removeShipment).
 */
export async function markHandedOff(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = handOffSchema.parse(input)
    const order = await readOrder(data.orderId)
    if (!order) return fail(GONE)
    if (order.delivery !== 'local_delivery' && order.delivery !== 'pickup') return fail('Only a local delivery or a pickup is marked this way.')
    // Behind the order's row lock: of two presses at once the second finds the first's row. The insert's answer is the batch's second
    const answers = await batch(handOffBatch({ id: crypto.randomUUID(), orderId: data.orderId, delivery: order.delivery, service: HANDOFF[order.delivery].service }))
    const rows = answers[1].rows
    revalidateOffice()
    if (rows.length > 0) return ok()
    return fail(order.paid && !order.cancelled ? 'That is marked already.' : 'This order is not paid, or is cancelled.')
  } catch (error) {
    return failureOf(error)
  }
}

// ---------------------------------------------------------------------------------------------------------
// The shipped email

/** "Send now" on a shipment's email: the row is queued if it has none, then sent at once by the one guarded sender. Never for a voided or unconfirmed shipment. */
export async function sendShippedNow(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = byShipment.parse(input)
    const shipment = await readShipment(data.shipmentId)
    if (!shipment) return fail(SHIPMENT_GONE)
    if (shipment.status === 'voided') return fail('A voided label has no email to send.')
    if (shipment.status === 'buying') return fail('This label is not confirmed yet. Check it first.')
    const emailId = await ensureShippedEmail(shipment.id)
    revalidateOffice()
    if (emailId === null) return fail('This order has no email address.')
    const outcome = await sendRow(emailId)
    revalidateOffice()
    switch (outcome.kind) {
      case 'off':
        return fail(MAIL_NOT_SET_UP)
      case 'taken':
        return fail('That email is sent or being sent already.')
      case 'held':
        return ok({ message: 'Held: this machine does not mail that address. It sends in production.' })
      case 'not_sent':
        return fail(outcome.reason)
      case 'failed':
        return fail(`It did not send. ${outcome.reason}`)
      case 'sent':
        return ok({ message: 'Sent.' })
    }
  } catch (error) {
    return failureOf(error)
  }
}

