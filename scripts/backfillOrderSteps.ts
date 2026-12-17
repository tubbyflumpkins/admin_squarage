import type { Day } from '@/kit/days'
import { orderNumber, type Delivery, type ItemState, type OrderStep, type StepDays } from '@/orders/order'
import { STEPS_FOR, STEP_LABELS, STEP_RANK, isStep, lastStepOf, stepOfLines } from '@/orders/steps'
import { isLive } from '@/shipping/labels'

// The plan of the order step backfill (migration 0006): for each order with no step stored, the step it has
// reached, read from what the rows already say, and the days that are known. Pure: rows in, the updates and the
// summary out. It never reads or prints a customer's name, email or address: orders are named by number.

export type StepRows = {
  orders: Array<{ id: string; number: number; delivery: Delivery; paid: boolean; step: string | null; hasToken: boolean }>
  /** `builtDay`: the studio day the line's build task was ticked, when it has one that is. */
  items: Array<{ orderId: string; fromStock: boolean; state: ItemState; builtDay: Day | null }>
  /** A handover by hand (Mark delivered, Mark picked up) is a shipment row too. */
  shipments: Array<{ orderId: string; status: string; shippedDay: Day | null; deliveredDay: Day | null }>
}

export type StepUpdate = { id: string; number: number; delivery: Delivery; step: OrderStep; stepDays: StepDays }

export type StepPlan = {
  /** Orders to write: a step past placed. One that reads as placed is left with nothing stored, which means placed. */
  updates: StepUpdate[]
  /** Orders that already hold a step: left as they are. */
  kept: number
  /** Orders that read as placed: nothing is written. */
  placed: number
  /** Orders with no receipt link yet: each gets a new token. */
  needToken: string[]
}

const later = (days: (Day | null)[]): Day | null => days.reduce<Day | null>((best, day) => (day !== null && (best === null || day > best) ? day : best), null)
const earlier = (days: (Day | null)[]): Day | null => days.reduce<Day | null>((best, day) => (day !== null && (best === null || day < best) ? day : best), null)

/**
 * The step an order with none stored has reached. An unpaid order is placed. A paid one (cancelled or not: a
 * cancelled order keeps what it reached) is handed over when its live shipments have all arrived or every line
 * is delivered; shipped or ready for pickup while a live shipment is out; else what its lines to make say.
 */
export function stepOfRows(order: StepRows['orders'][number], items: StepRows['items'], shipments: StepRows['shipments']): OrderStep {
  if (!order.paid) return 'placed'
  const steps = STEPS_FOR[order.delivery]
  const last = lastStepOf(order.delivery)
  const live = shipments.filter((one) => isLive(one.status))
  if (live.length > 0 && live.every((one) => one.deliveredDay !== null || one.status === 'delivered')) return last
  // The lines' own word, by the one rule a line write uses (stepOfLines): every line delivered is handed over,
  // whatever is still out; an order of stock items only says nothing, and is placed until something moves it
  const lines = stepOfLines(order.delivery, items)
  if (lines === last) return last
  // A local delivery has no step between built and delivered
  const out = steps.find((step) => STEP_RANK[step] === 3)
  if (live.length > 0 && out) return out
  return lines ?? 'placed'
}

/** The days that are known for the steps up to `step`: built from the build tasks, shipped and delivered from the shipments. Never a guess. */
export function knownDays(delivery: Delivery, step: OrderStep, items: StepRows['items'], shipments: StepRows['shipments']): StepDays {
  const days: StepDays = {}
  const live = shipments.filter((one) => isLive(one.status))
  const made = items.filter((line) => !line.fromStock)
  for (const one of STEPS_FOR[delivery]) {
    if (STEP_RANK[one] > STEP_RANK[step] || one === 'placed') continue
    let day: Day | null = null
    // Built on the day the last build task was ticked, when every line to make has one
    if (one === 'built' && made.length > 0 && made.every((line) => line.builtDay !== null)) day = later(made.map((line) => line.builtDay))
    if (STEP_RANK[one] === 3) day = earlier(live.map((ship) => ship.shippedDay))
    if (STEP_RANK[one] === 4 && live.length > 0 && live.every((ship) => ship.deliveredDay !== null)) day = later(live.map((ship) => ship.deliveredDay))
    if (day !== null) days[one] = day
  }
  return days
}

export function planSteps(rows: StepRows): StepPlan {
  const itemsBy = new Map<string, StepRows['items']>()
  for (const item of rows.items) itemsBy.set(item.orderId, [...(itemsBy.get(item.orderId) ?? []), item])
  const shipmentsBy = new Map<string, StepRows['shipments']>()
  for (const ship of rows.shipments) shipmentsBy.set(ship.orderId, [...(shipmentsBy.get(ship.orderId) ?? []), ship])
  const plan: StepPlan = { updates: [], kept: 0, placed: 0, needToken: [] }
  for (const order of rows.orders) {
    if (!order.hasToken) plan.needToken.push(order.id)
    if (isStep(order.step)) {
      plan.kept++
      continue
    }
    const items = itemsBy.get(order.id) ?? []
    const shipments = shipmentsBy.get(order.id) ?? []
    const step = stepOfRows(order, items, shipments)
    if (step === 'placed') plan.placed++
    else plan.updates.push({ id: order.id, number: order.number, delivery: order.delivery, step, stepDays: knownDays(order.delivery, step, items, shipments) })
  }
  return plan
}

/** The lines the script prints: counts, and with `list` each order by number. Never a customer's anything. */
export function summaryLines(plan: StepPlan, renamed: number, list: boolean): string[] {
  const lines: string[] = []
  const total = plan.updates.length + plan.kept + plan.placed
  lines.push(`${total} orders: ${plan.updates.length} to set, ${plan.placed} read as Placed (nothing is written for those), ${plan.kept} already hold a step (left as they are)`)
  const counts = new Map<string, number>()
  for (const one of plan.updates) counts.set(STEP_LABELS[one.step], (counts.get(STEP_LABELS[one.step]) ?? 0) + 1)
  for (const [label, count] of counts) lines.push(`  ${label}: ${count}`)
  const withDays = plan.updates.filter((one) => Object.keys(one.stepDays).length > 0).length
  lines.push(`${withDays} of the ${plan.updates.length} have at least one known day`)
  if (list) {
    for (const one of [...plan.updates].sort((a, b) => a.number - b.number)) {
      const days = Object.entries(one.stepDays).map(([step, day]) => `${step} ${day}`).join(', ')
      lines.push(`  ${orderNumber(one.number)} (${one.delivery}): ${STEP_LABELS[one.step]}${days ? ` (${days})` : ''}`)
    }
  }
  lines.push(`${plan.needToken.length} orders have no receipt link: each gets a new one`)
  lines.push(`${renamed} order projects are not named as the order is now: each is renamed`)
  return lines
}
