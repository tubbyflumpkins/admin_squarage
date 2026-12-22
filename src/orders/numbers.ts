import type { Day } from '@/kit/days'
import { lineCents, revenueCents } from './money'
import type { Order, OrderItem } from './order'
import { orderStatus } from './rules'

// The Numbers tab's sums, pure and client-safe. Revenue is the lines of paid orders that are not cancelled
// (quantity times price each; shipping and tax left out), less what Stripe refunded, counted in the month of the
// order's paid day; an order clearing or refunded in full adds nothing (countedLines). Spend is each expense
// that is money out, as a positive amount, in the month of its day.

/** One line of a paid, uncancelled order: the day its order was paid, its collection, where the order came from, its total. */
export type PaidLine = { paidDay: Day; collection: string; channel: string; cents: number; orderId: string }

/** One expense that is money out, as a positive amount, on its day. */
export type Spend = { day: Day; cents: number }

export type Breakdown = { name: string; cents: number; orders: number }

export type Numbers = {
  months: { month: number; revenueCents: number; expenseCents: number }[]
  byCollection: Breakdown[]
  byChannel: Breakdown[]
  revenueCents: number
  expenseCents: number
  orders: number
  averageCents: number
}

/** What countedLines reads of an order. */
export type CountedOrder = Pick<Order, 'id' | 'channel' | 'paidDay' | 'paidVia' | 'cancelled' | 'paymentPendingAt' | 'stripePaidCents' | 'refundedCents' | 'discountCents'> & {
  items: readonly Pick<OrderItem, 'collection' | 'quantity' | 'unitCents' | 'state'>[]
}

/**
 * What one order adds to Numbers, a PaidLine per line. Only an order to make or delivered counts: unpaid,
 * clearing, refunded in full and cancelled add nothing. Its lines add up to revenueCents of the lines alone
 * (shipping and tax are not revenue, so a refund comes off the lines, as a discount does), shared among them by their size, to the
 * cent: each line its rounded-down share, the cents left over to the largest remainders, the first line first.
 */
export function countedLines(order: CountedOrder): PaidLine[] {
  const status = orderStatus(order)
  if (status !== 'to_make' && status !== 'delivered') return []
  const paidDay = order.paidDay
  if (paidDay === null) return []
  const cents = order.items.map(lineCents)
  const subtotal = cents.reduce((sum, c) => sum + c, 0)
  const kept = revenueCents({ items: order.items, shippingCents: 0, taxCents: 0, discountCents: order.discountCents, paidVia: order.paidVia, refundedCents: order.refundedCents })
  const shares = kept === subtotal ? cents : shareOut(cents, subtotal, kept)
  return order.items.map((item, i) => ({ paidDay, collection: item.collection, channel: order.channel, cents: shares[i], orderId: order.id }))
}

/** `kept` (at most `whole`, the sum of `parts`) shared among the parts by their size, adding up to it exactly. */
function shareOut(parts: readonly number[], whole: number, kept: number): number[] {
  if (whole === 0) return parts.map(() => 0)
  // bigint: a part times kept can pass 2^53
  const exact = parts.map((part) => BigInt(part) * BigInt(kept))
  const shares = exact.map((x) => Number(x / BigInt(whole)))
  let left = kept - shares.reduce((sum, s) => sum + s, 0)
  const byRemainder = exact.map((x, i) => ({ i, rest: x % BigInt(whole) })).sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1))
  for (const { i } of byRemainder) {
    if (left === 0) break
    shares[i] += 1
    left -= 1
  }
  return shares
}

/** What an empty collection or channel is called. */
export const NOT_SET = 'Not set'

const yearOf = (day: Day) => Number(day.slice(0, 4))
const monthOf = (day: Day) => Number(day.slice(5, 7))

/** Sums by name, each with its distinct orders, largest first (a tie by name). */
function breakdown(lines: readonly PaidLine[], nameOf: (line: PaidLine) => string): Breakdown[] {
  const byName = new Map<string, { cents: number; orders: Set<string> }>()
  for (const line of lines) {
    const name = nameOf(line).trim() || NOT_SET
    const entry = byName.get(name) ?? { cents: 0, orders: new Set<string>() }
    entry.cents += line.cents
    entry.orders.add(line.orderId)
    byName.set(name, entry)
  }
  return [...byName]
    .map(([name, { cents, orders }]) => ({ name, cents, orders: orders.size }))
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name))
}

/** A year's numbers: twelve months of revenue beside spend, by collection, by channel, and the totals. */
export function numbersFor(year: number, lines: readonly PaidLine[], spend: readonly Spend[]): Numbers {
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, revenueCents: 0, expenseCents: 0 }))
  const inYear = lines.filter((line) => yearOf(line.paidDay) === year)
  for (const line of inYear) months[monthOf(line.paidDay) - 1].revenueCents += line.cents
  for (const out of spend) if (yearOf(out.day) === year) months[monthOf(out.day) - 1].expenseCents += out.cents
  const revenueCents = months.reduce((sum, m) => sum + m.revenueCents, 0)
  const orders = new Set(inYear.map((line) => line.orderId)).size
  return {
    months,
    byCollection: breakdown(inYear, (line) => line.collection),
    byChannel: breakdown(inYear, (line) => line.channel),
    revenueCents,
    expenseCents: months.reduce((sum, m) => sum + m.expenseCents, 0),
    orders,
    averageCents: orders === 0 ? 0 : Math.round(revenueCents / orders),
  }
}

/** The revenue and distinct orders of the month `day` is in: Home's Sales this month. */
export function monthSales(lines: readonly PaidLine[], day: Day): { revenueCents: number; orders: number } {
  const month = day.slice(0, 7)
  const { revenueCents, orders } = numbersFor(yearOf(day), lines.filter((line) => line.paidDay.slice(0, 7) === month), [])
  return { revenueCents, orders }
}

/** The years Numbers offers: every year with a paid order or an expense, and this year, newest first, once each. */
export function yearsFor(orderYears: readonly number[], expenseYears: readonly number[], thisYear: number): number[] {
  return [...new Set([...orderYears, ...expenseYears, thisYear])].sort((a, b) => b - a)
}

/** The year asked for in the address, only when it is four digits and in the list; otherwise the newest. */
export function pickYear(asked: string | string[] | undefined, years: readonly number[]): number {
  if (typeof asked === 'string' && /^\d{4}$/.test(asked) && years.includes(Number(asked))) return Number(asked)
  return years[0]
}
