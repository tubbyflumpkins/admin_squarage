import { compareDays, dayOfInstant, formatDay, type Day } from '@/kit/days'
import { formatMoney } from '@/kit/money'
import { REFUND_CHOICE, REFUND_STRAY_CHOICE } from '@/payments/refund'
import { DELIVERY_LABELS, type Delivery, type Order, type OrderStep, type OrderSummary } from './order'
import { HAND_PAID_VIAS, NO_ITEMS, paidLine, refundedInFull, whenDay } from './rules'
import { STEPS_FOR, STEP_LABELS, STEP_RANK, isDone } from './steps'

// The Orders list: its tabs, its groups, and what a row says and offers. Pure and client-safe.

/** A tag's colour: the kit's Pill tones. */
type Tone = 'neutral' | 'green' | 'orange' | 'blue'

/**
 * An order's money, beside its step and never one: paid, not paid, a bank payment on its way, part of it refunded,
 * or all of it. The one set of words and colours: the list's tag, the order page's header and its Receipt card.
 * A part refund is green: the order is still a paid one, and its words say the rest.
 */
export type MoneyMark = OrderSummary['money']
export const MONEY_LABELS: Record<MoneyMark, string> = { paid: 'Paid', unpaid: 'Unpaid', clearing: 'Payment clearing', part_refunded: 'Part refunded', refunded: 'Refunded' }
export const MONEY_TONES: Record<MoneyMark, Tone> = { paid: 'green', unpaid: 'orange', clearing: 'orange', part_refunded: 'green', refunded: 'neutral' }

/**
 * A step's colour on the list: gray while nothing has started, blue while it is being made or is on its way (or
 * waits to be picked up), orange for built (made, and waiting on the studio to send it or hand it over), green
 * once the customer has it.
 */
export const STEP_TONES: Record<OrderStep, Tone> = {
  placed: 'neutral', in_production: 'blue', built: 'orange', shipped: 'blue', ready_for_pickup: 'blue', delivered: 'green', picked_up: 'green',
}

type MoneyOrder = Pick<Order, 'paidDay' | 'paidVia' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents'>

/**
 * Not paid is clearing while a bank payment is on its way, else unpaid. Paid is refunded once Stripe gave all of
 * its payment back, part refunded once it gave some, else paid. A refund of a stray payment (money Stripe took on
 * an order paid another way) is not the order's, and changes nothing here.
 */
export function moneyMarkOf(order: MoneyOrder): MoneyMark {
  if (order.paidDay === null) return order.paymentPendingAt !== null ? 'clearing' : 'unpaid'
  if (refundedInFull(order)) return 'refunded'
  return order.paidVia === 'stripe' && (order.refundedCents ?? 0) > 0 ? 'part_refunded' : 'paid'
}

const cents = (amount: number) => formatMoney(amount, { cents: 'always' })

/**
 * The order's money in one plain line, said under its mark (the Receipt card): how and when it was paid, that it
 * is not, when a bank payment started, and what was refunded: of how much while it is a part, and when once it is
 * all. `refundedDay` is the day the last refund was recorded, when that is known.
 */
export function moneyLine(order: MoneyOrder & Pick<Order, 'cancelled'>, today: Day, refundedDay: Day | null): string {
  const mark = moneyMarkOf(order)
  if (order.paidDay === null) {
    if (mark === 'clearing' && order.paymentPendingAt) return `A bank payment started ${whenDay(dayOfInstant(order.paymentPendingAt), today)}. It has not cleared yet.`
    return order.cancelled ? 'Not paid.' : 'Not paid yet.'
  }
  const paid = `${paidLine(order.paidDay, order.paidVia, today)}.`
  const refunded = order.refundedCents ?? 0
  if (mark === 'part_refunded') return `${paid} Refunded ${cents(refunded)} of ${cents(order.stripePaidCents ?? 0)}.`
  if (mark === 'refunded') return `${paid} Refunded ${cents(refunded)}${refundedDay ? ` ${whenDay(refundedDay, today)}` : ''}.`
  return paid
}

/** Whether an order still owes money: not paid, a bank payment on its way included. */
export function owesMoney(order: Pick<OrderSummary, 'money'>): boolean {
  return order.money === 'unpaid' || order.money === 'clearing'
}

export const LIST_TABS = ['open', 'done', 'cancelled'] as const
export type ListTab = (typeof LIST_TABS)[number]
export const TAB_LABELS: Record<ListTab, string> = { open: 'Open', done: 'Done', cancelled: 'Cancelled' }

/** The tab asked for in the address, or Open for anything else (an old address of the Unpaid tab too). */
export function pickTab(asked: unknown): ListTab {
  return (LIST_TABS as readonly unknown[]).includes(asked) ? (asked as ListTab) : 'open'
}

type TabOrder = Pick<OrderSummary, 'cancelled' | 'step' | 'money'>

/**
 * Whether an order is on a tab; every order is on exactly one. Cancelled is its own. Done is an order handed
 * over AND paid for. Open is every other: one not handed over yet, and one that still owes money whatever its
 * step, so an order delivered and not paid stays in Open until it is paid.
 */
export function inTab(order: TabOrder, tab: ListTab): boolean {
  if (tab === 'cancelled') return order.cancelled
  if (order.cancelled) return false
  const done = isDone(order.step) && !owesMoney(order)
  return done === (tab === 'done')
}

/** How many orders each tab holds. */
export function tabCounts(orders: readonly TabOrder[]): Record<ListTab, number> {
  const counts: Record<ListTab, number> = { open: 0, done: 0, cancelled: 0 }
  for (const order of orders) for (const tab of LIST_TABS) if (inTab(order, tab)) counts[tab] += 1
  return counts
}

// The groups of Open, in the order an order moves through them. The last two hold only orders handed over and not paid
const STEP_GROUPS: readonly OrderStep[] = ['placed', 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up']

type Sorted = Pick<OrderSummary, 'number' | 'step' | 'stepDays' | 'placedDay' | 'paidDay' | 'dueDay'>

/** The day an order is handed over, as far as it is known: the step's own day, else the day it was paid, else placed. */
const doneDay = (order: Sorted): Day => order.stepDays[order.step] ?? order.paidDay ?? order.placedDay

/**
 * A tab's groups, every one returned (the List leaves out an empty one). Open is grouped by step, the oldest
 * build-by day first (an order with none by the day it was placed), then by number. Done and Cancelled are one
 * group each, newest first.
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

type HandPaidVia = (typeof HAND_PAID_VIAS)[number]

/** A way an order was paid by hand, as it is said after an amount: "$1,200 by cash". */
export const PAY_WAY_WORDS: Record<HandPaidVia, string> = { shopify: 'by Shopify', cash: 'by cash', transfer: 'by transfer', other: 'another way' }

/** A way an order was paid by hand, as the row's money menu offers it: "Paid by cash". */
export const PAY_CHOICE_LABELS: Record<HandPaidVia, string> = { shopify: `Paid ${PAY_WAY_WORDS.shopify}`, cash: `Paid ${PAY_WAY_WORDS.cash}`, transfer: `Paid ${PAY_WAY_WORDS.transfer}`, other: `Paid ${PAY_WAY_WORDS.other}` }

/**
 * What picking a choice of the money menu does: pays the order this way today (asked first when `final`: the
 * payment could not be taken back), or opens the order page's own question first.
 */
export type MoneyAct = { kind: 'pay'; via: HandPaidVia; final: boolean } | { kind: 'ask_pay' } | { kind: 'ask_unpay' } | { kind: 'ask_refund' }
export type MoneyChoice = { key: string; label: string; tone: Tone; current: boolean; act: MoneyAct | null }

const NO_MENU: { choices: MoneyChoice[]; note: string | null } = { choices: [], note: null }

/**
 * What a row's money tag offers: what the order's own page does, and nothing it refuses. The first choice is
 * what the tag says, marked. With no choices the tag is drawn plain, with no menu.
 *
 * - Not paid: the ways an order is paid by hand (the page's Mark paid, its day today), each saved at the pick.
 *   When the payment could not be taken back (`payIsFinal`: Not paid after all would be refused after it), each
 *   asks once first instead, and says so with three dots.
 * - A bank payment clearing: "Mark paid...", which asks first (the page's own dialog and its question).
 * - Either, with no items: nothing to pick, and `note` says why in the action's own words (NO_ITEMS).
 * - Paid, or refunded in full: "Not paid after all...", asked first in the page's own dialog. Not while Stripe
 *   holds its money (`stripeHolds`): the only way back from that is a refund.
 * - Stripe holds money on the order that can be given back (`refundLeftCents`; null while payments are not
 *   connected): "Refund...", asked first in the page's own dialog (RefundDialog). Of a stray payment
 *   (`refundStray`: Stripe took money on an order paid by hand, or on one not paid) the choice reads "Refund
 *   Stripe payment...", so it never reads as refunding the cash; on an order not paid it comes after the ways
 *   to pay it.
 * - Cancelled: nothing (a cancelled order is refunded from its page).
 */
export function moneyMenu(order: Pick<OrderSummary, 'money' | 'cancelled' | 'itemsLine' | 'stripeHolds' | 'payIsFinal' | 'refundLeftCents' | 'refundStray'>): { choices: MoneyChoice[]; note: string | null } {
  if (order.cancelled) return NO_MENU
  const current: MoneyChoice = { key: order.money, label: MONEY_LABELS[order.money], tone: MONEY_TONES[order.money], current: true, act: null }
  // Stripe holds money the row can give back: of the order's own payment, or of a stray one, whose choice says so
  const refund: MoneyChoice[] =
    order.refundLeftCents === null ? [] : [{ key: 'ask_refund', label: order.refundStray ? REFUND_STRAY_CHOICE : REFUND_CHOICE, tone: MONEY_TONES.refunded, current: false, act: { kind: 'ask_refund' } }]
  if (owesMoney(order)) {
    if (order.itemsLine === '') return { choices: [current, ...refund], note: NO_ITEMS }
    if (order.money === 'clearing') return { choices: [current, { key: 'ask_pay', label: 'Mark paid...', tone: MONEY_TONES.paid, current: false, act: { kind: 'ask_pay' } }], note: null }
    const final = order.payIsFinal
    const ways = HAND_PAID_VIAS.map((via): MoneyChoice => ({ key: via, label: final ? `${PAY_CHOICE_LABELS[via]}...` : PAY_CHOICE_LABELS[via], tone: MONEY_TONES.paid, current: false, act: { kind: 'pay', via, final } }))
    return { choices: [current, ...ways, ...refund], note: null }
  }
  if (order.stripeHolds) return refund.length === 0 ? NO_MENU : { choices: [current, ...refund], note: null }
  return { choices: [current, { key: 'ask_unpay', label: 'Not paid after all...', tone: MONEY_TONES.unpaid, current: false, act: { kind: 'ask_unpay' } }], note: null }
}
