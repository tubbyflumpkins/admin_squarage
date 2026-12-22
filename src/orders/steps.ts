import type { Day } from '@/kit/days'
import { ORDER_STEPS, type Delivery, type ItemState, type OrderStep, type StepDays } from './order'

// An order's step: the one saved fact of where it stands. Pure and client-safe. Money (paid, unpaid, refunded) and
// cancelled are separate facts and never steps. The same rules are written in SQL where a step is saved
// (statements.ts: moveStep, stepFollowsLines, payOrder): change both together. The browser spec holds them equal
// on a real database.

/** How far along a step is. A shipping order's `shipped` and a pickup's `ready_for_pickup` are the same place; so are `delivered` and `picked_up`. */
export const STEP_RANK: Record<OrderStep, 0 | 1 | 2 | 3 | 4> = { placed: 0, in_production: 1, built: 2, shipped: 3, ready_for_pickup: 3, delivered: 4, picked_up: 4 }

/** The steps an order goes through, by how it gets to the customer. A local delivery has no step between built and delivered. */
export const STEPS_FOR: Record<Delivery, readonly OrderStep[]> = {
  shipping: ['placed', 'in_production', 'built', 'shipped', 'delivered'],
  pickup: ['placed', 'in_production', 'built', 'ready_for_pickup', 'picked_up'],
  local_delivery: ['placed', 'in_production', 'built', 'delivered'],
}

/** A step as the office reads it. */
export const STEP_LABELS: Record<OrderStep, string> = {
  placed: 'Placed', in_production: 'In production', built: 'Built', shipped: 'Shipped', ready_for_pickup: 'Ready for pickup', delivered: 'Delivered', picked_up: 'Picked up',
}

/** A step as the customer reads it, on the website's tracker. */
export const CUSTOMER_STEP_LABELS: Record<OrderStep, string> = { ...STEP_LABELS, placed: 'Order placed' }

export const isStep = (value: unknown): value is OrderStep => typeof value === 'string' && (ORDER_STEPS as readonly string[]).includes(value)

/**
 * The stored step as one of this delivery's. Nothing stored is `placed`. A step the delivery does not have (the
 * delivery was changed after it was set) is the delivery's own step at the same place, or the one before it: a
 * pickup's `ready_for_pickup` on an order now shipped reads `shipped`, and on a local delivery `built`.
 */
export function stepOf(delivery: Delivery, stored: string | null | undefined): OrderStep {
  if (!isStep(stored)) return 'placed'
  const steps = STEPS_FOR[delivery]
  if (steps.includes(stored)) return stored
  return [...steps].reverse().find((step) => STEP_RANK[step] <= STEP_RANK[stored]) ?? 'placed'
}

export const NOT_THIS_DELIVERY = 'This order has no such step.'

/** Why an order of this delivery cannot be set to this step, or null when it can. */
export function stepProblem(delivery: Delivery, step: OrderStep): string | null {
  return STEPS_FOR[delivery].includes(step) ? null : NOT_THIS_DELIVERY
}

/** The step after this one for the delivery, or null at the last. */
export function nextStep(delivery: Delivery, step: OrderStep): OrderStep | null {
  const steps = STEPS_FOR[delivery]
  return steps[steps.indexOf(stepOf(delivery, step)) + 1] ?? null
}

/**
 * Whether setting an order at `from` to the step `to` by hand asks one thing first: moving forward to Shipped
 * asks for the tracking, and moving forward to Ready for pickup asks whether to email the customer (only of an
 * order with an email address: with none there is nothing to ask). Set back to either from the step after it,
 * it asks nothing (it was shipped, or ready, already).
 */
export function asksFirst(from: OrderStep, to: OrderStep, hasEmail = true): boolean {
  if (STEP_RANK[from] >= STEP_RANK.shipped) return false
  return to === 'shipped' || (to === 'ready_for_pickup' && hasEmail)
}

/** The emails a step offers to send the customer (order_emails.kind is the step's own name). Shipped has its own, sent with the tracking. */
export const STEP_EMAILS = ['in_production', 'built', 'ready_for_pickup'] as const satisfies readonly OrderStep[]
export type StepEmail = (typeof STEP_EMAILS)[number]
export const stepEmailOf = (step: OrderStep): StepEmail | null => ((STEP_EMAILS as readonly OrderStep[]).includes(step) ? (step as StepEmail) : null)

/** Delivered or picked up: nothing left to do. */
export const isDone = (step: OrderStep): boolean => STEP_RANK[step] === 4

/**
 * The state a line takes when its order is SET to a step (by hand, or by a shipment): nothing started at placed,
 * being built at in production, ready from built until it is handed over, then delivered. A line from stock is
 * never to build or being built. (moveStep's `lineTarget`, in SQL.)
 */
export function lineStateFor(step: OrderStep, fromStock: boolean): ItemState {
  const rank = STEP_RANK[step]
  if (rank === 0) return fromStock ? 'ready' : 'to_build'
  if (rank === 1) return fromStock ? 'ready' : 'building'
  return rank === 4 ? 'delivered' : 'ready'
}

/**
 * The state a line takes when its order is marked PAID (payOrder's `stocked`, in SQL: change both together; the
 * browser spec holds them equal). An order moved past placed while it was not paid: every line takes what its
 * step means (lineStateFor), so no build task is made for work already done. Still at placed: only a line from
 * stock that was to build or being built changes, to ready; every other line keeps what it holds.
 */
export function lineStateWhenPaid(step: OrderStep, line: { fromStock: boolean; state: ItemState }): ItemState {
  const waiting = line.fromStock && (line.state === 'to_build' || line.state === 'building')
  return STEP_RANK[step] > 0 || waiting ? lineStateFor(step, line.fromStock) : line.state
}

/**
 * What the lines say of the first three steps: placed while no line to make is started, built once every one is
 * ready (or delivered), in production between. Lines from stock say nothing (there is nothing to make), and an
 * order with no line to make says nothing at all: null.
 */
export function stepFromLines(items: readonly { fromStock: boolean; state: ItemState }[]): 'placed' | 'in_production' | 'built' | null {
  const made = items.filter((item) => !item.fromStock)
  if (made.length === 0) return null
  if (made.every((item) => item.state === 'ready' || item.state === 'delivered')) return 'built'
  return made.some((item) => item.state !== 'to_build') ? 'in_production' : 'placed'
}

/** The last step of a delivery: delivered, or picked up. */
export const lastStepOf = (delivery: Delivery): OrderStep => STEPS_FOR[delivery][STEPS_FOR[delivery].length - 1]

/**
 * What the lines alone say of an order: handed over (the delivery's last step) once EVERY line, from stock
 * included, is delivered; else what the lines to make say (stepFromLines), which is nothing (null) for an order
 * with no line to make. So a paid order of stock items only says nothing until it is handed over: it stays where
 * it is (placed, when new) until a label, a handover or a person moves it. THE one rule: a line write
 * (stepAfterLines) and the one-time backfill (scripts/backfillOrderSteps.ts) both read the lines with it.
 */
export function stepOfLines(delivery: Delivery, items: readonly { fromStock: boolean; state: ItemState }[]): OrderStep | null {
  if (items.length > 0 && items.every((item) => item.state === 'delivered')) return lastStepOf(delivery)
  return stepFromLines(items)
}

/**
 * The step after a line changed (a build to-do ticked or reopened, a state set on the Schedule, a line added or
 * removed): while a paid order that is not cancelled has not shipped, its lines decide (stepOfLines): placed, in
 * production or built, or handed over once every line is delivered. From shipped on, and on an order not paid,
 * a line moves nothing. (stepFollowsLines, in SQL.)
 */
export function stepAfterLines(order: { delivery: Delivery; step: OrderStep; paid: boolean; cancelled: boolean }, items: readonly { fromStock: boolean; state: ItemState }[]): OrderStep {
  if (!order.paid || order.cancelled || STEP_RANK[order.step] > 2) return order.step
  return stepOfLines(order.delivery, items) ?? order.step
}

/**
 * The days after an order moves to `step` on `today`: the days of earlier steps stay, later ones go (the order is
 * no longer there), and the step itself keeps the day it had (moved back to it) or takes today. Placed keeps
 * nothing: its day is the order's placed day. (`daysAfter`, in SQL.)
 */
export function stepDaysAfter(days: StepDays, step: OrderStep, today: Day): StepDays {
  if (step === 'placed') return {}
  const kept: StepDays = {}
  for (const key of ORDER_STEPS) if (days[key] !== undefined && STEP_RANK[key] < STEP_RANK[step]) kept[key] = days[key]
  return { ...kept, [step]: days[step] ?? today }
}

/** The stored days (JSON, or the parsed value) as days by step; anything that is not a step with a day is dropped. */
export function stepDaysOf(stored: unknown): StepDays {
  let value = stored
  if (typeof stored === 'string') {
    try {
      value = JSON.parse(stored)
    } catch {
      return {}
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const days: StepDays = {}
  for (const [key, day] of Object.entries(value)) if (isStep(key) && key !== 'placed' && typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)) days[key] = day
  return days
}

/** One step of an order's row of steps: reached or not, and the day it was, when known. */
export type TrackerStep = { key: OrderStep; reached: boolean; day: Day | null }

/** The row of steps of an order: its delivery's steps in order, each reached or not, with its day. The current step is the last one reached. */
export function trackerOf(order: { delivery: Delivery; step: OrderStep; placedDay: Day; stepDays: StepDays }): TrackerStep[] {
  const current = STEP_RANK[stepOf(order.delivery, order.step)]
  return STEPS_FOR[order.delivery].map((key) => {
    const reached = STEP_RANK[key] <= current
    return { key, reached, day: !reached ? null : key === 'placed' ? order.placedDay : (order.stepDays[key] ?? null) }
  })
}
