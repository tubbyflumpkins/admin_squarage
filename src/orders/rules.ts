import { addDays, compareDays, type Day } from '@/kit/days'
import type { Order, OrderStatus, OrderSummary } from './order'

export type { OrderStatus } from './order'

// Pure and client-safe.

export const STATUS_LABELS: Record<OrderStatus, string> = { unpaid: 'Unpaid', to_make: 'To make', delivered: 'Delivered', cancelled: 'Cancelled' }
export const STATUS_TONES: Record<OrderStatus, 'orange' | 'blue' | 'green' | 'neutral'> = { unpaid: 'orange', to_make: 'blue', delivered: 'green', cancelled: 'neutral' }

/**
 * Cancelled first, whatever else is true; then unpaid; then delivered only when there is at least one item and
 * every item is delivered; anything else paid is still to make.
 */
export function orderStatus(order: Pick<Order, 'cancelled' | 'paidDay' | 'items'>): OrderStatus {
  if (order.cancelled) return 'cancelled'
  if (order.paidDay === null) return 'unpaid'
  if (order.items.length > 0 && order.items.every((item) => item.state === 'delivered')) return 'delivered'
  return 'to_make'
}

/** The day an order is due: the day it was paid plus the lead time. */
export function dueDayFor(paidDay: Day, leadDays: number): Day {
  return addDays(paidDay, leadDays)
}

/** The day that matters on the list: placed for unpaid and cancelled, due for to make, paid for delivered. */
export function listDayOf(order: Pick<OrderSummary, 'status' | 'placedDay' | 'paidDay' | 'dueDay'>): Day {
  if (order.status === 'to_make') return order.dueDay ?? order.placedDay
  if (order.status === 'delivered') return order.paidDay ?? order.placedDay
  return order.placedDay
}

const GROUPS: { status: OrderStatus; newestFirst: boolean }[] = [
  { status: 'unpaid', newestFirst: false },
  { status: 'to_make', newestFirst: false },
  { status: 'delivered', newestFirst: true },
  { status: 'cancelled', newestFirst: true },
]

/**
 * The list's groups, Unpaid, To make, Delivered, Cancelled, every one returned (the List leaves out an empty
 * one). Unpaid and To make oldest first, the others newest first, by the day that matters; then by number.
 */
export function groupOrders<T extends Pick<OrderSummary, 'status' | 'number' | 'placedDay' | 'paidDay' | 'dueDay'>>(
  orders: readonly T[],
): { key: OrderStatus; label: string; rows: T[] }[] {
  return GROUPS.map(({ status, newestFirst }) => {
    const rows = orders
      .filter((order) => order.status === status)
      .sort((a, b) => {
        const byDay = compareDays(listDayOf(a), listDayOf(b)) || a.number - b.number
        return newestFirst ? -byDay : byDay
      })
    return { key: status, label: STATUS_LABELS[status], rows }
  })
}
