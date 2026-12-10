import type { Day } from '@/kit/days'

// Pure and client-safe: no database, no schema. The lists below mirror the schema's (a test holds them equal),
// so client code never imports src/db/schema.ts.

export const ORDER_SOURCES = ['manual', 'legacy', 'stripe', 'custom_link'] as const
export const DELIVERIES = ['shipping', 'local_delivery', 'pickup'] as const
export const PAID_VIAS = ['shopify', 'cash', 'transfer', 'stripe', 'other'] as const
export const ITEM_STATES = ['to_build', 'building', 'ready', 'delivered'] as const

export type OrderSource = (typeof ORDER_SOURCES)[number]
export type Delivery = (typeof DELIVERIES)[number]
export type PaidVia = (typeof PAID_VIAS)[number]
export type ItemState = (typeof ITEM_STATES)[number]
/** Where an order stands (rules.ts works it out). */
export type OrderStatus = 'unpaid' | 'to_make' | 'delivered' | 'cancelled'

export const DELIVERY_LABELS: Record<Delivery, string> = { shipping: 'Shipping', local_delivery: 'Local delivery', pickup: 'Pickup' }

/** What a free-text line's collection is picked from, until stage 4's products supply it. */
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
  placedDay: Day
  paidDay: Day | null
  paidVia: PaidVia | null
  dueDay: Day | null
  cancelled: boolean
  projectId: string
  items: OrderItem[]
}

/** One order as the list shows it. */
export type OrderSummary = {
  id: string
  number: number
  customerName: string
  status: OrderStatus
  itemsLine: string
  totalCents: number
  placedDay: Day
  paidDay: Day | null
  dueDay: Day | null
}

/** "Order 23 · Sarah K.": the order's title, and always its project's name. */
export function orderLabel(number: number, customerName: string): string {
  return `Order ${number} · ${customerName}`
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
