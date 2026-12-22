import { z } from 'zod'
import type { Delivery } from '@/orders/order'
import type { Box } from './productShipping'

// The rules of shipping an order, pure and client-safe (no database, no Shippo, no React): the words a shipment's
// status holds, which of them count as shipped, the address a label goes to, the service a customer paid for,
// what a stored label is, and what a carrier's tracking word means here. The statements (shipStatements.ts), the
// buy rule (buy.ts), the cards and the Shipping page read these, so what a person is told is what the server decides.

// ---------------------------------------------------------------------------------------------------------
// A shipment's status (shipments.status has no check: these are the words this app writes)

/** `buying`: a label is being bought, or was and the answer was lost (never shown to a customer). `shipped`: a label was bought, or tracking added by hand. `voided`: the label was given back. */
export const SHIPMENT_STATUSES = ['buying', 'shipped', 'in_transit', 'delivered', 'returned', 'failure', 'voided'] as const
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number]

export const BUYING = 'buying'
export const VOIDED = 'voided'
export const DELIVERED = 'delivered'

/** A shipment that counts: not being bought, not given back. */
export const isLive = (status: string): boolean => status !== BUYING && status !== VOIDED

/** The shipments a customer may be told of, and that decide an order's state: the live ones. */
export const customerVisible = <T extends { status: string }>(shipments: readonly T[]): T[] => shipments.filter((one) => isLive(one.status))

export const STATUS_WORDS: Record<ShipmentStatus, string> = {
  buying: 'Not confirmed',
  shipped: 'Shipped',
  in_transit: 'On its way',
  delivered: 'Delivered',
  returned: 'Returned',
  failure: 'Delivery failed',
  voided: 'Voided',
}

/** The words for a status, whatever it holds (a carrier's own word is shown as it is). */
export const statusWord = (status: string): string => (STATUS_WORDS as Record<string, string>)[status] ?? status

/** What a carrier's tracking word (Shippo's `tracking_status.status`) does to a live shipment: the status it moves to, or null for no change. */
export function trackedStatus(word: string | null): ShipmentStatus | null {
  switch (word) {
    case 'TRANSIT':
      return 'in_transit'
    case 'DELIVERED':
      return DELIVERED
    case 'RETURNED':
      return 'returned'
    case 'FAILURE':
      return 'failure'
    case 'PRE_TRANSIT':
      return 'shipped'
    default:
      return null
  }
}

/** A carrier's or service's name as a person reads it: UPS writes `2nd Day Air®`; the mark is dropped (the checkout's offers do the same). */
export const plainName = (name: string): string => name.replace(/[®™℠]/g, '').replace(/\s+/g, ' ').trim()

/**
 * Where an order stands as far as its shipments say, for the office's lists and the order page: `delivered` when there is at least one live shipment and
 * every one arrived (a delivered time, or the status), `shipped` when there is a live shipment, else null. The customer's status call says the same
 * (orderStateOf, src/store/orderStatus.ts), which also reads the order's money; a test holds the two equal.
 */
export type ShipState = 'shipped' | 'delivered'
export function shipStateOf(shipments: readonly { status: string; deliveredAt: Date | null }[]): ShipState | null {
  const live = customerVisible(shipments)
  if (live.length === 0) return null
  return live.every((one) => one.deliveredAt !== null || one.status === DELIVERED) ? 'delivered' : 'shipped'
}

// ---------------------------------------------------------------------------------------------------------
// The address a label goes to

/** `orders.ship_to` as this task reads it: the name and the address as data; the phone is not read (it never goes to Shippo). `changedAt` is set when the office changed the address after payment. */
const shipToSchema = z.object({
  name: z.string().trim().default(''),
  address: z.object({
    line1: z.string().trim().min(1),
    line2: z.string().trim().optional(),
    city: z.string().trim().min(1),
    state: z.string().trim().min(1),
    postal_code: z.string().trim().min(1),
    country: z.string().trim().optional(),
  }),
  changedAt: z.string().optional(),
})
export type StoredShipTo = z.infer<typeof shipToSchema>

/** The stored address (JSON, or the parsed value), or null when it is not a street address with a city, state and ZIP. */
export function parseShipTo(stored: unknown): StoredShipTo | null {
  let value = stored
  if (typeof stored === 'string') {
    try {
      value = JSON.parse(stored)
    } catch {
      return null
    }
  }
  const found = shipToSchema.safeParse(value)
  return found.success ? found.data : null
}

/** What a label needs of an address: the carriers take a US two-letter state and a 5 or 9 digit ZIP, and the country, when the address names one, is the US. Said in words, or null. */
export function labelAddressProblem(to: StoredShipTo | null, customerName: string): string | null {
  if (to === null) return 'This order has no address as data. Use Edit on the Customer card, then try again.'
  if ((to.name || customerName).trim() === '') return 'A label needs a name. Use Edit on the Customer card.'
  if (!/^[A-Za-z]{2}$/.test(to.address.state)) return 'A label needs the two-letter state. Use Edit on the Customer card.'
  if (!/^\d{5}(-\d{4})?$/.test(to.address.postal_code)) return 'A label needs a 5 digit ZIP. Use Edit on the Customer card.'
  // Every label goes out as a US address (shippo.ts sends `country: 'US'`): an address that says another country must not be priced or bought as a US one
  const country = (to.address.country ?? '').trim().toUpperCase()
  if (country !== '' && country !== 'US') return 'A label needs a US address. Use Edit on the Customer card.'
  return null
}

/** The address as the card's change form edits it. */
export const addressFormSchema = z.object({
  name: z.string({ error: 'Write a name.' }).trim().min(1, 'Write a name.').max(100, 'Keep the name under 100 characters.'),
  line1: z.string({ error: 'Write the street.' }).trim().min(1, 'Write the street.').max(100, 'Keep the street under 100 characters.'),
  line2: z.string().trim().max(100, 'Keep line 2 under 100 characters.'),
  city: z.string({ error: 'Write the city.' }).trim().min(1, 'Write the city.').max(60, 'Keep the city under 60 characters.'),
  state: z.string({ error: 'Write the two-letter state.' }).trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Write the two-letter state.'),
  postalCode: z.string({ error: 'Write a 5 digit ZIP.' }).trim().regex(/^\d{5}(-\d{4})?$/, 'Write a 5 digit ZIP.'),
})
export type AddressForm = z.infer<typeof addressFormSchema>

/** The address as one text for `orders.address`: the street lines, then "City, ST 90012" (the same shape the paid order writes). */
export function addressTextOf(form: Pick<AddressForm, 'line1' | 'line2' | 'city' | 'state' | 'postalCode'>): string {
  return [form.line1, form.line2, `${form.city}, ${form.state} ${form.postalCode}`].map((part) => part.trim()).filter(Boolean).join('\n')
}

// ---------------------------------------------------------------------------------------------------------
// What the customer chose and paid for

/** The studio's own delivery as a service is named (priceShipping.ts' LOCAL_DELIVERY_LABEL: a test holds the two equal; that file carries the ZIP table, which a screen must not import). */
export const LOCAL_DELIVERY_LABEL = 'Local delivery'

/** Whether a service name means the studio's own delivery. */
const isLocalService = (service: string): boolean => service.trim() === LOCAL_DELIVERY_LABEL

/**
 * The delivery service the order is in now, or null. A website order's `shipping_service` is the service the customer picked; an order edited to
 * another delivery after payment no longer has it as current: a carrier's service is current only for a shipping order, and the studio's own
 * delivery only for a local one.
 */
export function serviceInForce(delivery: Delivery, service: string | null): string | null {
  if (service === null || service.trim() === '') return null
  if (delivery === 'pickup') return null
  if (delivery === 'local_delivery') return isLocalService(service) ? service : null
  return isLocalService(service) ? null : service
}

/** What a stored offer says of the customer's choice: the carrier and the service's token, for finding the same service among today's rates. */
export type ChosenService = { label: string; carrier: string; serviceToken: string }

const offersSchema = z.object({ options: z.array(z.object({ label: z.string(), carrier: z.string().optional(), serviceToken: z.string().optional() }).passthrough()), selectedId: z.string().nullable().optional() }).passthrough()

/**
 * The carrier offer the customer chose: among the checkout's stored offers, the one whose label is the order's `shipping_service`, and that names
 * a carrier and a service token. Null when there is none (a local delivery, freight, a link's fixed price, an order typed in by hand).
 */
export function chosenService(offers: unknown, shippingService: string | null): ChosenService | null {
  if (shippingService === null) return null
  const parsed = offersSchema.safeParse(offers)
  if (!parsed.success) return null
  const offer = parsed.data.options.find((one) => one.label === shippingService && one.carrier && one.serviceToken)
  return offer ? { label: offer.label, carrier: offer.carrier!, serviceToken: offer.serviceToken! } : null
}

/** A rate as the screen shows it. */
export type PriceRow = { rateId: string; carrier: string; service: string; serviceToken: string; amountCents: number; estimatedDays: number | null; /** A USPS service while the studio has no email in Settings: shown, but cannot be chosen */ needsEmail?: boolean }

/** The row among today's rates that is the customer's service (same carrier and service token), or null. */
export function defaultRate<T extends { carrier: string; serviceToken: string }>(rates: readonly T[], chosen: ChosenService | null): T | null {
  if (chosen === null) return null
  return rates.find((rate) => rate.carrier === chosen.carrier && rate.serviceToken === chosen.serviceToken) ?? null
}

/** Today's rates, cheapest first (ties keep Shippo's order). */
export function byPrice<T extends { amountCents: number }>(rates: readonly T[]): T[] {
  return rates.map((rate, at) => ({ rate, at })).sort((a, b) => a.rate.amountCents - b.rate.amountCents || a.at - b.at).map(({ rate }) => rate)
}

// ---------------------------------------------------------------------------------------------------------
// A stored label (shipments.label_url is one text: no column holds a list)

/**
 * One label is its address alone. A shipment of several boxes (or one whose labels are partly refunded) is JSON in the same column:
 * `{ "labels": [...], "transactions": [...], "boxes": 3, "refunded": [...] }`: every transaction so each can be given back, how many boxes the
 * shipment has (so fewer labels than boxes can be said), and which transactions were given back so far (a partial void is remembered). The
 * first transaction is the one `shippo_transaction_id` holds. Any other reader of this column, in this app or the one that shares the database, must read it this way.
 */
export type Released = { at: string; by: string; word?: string }
export type StoredLabels = { urls: string[]; transactionIds: string[]; boxes: number | null; refunded: string[]; /** Shippo's own word says every refund is final (REFUNDED, not pending): read at Refresh */ settled: boolean; /** The owner released this attempt: when, by whom (a user id), and Shippo's word for the transaction if one was kept */ released: Released | null; /** After a release, a label turned up in Shippo for this attempt */ found: boolean; /** When the refund was asked (ISO), and Shippo's latest word on it when it was not a plain pending (REFUNDREJECTED, ...) */ askedAt: string | null; refundWord: string | null; /** How many labels of the shipment Shippo's own list holds as FAILED (no label was made): learned at a read of the list, 0 until then */ failed: number; /** Each label's word at Shippo at the last Check refund, in the record's order, kept while the refunds of several labels are not all final; empty otherwise */ refundWords: string[] }

export function encodeLabels(urls: readonly string[], transactionIds: readonly string[], boxes: number | null = null, refunded: readonly string[] = [], settled = false, released: Released | null = null, found = false, extra: { askedAt?: string | null; refundWord?: string | null; failed?: number; refundWords?: readonly string[] } = {}): string | null {
  const each = extra.refundWords ?? []
  const more = Boolean(extra.askedAt) || Boolean(extra.refundWord) || Boolean(extra.failed) || each.length > 0
  if (urls.length === 0 && transactionIds.length <= 1 && !settled && refunded.length === 0 && released === null && !more) return null
  if (urls.length === 1 && transactionIds.length <= 1 && (boxes === null || boxes <= 1) && refunded.length === 0 && !settled && released === null && !more) return urls[0]
  return JSON.stringify({ labels: urls, transactions: transactionIds, ...(boxes === null ? {} : { boxes }), ...(refunded.length === 0 ? {} : { refunded }), ...(settled ? { settled } : {}), ...(released === null ? {} : { released }), ...(found ? { found } : {}), ...(extra.askedAt ? { askedAt: extra.askedAt } : {}), ...(extra.refundWord ? { refundWord: extra.refundWord } : {}), ...(extra.failed ? { failed: extra.failed } : {}), ...(each.length > 0 ? { refundWords: each } : {}) })
}

export function decodeLabels(labelUrl: string | null, primaryTransactionId: string | null): StoredLabels {
  const primary = primaryTransactionId === null ? [] : [primaryTransactionId]
  if (labelUrl === null || labelUrl === '') return { urls: [], transactionIds: primary, boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] }
  if (!labelUrl.startsWith('{')) return { urls: [labelUrl], transactionIds: primary, boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] }
  try {
    const found = z.object({ labels: z.array(z.string()), transactions: z.array(z.string()), boxes: z.number().int().optional(), refunded: z.array(z.string()).optional(), settled: z.boolean().optional(), released: z.object({ at: z.string(), by: z.string(), word: z.string().optional() }).optional(), found: z.boolean().optional(), askedAt: z.string().optional(), refundWord: z.string().optional(), failed: z.number().int().min(0).optional(), refundWords: z.array(z.string()).optional() }).safeParse(JSON.parse(labelUrl))
    if (found.success) {
      const ids = [...new Set([...primary, ...found.data.transactions])]
      return { urls: found.data.labels, transactionIds: ids, boxes: found.data.boxes ?? null, refunded: found.data.refunded ?? [], settled: found.data.settled ?? false, released: found.data.released ?? null, found: found.data.found ?? false, askedAt: found.data.askedAt ?? null, refundWord: found.data.refundWord ?? null, failed: found.data.failed ?? 0, refundWords: found.data.refundWords ?? [] }
    }
  } catch {
    // Not ours: no label to open
  }
  return { urls: [], transactionIds: primary, boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] }
}

/** The stored labels written again with some of their parts changed: everything not named stays (so no writer drops what another remembered). */
export function reencode(stored: StoredLabels, patch: Partial<Pick<StoredLabels, 'refunded' | 'settled' | 'found' | 'askedAt' | 'refundWord' | 'refundWords' | 'urls' | 'transactionIds'>> = {}): string | null {
  const now = { ...stored, ...patch }
  return encodeLabels(now.urls, now.transactionIds, now.boxes, now.refunded, now.settled, now.released, now.found, { askedAt: now.askedAt, refundWord: now.refundWord, failed: now.failed, refundWords: now.refundWords })
}

/**
 * What Shippo's word for a refunded label means: `refunded` (final), `asked` (queued or pending), `rejected` (it will not be refunded), `standing` (a
 * plain SUCCESS: the label is still good, so the refund that was asked never registered, and it is asked again), `other` (a word we do not know, shown
 * as Shippo's).
 */
export function refundMeaning(word: string): 'refunded' | 'asked' | 'rejected' | 'standing' | 'other' {
  if (word === 'REFUNDED') return 'refunded'
  if (word === 'REFUNDPENDING' || word === 'QUEUED' || word === 'PENDING') return 'asked'
  if (word === 'REFUNDREJECTED' || word === 'REFUNDERROR' || word === 'ERROR') return 'rejected'
  if (word === 'SUCCESS') return 'standing'
  return 'other'
}

/**
 * Of the words of several labels, the one the record keeps as THE word (`refundWord`), which decides what the card warns of and offers: a label still
 * good first, because it is the one the owner can act on (Void label asks again); then a rejection; then a word we do not know. Null when every label
 * is refunded or asked. Never the first problem in the list: a rejection on label 1 must not hide a label 2 that still stands.
 */
export function pickRefundWord(words: readonly string[]): string | null {
  for (const want of ['standing', 'rejected', 'other'] as const) {
    const found = words.find((word) => refundMeaning(word) === want)
    if (found !== undefined) return found
  }
  return null
}

/**
 * The word kept for a label whose refund Shippo has just accepted, until Check refund reads Shippo's own word for it: a refund under way. Used where a
 * press learned each label's state without a second read (a Void label on a voided shipment that did not finish).
 */
export const REFUND_ASKED_WORD = 'REFUNDPENDING'

/**
 * What the words of a voided shipment's labels make of its record: whether every refund is final, the one word that decides the card (pickRefundWord),
 * and each label's own word while they differ (none when they agree, there is one label, or all is final).
 */
export function refundRecordOf(words: readonly string[]): { settled: boolean; refundWord: string | null; refundWords: string[]; differ: boolean } {
  const meanings = words.map(refundMeaning)
  const settled = meanings.every((one) => one === 'refunded')
  const differ = words.length > 1 && new Set(meanings).size > 1
  return { settled, refundWord: settled ? null : pickRefundWord(words), refundWords: settled || !differ ? [] : [...words], differ }
}

const REFUND_PHRASE = { refunded: 'refunded', asked: 'refund asked', rejected: 'not refunded', standing: 'still good' } as const

/** Each label's refund in words, in the record's order: "Label 1: not refunded. Label 2: still good." */
export function refundEach(words: readonly string[]): string {
  return words.map((word, at) => {
    const meaning = refundMeaning(word)
    return `Label ${at + 1}: ${meaning === 'other' ? `Shippo says ${word || 'nothing'}` : REFUND_PHRASE[meaning]}.`
  }).join(' ')
}

/** Said of a voided shipment whose label Shippo still shows as good, on the card and by Check refund. */
export const LABEL_STANDS = 'Shippo shows this label as still good. The refund did not register. Void it again, or look at it in Shippo.'

/** How long a refund may stay pending before the office is told to ask Shippo (Shippo's own words: up to 14 days). */
export const REFUND_OVERDUE_DAYS = 14

/** What a card says of a voided label's refund. */
export type RefundView = { kind: 'refunded' | 'asked' | 'rejected' | 'standing' | 'other' | 'overdue'; day: string | null; word: string | null; /** Several labels whose refunds differ: each one's state in words */ each?: string | null }
/** `since`: a voided row made before the ask day was kept counts from its shipped day (an ISO day), the earliest the refund can have been asked. */
export function refundViewOf(stored: StoredLabels, now: Date, since: string | null = null): RefundView {
  const day = stored.askedAt
  if (stored.settled) return { kind: 'refunded', day, word: null }
  // The words of each label, when there are several and they do not all mean the same
  const words = stored.refundWords
  const each = words.length > 1 && words.length === stored.transactionIds.length && new Set(words.map(refundMeaning)).size > 1 ? refundEach(words) : null
  const meaning = stored.refundWord === null ? 'asked' : refundMeaning(stored.refundWord)
  if (meaning === 'rejected') return { kind: 'rejected', day, word: stored.refundWord, each }
  if (meaning === 'standing') return { kind: 'standing', day, word: stored.refundWord, each }
  if (meaning === 'other') return { kind: 'other', day, word: stored.refundWord, each }
  if (meaning === 'refunded') return { kind: 'refunded', day, word: null }
  const from = day ?? (since === null ? null : `${since}T00:00:00Z`)
  const old = from !== null && now.getTime() - new Date(from).getTime() > REFUND_OVERDUE_DAYS * 86_400_000
  return { kind: old ? 'overdue' : 'asked', day, word: null, each }
}

/**
 * What a card says of a live shipment's labels when some were given back and not all, or null. Counted against the boxes when there are more boxes than
 * labels on record: a void while a label was still being made gives back every label on record, and that refund is said too. A box whose label failed
 * at Shippo has no label to give back and is not counted, so the count is the one the void's own answer gave. (Fewer labels than boxes is `labelsShort`.)
 */
export function labelNotice(stored: StoredLabels): string | null {
  const all = Math.max(stored.transactionIds.length, (stored.boxes ?? 0) - stored.failed)
  if (stored.refunded.length > 0 && stored.refunded.length < all) return `${stored.refunded.length} of ${all} labels refunded. Void again to finish.`
  return null
}

/**
 * FEWER LABELS ON RECORD THAN THE SHIPMENT HAS BOXES: how many were read and how many boxes there are; null when the list is whole (or the number of
 * boxes is not known). A purchase whose one read of the other labels failed or came back short is saved this way, and every label of it was paid for. So
 * whatever acts on "the labels of this shipment" (a void, Refresh tracking, the card's Read labels again) reads Shippo's own list of the rate first.
 *
 * `failed`: how many of the rest Shippo's list holds as failed (no label was made for that box, so none was paid for). `missing`: the rest of the
 * rest, the labels that may be paid for and are not on record. With `missing` 0 nothing more can be read: the words say a box has no label.
 */
export type ShortLabels = { read: number; boxes: number; failed: number; missing: number }
export function labelsShort(stored: StoredLabels): ShortLabels | null {
  const read = stored.transactionIds.length
  if (stored.boxes === null || read === 0 || read >= stored.boxes) return null
  const failed = Math.min(stored.failed, stored.boxes - read)
  return { read, boxes: stored.boxes, failed, missing: stored.boxes - read - failed }
}

/** Whether a stored record is a label of Shippo's that the card acts on: one or more labels on record and never released, or a released attempt whose label turned up. */
export const throughShippoOf = (stored: StoredLabels): boolean => (stored.transactionIds.length > 0 && stored.released === null) || (stored.released !== null && stored.found)

/**
 * WHETHER A SHIPMENT'S CARD OFFERS "Check refund": a voided shipment of Shippo's that was not released, whose refund does not read final yet, or whose
 * record holds fewer labels than boxes with some not accounted for (one may be paid for and not on record). The card draws the button by this, and
 * whatever tells a person to press it asks this of the record it just wrote (voidLabel), so a sentence never names a button that is not there.
 */
export function offersCheckRefund(shipment: { status: string; released: unknown; throughShippo: boolean; refund: RefundView | null; short: ShortLabels | null }): boolean {
  if (shipment.status !== VOIDED || shipment.released !== null || !shipment.throughShippo || shipment.refund === null) return false
  return shipment.refund.kind !== 'refunded' || (shipment.short !== null && shipment.short.missing > 0)
}

/** Said when the rest of a shipment's labels failed at Shippo: on the card, the Shipping page and in what a read answers. */
export const restFailedWords = (short: ShortLabels): string => `Shippo made ${short.read} of ${short.boxes} labels. It lists the ${short.boxes - short.read === 1 ? 'other' : 'others'} as failed.`

/**
 * What to do about a box whose label failed at Shippo, said with restFailedWords on a live shipment: it has no label, and the way to ship it is
 * another label for that box alone (the card's Buy another label, with the boxes cut down to it). Not said of a voided shipment: nothing is shipping.
 */
export const failedBoxNext = (short: ShortLabels): string =>
  short.boxes - short.read === 1 ? 'That box has no label. To ship it, buy another label for that box alone.' : 'Those boxes have no label. To ship them, buy another label for those boxes alone.'

/**
 * Said of a voided shipment whose list was short of its boxes, with a label not accounted for: how many labels Shippo listed, of the ones that can
 * exist. A box Shippo lists as failed has no label, so it is said by itself and never counted as a label that was not listed.
 */
export const listedWords = (short: ShortLabels): string =>
  `Shippo listed ${short.read} of ${short.boxes - short.failed} labels for this shipment.${short.failed > 0 ? ` It lists ${short.failed} more as failed.` : ''}`

/** A label as Shippo's own list of a rate holds it (shippo.ts' Transaction, the parts the record needs). */
export type ListedLabel = { id: string; state: string; labelUrl: string | null }

const stands = (state: string) => state === 'success' || state === 'refund_rejected'

/**
 * The stored labels with Shippo's own list of the rate written in: every listed label that was made (standing, given back already, or in a state we do not know) and
 * is not on record is added after the ones on record. One still being made and a failed one (Shippo made no label) are NOT added, so the record stays
 * short and says so; the failed ones are counted (`failed`). The files to print are the standing labels not given back. Everything else the record remembered stays. A list that adds nothing
 * gives back the same record.
 */
export function withShippoList(stored: StoredLabels, listed: readonly ListedLabel[]): StoredLabels {
  const have = new Set(stored.transactionIds)
  const more = listed.filter((one) => one.state !== 'waiting' && one.state !== 'failed' && !have.has(one.id))
  // The ones Shippo holds as failed are counted, so the record can say that a box has no label and not that an unread one was paid for
  const failed = listed.filter((one) => one.state === 'failed' && !have.has(one.id)).length
  if (more.length === 0) return failed === stored.failed ? stored : { ...stored, failed }
  const ids = [...stored.transactionIds, ...more.map((one) => one.id)]
  const byId = new Map(listed.map((one) => [one.id, one]))
  const back = new Set(stored.refunded)
  const file = (one: ListedLabel) => (stands(one.state) && !back.has(one.id) && one.labelUrl !== null ? [one.labelUrl] : [])
  // Every label on record is in Shippo's list: the files are read from it, in the record's order. If not, the files on record stay and the new ones follow
  const urls = ids.every((id) => byId.has(id)) ? ids.flatMap((id) => file(byId.get(id)!)) : [...stored.urls, ...more.flatMap(file).filter((url) => !stored.urls.includes(url))]
  return { ...stored, transactionIds: ids, urls, boxes: stored.boxes === null ? null : Math.max(stored.boxes, ids.length), settled: false, failed }
}

/**
 * A `buying` row can be released by the owner only this long after it was made, and then only if a fresh full read of Shippo's list says it has no
 * record. Nothing releases a row on a clock alone: a purchase may still land at Shippo long after our request gave up (buy.ts).
 */
export const RELEASE_AFTER_MS = 30 * 60 * 1000

// ---------------------------------------------------------------------------------------------------------
// A rate belongs to an order as it is now

/** The mark Shippo keeps on the shipment a rate was quoted on: this order's. */
export const orderMark = (orderId: string): string => `squarage-order:${orderId}`

const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()
const measure = (n: number) => Math.round(n * 100) / 100

export type ExpectedShipment = {
  mark: string
  to: { name: string; street1: string; street2: string; city: string; state: string; zip: string }
  parcels: readonly { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }[]
}

/**
 * Whether the shipment Shippo holds for a rate is the one this order wants now: quoted for THIS order (its mark), to the address as it is now (name, street,
 * line 2, city, state, ZIP, compared trimmed and case-insensitively), with the parcels the press says (same number, each one's sizes and weight).
 */
export function shipmentMatches(held: ExpectedShipment, expected: ExpectedShipment): boolean {
  return shipmentDifference(held, expected) === null
}

/** What a parcel is, for comparing: its three sides as numbers, longest first (Shippo stores and returns them in that order whatever was sent), and its weight. */
const parcelKey = (one: { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }): string =>
  `${[one.lengthIn, one.widthIn, one.heightIn].map(measure).sort((a, b) => b - a).join('x')}@${measure(one.weightLb)}`

/**
 * Which part of what a rate was quoted for is no longer what the order holds: `order` (another order's quote), `address`, or `boxes`; null when it all
 * matches. The boxes are compared as a set: each parcel's three sides as numbers in any order (a box sent 18 x 18 x 34 comes back 34 x 18 x 18, as four-decimal
 * text), and the parcels in any order.
 */
export function shipmentDifference(held: ExpectedShipment, expected: ExpectedShipment): 'order' | 'address' | 'boxes' | null {
  if (held.mark !== expected.mark) return 'order'
  const keys = ['name', 'street1', 'street2', 'city', 'state', 'zip'] as const
  if (keys.some((key) => norm(held.to[key]) !== norm(expected.to[key]))) return 'address'
  if (held.parcels.length !== expected.parcels.length) return 'boxes'
  const heldKeys = held.parcels.map(parcelKey).sort()
  const wantKeys = expected.parcels.map(parcelKey).sort()
  return heldKeys.every((key, at) => key === wantKeys[at]) ? null : 'boxes'
}

// ---------------------------------------------------------------------------------------------------------
// The boxes of one shipment

export type LabelBox = Pick<Box, 'lengthIn' | 'widthIn' | 'heightIn' | 'weightLb'>

/** The most boxes one label purchase takes (priceShipping.ts' MAX_PARCELS: a test holds the two equal). */
export const MAX_LABEL_BOXES = 20

// ---------------------------------------------------------------------------------------------------------
// By hand

/** Tracking added by hand: the carrier's name, the number, and the page it can be followed on (https only). */
export const byHandSchema = z.object({
  orderId: z.string().min(1).max(255),
  carrier: z.string({ error: 'Write the carrier.' }).trim().min(1, 'Write the carrier.').max(60, 'Keep the carrier under 60 characters.'),
  trackingNumber: z.string({ error: 'Write the tracking number.' }).trim().min(1, 'Write the tracking number.').max(100, 'Keep the number under 100 characters.'),
  trackingUrl: z
    .string()
    .trim()
    .max(500, 'Keep the address under 500 characters.')
    .refine((text) => text === '' || isHttps(text), 'The tracking address must start with https://.'),
  emailCustomer: z.boolean(),
})

/** Whether a text is a web address on https. */
export function isHttps(text: string): boolean {
  try {
    return new URL(text).protocol === 'https:'
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------------------------------------
// The Shipping page

/** Whole days between two studio days, never negative. */
export function waitedDays(paidDay: string, today: string): number {
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${paidDay}T00:00:00Z`)
  return Math.max(0, Math.round(ms / 86_400_000))
}

/** "Waiting 3 days", "Waiting 1 day", "Paid today". */
export function waitedWords(days: number): string {
  if (days <= 0) return 'Paid today'
  return `Waiting ${days} ${days === 1 ? 'day' : 'days'}`
}

/** How many days the Delivered list reaches back. */
export const DELIVERED_LATELY_DAYS = 30

