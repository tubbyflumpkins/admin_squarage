import { dayOfInstant, type Day } from '@/kit/days'
import type { Delivery } from '@/orders/order'
import { HELD_PREFIX } from '@/mail/marks'
import { stateOf } from '@/mail/states'
import { RELEASE_AFTER_MS, decodeLabels, isLive, labelNotice, labelsShort, refundViewOf, shipStateOf, type RefundView, type ShortLabels, type ChosenService, type ShipState, type StoredShipTo } from './labels'

// What the order page's Shipping card and the Shipping page are given: plain data, built from rows here (pure, so a
// test builds it from invented rows). Never a status token, a payment, a Shippo id or a key.

/** The state of one shipment's shipped email, in the words the card shows. */
export type EmailLine = { state: 'none' | 'no_address' | 'waiting' | 'sending' | 'held' | 'sent' | 'failed'; words: string; action: 'Send now' | 'Send again' | null }

export type ShipmentView = {
  id: string
  carrier: string | null
  service: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  labelUrls: string[]
  status: string
  costCents: number | null
  shippedDay: Day | null
  deliveredDay: Day | null
  /** Bought through Shippo (so it can be refreshed and given back) */
  throughShippo: boolean
  /** Said when only some of the labels were refunded; null otherwise */
  labelNotice: string | null
  /** Fewer labels on record than the shipment has boxes (each was paid for): how many were read, of how many; null when the list is whole */
  short: ShortLabels | null
  /** When the row was made (ms): a `buying` row can be released 30 minutes on */
  createdMs: number
  /** Whether those 30 minutes had passed when the row was read (the server's clock). The card's first draw uses this, never the browser's clock */
  releasable: boolean
  /** For a voided shipment: the refund was asked (Shippo may take days to settle it) or Shippo's word says it is final; null otherwise */
  refund: RefundView | null
  /** The owner released this attempt (a kept record): the day, and Shippo's word if a transaction was kept */
  released: { day: Day; word: string | null } | null
  /** After the release a label turned up in Shippo for this attempt, and not every label is refunded: say so loudly and offer Void label */
  releasedFound: boolean
  /** A voided shipment that was a hand shipment taken off (not a label, not a released attempt) */
  removed: boolean
  /** A shipment with no Shippo label can be taken off: its button's words, or null */
  removable: 'Remove tracking' | 'Undo delivered' | null
  /** A Shippo label, or tracking added by hand, marked delivered: the mark can be taken back; the Undo of a local delivery or pickup done is `removable` */
  undoDelivered: boolean
  email: EmailLine
}

export type OrderShippingView = {
  orderId: string
  delivery: Delivery
  paid: boolean
  cancelled: boolean
  /** Refunded in full: no label, no tracking by hand */
  refunded: boolean
  /** What the order's live shipments say: the header pill reads this, not the first shipment */
  state: ShipState | null
  /** A live shipment with a Shippo label was made before the address was last changed: its label went to the old address */
  labelBeforeChange: boolean
  /** The same for a tracking added by hand (it has no label to void) */
  trackingBeforeChange: boolean
  /** The name the label goes to (`ship_to.name`, else the customer's), shown with the address */
  labelTo: string
  /** Why no label can be priced yet (no address data, no name, a state or ZIP a carrier refuses), said up front, or null */
  addressProblem: string | null
  /** The service the customer picked and is current for the delivery, or null */
  service: string | null
  shippingCents: number
  chosen: ChosenService | null
  shipTo: StoredShipTo | null
  /** `orders.address`, as text */
  addressText: string
  customerName: string
  hasEmail: boolean
  shipFromSet: boolean
  /** How many live shipments there are: sent with a buy, so a label is only ever a deliberate second one */
  liveCount: number
  /** The boxes the order's lines make, as typed text for the editor; empty when none can be worked out */
  boxes: { length: string; width: string; height: string; weight: string }[]
  /** Said when the lines do not give the boxes: "Freight", or lines with no set-up */
  boxesNote: string | null
  /** How many of the order's lines gave boxes (their products' set-up): the card says "from the product" or "from the products" */
  boxLines: number
  /** A shipment that is `buying` */
  unsettled: ShipmentView | null
  shipments: ShipmentView[]
}

type EmailRow = { id: string; status: string; error: string | null } | null

/** The email line of a shipment, from its shipped-email row (if any), the order's email, and whether the shipment still counts. */
export function emailLineOf(row: EmailRow, hasAddress: boolean, status: string, now: Date): EmailLine {
  // A voided shipment whose email already went out: the office must be told what the customer holds
  if (status === 'voided' && row !== null && row.status === 'sent') return { state: 'sent', words: 'Emailed', action: null }
  if (!isLive(status)) return { state: 'none', words: '', action: null }
  if (row === null) return hasAddress ? { state: 'none', words: 'Email not sent', action: 'Send now' } : { state: 'no_address', words: 'No email on this order', action: null }
  const state = stateOf(row, now)
  switch (state) {
    case 'sent':
      return { state, words: 'Emailed', action: null }
    case 'failed':
      return { state, words: 'Email failed', action: 'Send again' }
    case 'held':
      return { state, words: row.error?.startsWith(HELD_PREFIX) ? row.error : 'Held on this machine', action: 'Send now' }
    case 'sending':
      return { state, words: 'Email sending', action: null }
    default:
      return { state, words: 'Email waiting', action: 'Send now' }
  }
}

export type ShipmentRow = {
  id: string
  carrier: string | null
  service: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  labelUrl: string | null
  shippoTransactionId: string | null
  costCents: number | null
  status: string
  shippedDay: Day | null
  deliveredDay: Day | null
  createdAt: Date
}

export function shipmentViewOf(row: ShipmentRow, email: EmailRow, hasAddress: boolean, now: Date): ShipmentView {
  const stored = decodeLabels(row.labelUrl, row.shippoTransactionId)
  return {
    id: row.id,
    carrier: row.carrier,
    service: row.service,
    trackingNumber: row.trackingNumber,
    trackingUrl: row.trackingUrl,
    labelUrls: stored.urls,
    status: row.status,
    costCents: row.costCents,
    shippedDay: row.shippedDay,
    deliveredDay: row.deliveredDay,
    throughShippo: stored.transactionIds.length > 0 && stored.released === null || (stored.released !== null && stored.found),
    labelNotice: labelNotice(stored),
    short: labelsShort(stored),
    createdMs: row.createdAt.getTime(),
    releasable: now.getTime() - row.createdAt.getTime() >= RELEASE_AFTER_MS,
    released: stored.released === null ? null : { day: dayOfInstant(new Date(stored.released.at)), word: stored.released.word ?? null },
    releasedFound: row.status === 'voided' && stored.released !== null && stored.found && stored.refunded.length < stored.transactionIds.length,
    removed: row.status === 'voided' && stored.released === null && stored.transactionIds.length === 0,
    refund: row.status !== 'voided' || stored.transactionIds.length === 0 ? null : refundViewOf(stored, now, row.shippedDay),
    // 'Local delivery' / 'Pickup' with no carrier: a row the old hand-over button made (nothing makes one now; a local delivery or a pickup
    // is handed over on the order's Status row). It is still read here, so its Undo delivered stays
    removable: stored.transactionIds.length > 0 || stored.urls.length > 0 || row.status === 'buying' ? null : row.carrier === null && (row.service === 'Local delivery' || row.service === 'Pickup') ? 'Undo delivered' : 'Remove tracking',
    undoDelivered: row.status === 'delivered' && (row.shippoTransactionId !== null || row.trackingNumber !== null) && stored.released === null,
    email: emailLineOf(email, hasAddress, row.status, now),
  }
}

/** The order's state from its shipment views (the header pill). */
export function stateOfViews(shipments: readonly { status: string; deliveredDay: string | null }[]): ShipState | null {
  return shipStateOf(shipments.map((one) => ({ status: one.status, deliveredAt: one.deliveredDay === null ? null : new Date(0) })))
}
