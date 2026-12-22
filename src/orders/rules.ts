import { addDays, compareDays, formatDay, type Day } from '@/kit/days'
import type { BuildItem } from './buildTasks'
import { ITEM_STATES, type ItemState, type Order, type OrderItem, type OrderStatus, type OrderStep, type PaidVia } from './order'
import { lineStateWhenPaid } from './steps'

export type { OrderStatus } from './order'

// Pure and client-safe.

export const STATUS_LABELS: Record<OrderStatus, string> = {
  unpaid: 'Unpaid', clearing: 'Payment clearing', to_make: 'To make', delivered: 'Delivered', refunded: 'Refunded', cancelled: 'Cancelled',
}
export const STATUS_TONES: Record<OrderStatus, 'orange' | 'blue' | 'green' | 'neutral'> = {
  unpaid: 'orange', clearing: 'orange', to_make: 'blue', delivered: 'green', refunded: 'neutral', cancelled: 'neutral',
}

/** What orderStatus reads of an order. */
export type StatusOrder = Pick<Order, 'cancelled' | 'paidDay' | 'paidVia' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents'> & {
  items: readonly Pick<OrderItem, 'state'>[]
}

/**
 * Cancelled first, whatever else is true. Then a paid order Stripe paid and refunded all it took (or more) is
 * refunded; a part refund changes nothing here. An order not paid is clearing while a bank payment is on its
 * way, otherwise unpaid. Then delivered only when there is at least one item and every item is delivered;
 * anything else paid is still to make. A refund of a stray Stripe payment on an order paid another way leaves
 * that order as it was (revenueCents in money.ts reads it the same way).
 */
export function orderStatus(order: StatusOrder): OrderStatus {
  if (order.cancelled) return 'cancelled'
  if (order.paidDay === null) return order.paymentPendingAt !== null ? 'clearing' : 'unpaid'
  if (refundedInFull(order)) return 'refunded'
  return allDelivered(order.items) ? 'delivered' : 'to_make'
}

/**
 * Whether Stripe paid the order and refunded all it took (or more). Refunds are recorded, not acted on: such an
 * order is not cancelled and its builds stay, it only carries a Refunded mark (on the list, the Schedule and
 * its own page) so a person decides. A refund of a stray payment on an order paid another way is not this.
 */
export function refundedInFull(order: Pick<Order, 'paidVia' | 'stripePaidCents' | 'refundedCents'>): boolean {
  const taken = order.stripePaidCents ?? 0
  return order.paidVia === 'stripe' && taken > 0 && (order.refundedCents ?? 0) >= taken
}

const allDelivered = (items: StatusOrder['items']) => items.length > 0 && items.every((item) => item.state === 'delivered')

/** The day an order is due: the day it was paid plus the lead time. */
export function dueDayFor(paidDay: Day, leadDays: number): Day {
  return addDays(paidDay, leadDays)
}

export const DUE_BEFORE_PAID = 'The due day cannot be before the day it was paid.'

/** Why a paid order cannot be due on this day, or null when it can: never before the day it was paid. */
export function dueDayProblem(paidDay: Day, dueDay: Day): string | null {
  return compareDays(dueDay, paidDay) < 0 ? DUE_BEFORE_PAID : null
}

/** What marking an order paid answers when it has no line: the action's refusal, and the list's money menu. */
export const NO_ITEMS = 'Add an item first.'

/** The ways an order is marked paid by hand (Stripe marks its own, in stage 5). */
export const HAND_PAID_VIAS = ['shopify', 'cash', 'transfer', 'other'] as const satisfies readonly PaidVia[]
export const PAID_VIA_LABELS: Record<(typeof HAND_PAID_VIAS)[number], string> = { shopify: 'Shopify', cash: 'Cash', transfer: 'Transfer', other: 'Other' }

const PAID_HOW: Record<PaidVia, string> = { shopify: ' by Shopify', cash: ' in cash', transfer: ' by transfer', stripe: ' by Stripe', other: '' }

/** A day inside a sentence: "on Dec 5", "on Dec 5, 2025", "today". */
export function whenDay(day: Day, today: Day): string {
  const words = formatDay(day, today)
  return words === 'Today' || words === 'Tomorrow' ? words.toLowerCase() : `on ${words}`
}

/** How and when an order was paid: "Paid by transfer on Dec 5"; "Paid on Dec 5" when the way is other or unknown. */
export function paidLine(paidDay: Day, paidVia: PaidVia | null, today: Day): string {
  return `Paid${paidVia ? PAID_HOW[paidVia] : ''} ${whenDay(paidDay, today)}`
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
 * Whether marking this order paid by hand could NOT be taken back: whether Not paid after all would be refused
 * straight after the payment. It is that action's own rule, asked of the order as the payment leaves it: Stripe
 * holding money of it (a stray payment) or a shipment row refuses, and so does unpayProblem of its lines once
 * each has the state the payment gives it (lineStateWhenPaid). So an order still at Placed with nothing started
 * can be undone, and one moved past Placed while not paid cannot. The Orders list asks before such a payment
 * (moneyMenu, list.ts); it never decides what is written.
 */
export function payIsFinal(order: {
  step: OrderStep
  stripeHolds: boolean
  hasShipment: boolean
  items: readonly Pick<BuildItem, 'fromStock' | 'state' | 'taskOpen'>[]
}): boolean {
  if (order.stripeHolds || order.hasShipment) return true
  return unpayProblem(order.items.map((item) => ({ ...item, state: lineStateWhenPaid(order.step, item) }))) !== null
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

export const STATE_LABELS: Record<ItemState, string> = { to_build: 'To build', building: 'Building', ready: 'Built', delivered: 'Delivered' }

/** A line's state in words. A line from stock was never built: it is Ready until it is delivered. */
export function stateLabel(line: { fromStock: boolean; state: ItemState }): string {
  return line.fromStock && line.state === 'ready' ? 'Ready' : STATE_LABELS[line.state]
}

/**
 * The states the Schedule offers for a line: the build's own (to build, building, built). Delivered is not one:
 * handing over is the order's step (steps.ts), and it sets every line. A delivered line, and a line from stock
 * (nothing to build), have nothing to pick and say their state in words.
 */
export function scheduleChoices(line: { fromStock: boolean; state: ItemState }): readonly ItemState[] {
  return line.fromStock || line.state === 'delivered' ? [] : ITEM_STATES.filter((state) => state !== 'delivered')
}

// A line's state and its build task follow each other, whichever side is clicked: the Schedule sets the state
// and the task follows (taskAfterState); the to-do list ticks or reopens the task and the state follows
// (stateAfterTask). Both are written again in SQL where the two are saved together (setLineState in
// statements.ts; completeTask and reopenTask in the tasks' actions): change them together. The browser spec
// holds every state against both on a real database.

/**
 * A line's state after its build task is ticked or reopened. Ticked, a line still to build or being built is
 * ready; a ready or delivered one stays. Reopened, whatever it was, it is being built again.
 */
export function stateAfterTask(state: ItemState, event: 'completed' | 'reopened'): ItemState {
  if (event === 'reopened') return 'building'
  return state === 'to_build' || state === 'building' ? 'ready' : state
}

/** What a line's build task is once the line is set to this state: finished when it is ready or delivered, open otherwise. */
export function taskAfterState(state: ItemState): 'done' | 'open' {
  return state === 'ready' || state === 'delivered' ? 'done' : 'open'
}

/** The states a line can be set to: any, unless it is from stock (nothing to make, so only ready or delivered). */
export function statesFor(line: { fromStock: boolean }): readonly ItemState[] {
  return line.fromStock ? ITEM_STATES.filter((state) => taskAfterState(state) === 'done') : ITEM_STATES
}

export const FROM_STOCK = 'This item is from stock.'

/** Why a line cannot be set to this state, or null when it can: one from stock is never to build or being built. */
export function stateProblem(line: { fromStock: boolean }, state: ItemState): string | null {
  return statesFor(line).includes(state) ? null : FROM_STOCK
}

export const ORDER_CANCELLED = 'This order is cancelled.'
export const ORDER_NOT_PAID = 'This order is not paid yet.'
export const NO_BUILD_TASK = 'This item is from stock. It has no build task.'

/**
 * Why a build task cannot be ticked or reopened from the to-do list, or null when it can. Only a paid order
 * that is not cancelled has build tasks, and a line from stock keeps no open one (planBuildTasks), so a
 * finished task is not reopened there. The tasks' writes carry the same checks in their own WHERE.
 */
export function buildTaskProblem(line: { paid: boolean; cancelled: boolean; fromStock: boolean }, event: 'completed' | 'reopened'): string | null {
  if (line.cancelled) return ORDER_CANCELLED
  if (!line.paid) return ORDER_NOT_PAID
  return event === 'reopened' && line.fromStock ? NO_BUILD_TASK : null
}

/** Whether a line is late: its due day is past and it is still to build or being built. */
export function isOverdue(line: { state: ItemState; dueDay: Day }, today: Day): boolean {
  return taskAfterState(line.state) === 'open' && compareDays(line.dueDay, today) < 0
}
