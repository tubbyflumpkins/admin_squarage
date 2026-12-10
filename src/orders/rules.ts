import { addDays, compareDays, formatDay, type Day } from '@/kit/days'
import type { BuildItem } from './buildTasks'
import type { ItemState, Order, OrderStatus, OrderSummary, PaidVia } from './order'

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

export const DUE_BEFORE_PAID = 'The due day cannot be before the day it was paid.'

/** Why a paid order cannot be due on this day, or null when it can: never before the day it was paid. */
export function dueDayProblem(paidDay: Day, dueDay: Day): string | null {
  return compareDays(dueDay, paidDay) < 0 ? DUE_BEFORE_PAID : null
}

/** The ways an order is marked paid by hand (Stripe marks its own, in stage 5). */
export const HAND_PAID_VIAS = ['shopify', 'cash', 'transfer', 'other'] as const satisfies readonly PaidVia[]
export const PAID_VIA_LABELS: Record<(typeof HAND_PAID_VIAS)[number], string> = { shopify: 'Shopify', cash: 'Cash', transfer: 'Transfer', other: 'Other' }

const PAID_HOW: Record<PaidVia, string> = { shopify: ' by Shopify', cash: ' in cash', transfer: ' by transfer', stripe: ' by Stripe', other: '' }

/** When and how an order was paid, after the word Paid: "Dec 5 by transfer"; "Dec 5" when the way is other or unknown. */
export function paidLine(paidDay: Day, paidVia: PaidVia | null, today: Day): string {
  return `${formatDay(paidDay, today)}${paidVia ? PAID_HOW[paidVia] : ''}`
}

export const WORK_STARTED = 'Work has started. Cancel the order instead.'

/**
 * Why a paid order cannot be marked not paid after all, or null when it can: every line must still be to build
 * (or from stock, and so ready), and no build task finished. After that the way out is to cancel.
 */
export function unpayProblem(items: readonly Pick<BuildItem, 'fromStock' | 'state' | 'taskOpen'>[]): string | null {
  const untouched = items.every((item) => (item.state === 'to_build' || (item.fromStock && item.state === 'ready')) && item.taskOpen !== false)
  return untouched ? null : WORK_STARTED
}

/**
 * A line's state after it is saved with From stock on or off. Turned on, a line still to build or being built
 * is ready (there is nothing to make). Turned off, a ready line is to build again, unless its build task is
 * finished (it was made before it was marked from stock). Not turned, the state stays. saveLine (statements.ts)
 * writes the same rule in SQL, from the stored row: change both together.
 */
export function stateAfterStock(line: Pick<BuildItem, 'fromStock' | 'state' | 'taskOpen'>, fromStock: boolean): ItemState {
  if (fromStock && !line.fromStock && (line.state === 'to_build' || line.state === 'building')) return 'ready'
  if (!fromStock && line.fromStock && line.state === 'ready' && line.taskOpen !== false) return 'to_build'
  return line.state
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
