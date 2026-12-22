import type { Day } from '@/kit/days'
import type { StoredShipTo } from '@/shipping/labels'

// Pure and client-safe: no database, no schema. The lists below mirror the schema's (a test holds them equal),
// so client code never imports src/db/schema.ts.

export const ORDER_SOURCES = ['manual', 'legacy', 'stripe', 'custom_link'] as const
export const DELIVERIES = ['shipping', 'local_delivery', 'pickup'] as const
export const PAID_VIAS = ['shopify', 'cash', 'transfer', 'stripe', 'other'] as const
export const ITEM_STATES = ['to_build', 'building', 'ready', 'delivered'] as const
/** Where an order stands, the one saved step (steps.ts has the rules). Which of them an order can be at depends on its delivery. */
export const ORDER_STEPS = ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up'] as const

export type OrderSource = (typeof ORDER_SOURCES)[number]
export type Delivery = (typeof DELIVERIES)[number]
export type PaidVia = (typeof PAID_VIAS)[number]
export type ItemState = (typeof ITEM_STATES)[number]
export type OrderStep = (typeof ORDER_STEPS)[number]
/** The day each step was reached, where it is known ('YYYY-MM-DD'). Placed has no entry: it is the order's placed day. */
export type StepDays = Partial<Record<OrderStep, Day>>
/** Where an order stands (rules.ts works it out). `clearing`: a bank payment on its way; `refunded`: Stripe gave it all back. */
export type OrderStatus = 'unpaid' | 'clearing' | 'to_make' | 'delivered' | 'refunded' | 'cancelled'

export const DELIVERY_LABELS: Record<Delivery, string> = { shipping: 'Shipping', local_delivery: 'Local delivery', pickup: 'Pickup' }

/** The studio's own collection names: offered for a line's collection after the catalog's (collectionChoices). */
export const COLLECTIONS = ['Tiled', 'Warped', 'Posé', 'Blob', 'Lighting', 'Custom'] as const
/** Where an order came from (the old tracker's channels, and the website). */
export const CHANNELS = ['Flea', 'Personal', 'Outreach', 'Ads', 'Website'] as const

export type OrderItem = {
  id: string
  title: string
  collection: string
  quantity: number
  unitCents: number
  fromStock: boolean
  state: ItemState
  taskId: string | null
  /** The catalog product it was picked from, or null: typed by hand, or the product since deleted. */
  productId: string | null
}

export type Order = {
  id: string
  number: number
  source: OrderSource
  customerName: string
  customerEmail: string
  delivery: Delivery
  address: string
  channel: string
  shippingCents: number
  taxCents: number
  /**
   * What Stripe took off for a discount code on the website's checkout, and the code: its text, or the Stripe
   * promotion code id for a code admin did not make. Only a website order has them: absent, or 0 and null, is none.
   * Never edited here: the total is after it (totalsOf).
   */
  discountCents?: number
  discountCode?: string | null
  placedDay: Day
  paidDay: Day | null
  paidVia: PaidVia | null
  dueDay: Day | null
  cancelled: boolean
  /** The saved step, as one of its delivery's (stepOf): what the owner set, or what a build to-do or a shipment moved it to. */
  step: OrderStep
  stepDays: StepDays
  projectId: string
  items: OrderItem[]
  // Stripe (stage 5), null until Stripe touches the order
  /** Since when a bank payment has been clearing; null when none is. */
  paymentPendingAt: Date | null
  /**
   * The order holds a Stripe payment that has taken nothing yet (`stripe_payment_intent_id` set,
   * `stripe_paid_cents` null): a bank payment clearing, or one someone stopped waiting for. A yes or no: the id
   * itself is on no type a page holds.
   */
  stripePaymentWaiting: boolean
  /** What Stripe took, and when: on an order Stripe paid, or a stray payment on one paid another way. */
  stripePaidCents: number | null
  stripePaidAt: Date | null
  /** What Stripe has refunded of what it took. */
  refundedCents: number | null
  /** A website order's phone and the delivery choice the customer picked ("Standard shipping"); null on any other. Left out where a page never reads them. */
  customerPhone?: string | null
  shippingService?: string | null
  /** The address as data (`orders.ship_to`, as the shipping's rules read it), or null: an order with none, or with only an address typed as text. Read with one order (getOrder), for its Customer form. */
  shipTo?: StoredShipTo | null
}

/** One order as the list shows it. */
export type OrderSummary = {
  id: string
  number: number
  customerName: string
  delivery: Delivery
  /** Where it stands (steps.ts), and the day each step was reached where that is known. */
  step: OrderStep
  stepDays: StepDays
  /** Its money, beside the step (moneyMarkOf, list.ts). */
  money: 'paid' | 'unpaid' | 'clearing' | 'part_refunded' | 'refunded'
  cancelled: boolean
  /** Whether a customer email could be sent: the order has an address for one. Never the address itself. */
  hasEmail: boolean
  itemsLine: string
  totalCents: number
  placedDay: Day
  paidDay: Day | null
  dueDay: Day | null
  /** Whether Stripe holds money of this order (stripeHolds, payments/rules.ts): such a payment is not undone by hand. */
  stripeHolds: boolean
  /** Of an order not paid: whether marking it paid could not be taken back (payIsFinal, rules.ts). False of any other. */
  payIsFinal: boolean
  /** Of an order Stripe holds money of that the list can give back: the cents left to refund (refundOffer, payments/refund.ts). Null: the row offers no Refund. */
  refundLeftCents: number | null
  /** Whether that money is a stray payment's (not how the order was paid): its words then name Stripe's payment. False with nothing to refund. */
  refundStray: boolean
}

/**
 * What a line's collection is picked from: the catalog's collection titles in their order, then the names of
 * COLLECTIONS the catalog lacks, then the line's stored one if neither has it (an old order's), never twice.
 */
export function collectionChoices(catalog: readonly string[], stored: string): string[] {
  const choices: string[] = []
  for (const name of [...catalog, ...COLLECTIONS, stored]) if (name !== '' && !choices.includes(name)) choices.push(name)
  return choices
}

/** The digits of an order's number as written: at least four ("0102"); a longer number whole. (orderDigitsOf, in SQL: src/orders/statements.ts.) */
export function orderDigits(number: number): string {
  return String(number).padStart(4, '0')
}

/** An order's number as a person reads it, everywhere: "#0102". At least four digits; a longer number is shown whole. The stored number is the plain one. */
export function orderNumber(number: number): string {
  return `#${orderDigits(number)}`
}

/** "Order #0023 · Sarah K.": the order's title, and always its project's name (projectNameOf writes the same in SQL: change both together). */
export function orderLabel(number: number, customerName: string): string {
  return `Order ${orderNumber(number)} · ${customerName}`
}

/** One line in a few words: "Chuck, Green"; more than one says how many: "4 × Mateo chair". */
export function itemLabel(item: { title: string; quantity: number }): string {
  return item.quantity === 1 ? item.title : `${item.quantity} × ${item.title}`
}

/** The lines in a few words: "Chuck, Green", or "Chuck, Green and 2 more"; none is empty. */
export function itemsLine(titles: readonly string[]): string {
  const named = titles.slice(0, 2).join(', ')
  const more = titles.length - 2
  return more > 0 ? `${named} and ${more} more` : named
}
