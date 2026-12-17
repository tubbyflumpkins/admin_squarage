import { compareDays, formatDay, type Day } from '@/kit/days'
import { DELIVERY_LABELS, type Delivery, type Order, type OrderStep, type OrderSummary } from './order'
import { refundedInFull } from './rules'
import { STEPS_FOR, STEP_LABELS, STEP_RANK, isDone } from './steps'

// The Orders list: its tabs, its groups, and what a row says. Pure and client-safe.

/** An order's money, beside its step and never one: paid, not paid, a bank payment on its way, or all of it refunded. */
export type MoneyMark = 'paid' | 'unpaid' | 'clearing' | 'refunded'
export const MONEY_LABELS: Record<MoneyMark, string> = { paid: 'Paid', unpaid: 'Unpaid', clearing: 'Payment clearing', refunded: 'Refunded' }
export const MONEY_TONES: Record<MoneyMark, 'green' | 'orange' | 'neutral'> = { paid: 'green', unpaid: 'orange', clearing: 'orange', refunded: 'neutral' }

/** Not paid is clearing while a bank payment is on its way, else unpaid. Paid is refunded once Stripe gave all of it back, else paid. */
export function moneyMarkOf(order: Pick<Order, 'paidDay' | 'paidVia' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents'>): MoneyMark {
  if (order.paidDay === null) return order.paymentPendingAt !== null ? 'clearing' : 'unpaid'
  return refundedInFull(order) ? 'refunded' : 'paid'
}

export const LIST_TABS = ['open', 'unpaid', 'done', 'cancelled'] as const
export type ListTab = (typeof LIST_TABS)[number]
export const TAB_LABELS: Record<ListTab, string> = { open: 'Open', unpaid: 'Unpaid', done: 'Done', cancelled: 'Cancelled' }

/** The tab asked for in the address, or Open for anything else. */
export function pickTab(asked: unknown): ListTab {
  return (LIST_TABS as readonly unknown[]).includes(asked) ? (asked as ListTab) : 'open'
}

type TabOrder = Pick<OrderSummary, 'cancelled' | 'step' | 'money'>

/**
 * Whether an order is on a tab. Cancelled is its own. Open is every other order not handed over, Done the ones
 * that are. Unpaid cuts across both: every order not paid (clearing too), whatever its step.
 */
export function inTab(order: TabOrder, tab: ListTab): boolean {
  if (tab === 'cancelled') return order.cancelled
  if (order.cancelled) return false
  if (tab === 'unpaid') return order.money === 'unpaid' || order.money === 'clearing'
  return isDone(order.step) === (tab === 'done')
}

/** How many orders each tab holds. */
export function tabCounts(orders: readonly TabOrder[]): Record<ListTab, number> {
  const counts: Record<ListTab, number> = { open: 0, unpaid: 0, done: 0, cancelled: 0 }
  for (const order of orders) for (const tab of LIST_TABS) if (inTab(order, tab)) counts[tab] += 1
  return counts
}

// The groups of Open and Unpaid, in the order an order moves through them
const STEP_GROUPS: readonly OrderStep[] = ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up']

type Sorted = Pick<OrderSummary, 'number' | 'step' | 'stepDays' | 'placedDay' | 'paidDay' | 'dueDay'>

/** The day an order is handed over, as far as it is known: the step's own day, else the day it was paid, else placed. */
const doneDay = (order: Sorted): Day => order.stepDays[order.step] ?? order.paidDay ?? order.placedDay

/**
 * A tab's groups, every one returned (the List leaves out an empty one). Open and Unpaid are grouped by step,
 * the oldest build-by day first (an order with none by the day it was placed), then by number. Done and
 * Cancelled are one group each, newest first.
 */
export function groupsFor<T extends TabOrder & Sorted>(tab: ListTab, orders: readonly T[]): { key: string; label: string; rows: T[] }[] {
  const rows = orders.filter((order) => inTab(order, tab))
  if (tab === 'done') return [{ key: 'done', label: 'Done', rows: rows.sort((a, b) => compareDays(doneDay(b), doneDay(a)) || b.number - a.number) }]
  if (tab === 'cancelled') return [{ key: 'cancelled', label: 'Cancelled', rows: rows.sort((a, b) => compareDays(b.placedDay, a.placedDay) || b.number - a.number) }]
  return STEP_GROUPS.map((step) => ({
    key: step,
    label: STEP_LABELS[step],
    rows: rows.filter((order) => order.step === step).sort((a, b) => compareDays(a.dueDay ?? a.placedDay, b.dueDay ?? b.placedDay) || a.number - b.number),
  }))
}

/**
 * The few words at the end of a row: what the next thing is about. A cancelled order says when it was placed.
 * One handed over says when, if the day is known. One shipped or ready says since when. A built one says how it
 * goes out (its delivery). Before that a paid order says its build-by day, in the overdue tone once that day is
 * past, and an unpaid one when it was placed.
 */
export function rowNote(
  order: Pick<OrderSummary, 'cancelled' | 'step' | 'stepDays' | 'delivery' | 'placedDay' | 'dueDay'>,
  today: Day,
): { text: string; late: boolean } {
  const plain = (text: string) => ({ text, late: false })
  if (order.cancelled) return plain(`Placed ${formatDay(order.placedDay, today)}`)
  const reached = order.stepDays[order.step]
  if (STEP_RANK[order.step] >= 3) return plain(reached ? `${STEP_LABELS[order.step]} ${formatDay(reached, today)}` : '')
  if (order.step === 'built') return plain(DELIVERY_LABELS[order.delivery])
  if (order.dueDay !== null) return { text: `Build by ${formatDay(order.dueDay, today)}`, late: compareDays(order.dueDay, today) < 0 }
  return plain(`Placed ${formatDay(order.placedDay, today)}`)
}

/** The steps a row's menu offers: the delivery's own. One that asks something first (the tracking, an email) ends in three dots. */
export function stepChoices(delivery: Delivery, asks: (step: OrderStep) => boolean): { value: OrderStep; label: string }[] {
  return STEPS_FOR[delivery].map((step) => ({ value: step, label: asks(step) ? `${STEP_LABELS[step]}...` : STEP_LABELS[step] }))
}
