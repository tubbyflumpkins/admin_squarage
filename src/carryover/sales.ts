/**
 * The old sales tracker's rows (`sales`, with `sale_subtasks`) as orders, or the reason a group is not carried.
 * One old row is one item: several rows typed for one customer on one day are one order with a line each.
 * Pure, but for the new rows' ids (random, made here because a line and its build task name each other). Times
 * come in as ISO strings read from the old zoneless timestamps, which hold UTC wall clock.
 *
 * What it makes is already what the build-task rule wants (planBuildTasks, and its SQL twin the reconcile that
 * every later order write runs): a delivered order's lines have no task, a cancelled order is unpaid with none,
 * and each line of an open order points at an open build task made with it.
 */
import type { Day } from '@/kit/days'
import { buildTaskTitle } from '@/orders/buildTasks'
import { MAX_ORDER_CENTS, lineCents } from '@/orders/money'
import type { PaidLine } from '@/orders/numbers'
import type { Delivery, ItemState } from '@/orders/order'
import { dueDayFor } from '@/orders/rules'
import { notesOf } from './todos'

/** An old `sales` row with what it points at, as the carry-over reads it. `placedAt` and `createdAt`: ISO, UTC. */
export type OldSale = {
  id: string
  /** The customer's name: never printed. */
  name: string
  productName: string | null
  collectionName: string | null
  colorName: string | null
  revenueCents: number | null
  placedAt: string
  createdAt: string
  deliveryMethod: string
  channelName: string | null
  status: string
  notes: string | null
  subtasks: { text: string; completed: boolean }[]
}

/** One order to write, with its project, lines and tasks. Instants are ISO strings; the number is the database's. */
export type NewLegacyOrder = {
  order: {
    id: string
    source: 'legacy'
    customerName: string
    customerEmail: ''
    delivery: Delivery
    address: ''
    channel: string
    shippingCents: 0
    taxCents: 0
    placedDay: Day
    paidDay: Day | null
    paidVia: null
    dueDay: Day | null
    cancelledAt: string | null
    projectId: string
    legacySaleId: string
    createdAt: string
    updatedAt: string
  }
  project: { id: string; notes: string }
  items: {
    id: string
    orderId: string
    position: number
    title: string
    collection: string
    quantity: 1
    unitCents: number
    fromStock: false
    state: ItemState
    taskId: string | null
    legacySaleId: string
    createdAt: string
    updatedAt: string
  }[]
  /** A line's build task (`itemId` set, the line's `taskId` is its id), or a subtask's to-do (`itemId` null). */
  tasks: { id: string; title: string; ownerId: string | null; dueDay: Day | null; completed: boolean; itemId: string | null }[]
}

function instant(value: string): string | null {
  const at = new Date(value)
  return value === '' || Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/**
 * The day that was typed: the UTC date of the stored instant. The old admin wrote local noon from its desktop
 * forms (19:00 or 20:00 UTC) and midnight UTC from its phone picker; either way the UTC date is the typed day.
 */
export function typedDayOf(placedAt: string): Day | null {
  return instant(placedAt)?.slice(0, 10) ?? null
}

/** Noon UTC of a day, as an instant: when a dead sale is taken to have been cancelled, or a subtask finished. */
export function noonUtc(day: Day): string {
  return `${day}T12:00:00.000Z`
}

/** The name a collection's `available_colors` (`{ value: hex, name }[]`) gives a hex, whatever its case; null when it has none. */
export function colourNameOf(colours: unknown, hex: string | null): string | null {
  if (hex === null || !Array.isArray(colours)) return null
  const wanted = hex.trim().toLowerCase()
  for (const colour of colours) {
    if (typeof colour !== 'object' || colour === null) continue
    const { value, name } = colour as { value?: unknown; name?: unknown }
    if (typeof value === 'string' && typeof name === 'string' && value.trim().toLowerCase() === wanted) return name.trim() || null
  }
  return null
}

/** A line's title: the product's name, then its colour's when it has one. Null without a product. */
export function lineTitleOf(sale: Pick<OldSale, 'productName' | 'colorName'>): string | null {
  const product = sale.productName?.trim() ?? ''
  if (product === '') return null
  const colour = sale.colorName?.trim() ?? ''
  return colour === '' ? product : `${product}, ${colour}`
}

const typedAt = (sale: OldSale) => Date.parse(sale.createdAt) || 0

/**
 * The sales as orders-to-be: the same name (trimmed, without case), typed day, status, delivery method and
 * channel are one group. A group's sales come oldest typed first; the groups by typed day, then by the earliest
 * time one of theirs was typed in.
 */
export function groupSales(sales: readonly OldSale[]): OldSale[][] {
  const groups = new Map<string, OldSale[]>()
  for (const sale of sales) {
    const key = JSON.stringify([sale.name.trim().toLowerCase(), typedDayOf(sale.placedAt) ?? sale.placedAt, sale.status, sale.deliveryMethod, sale.channelName])
    groups.set(key, [...(groups.get(key) ?? []), sale])
  }
  const oldestFirst = (a: OldSale, b: OldSale) => typedAt(a) - typedAt(b) || a.id.localeCompare(b.id)
  const dayOf = (group: OldSale[]) => typedDayOf(group[0].placedAt) ?? ''
  return [...groups.values()]
    .map((group) => [...group].sort(oldestFirst))
    .sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || oldestFirst(a[0], b[0]))
}

/** What each old status is as an order: whether it is paid and cancelled, and the state of its lines. Only an open one has build tasks. */
const STATUSES: Record<string, { paid: boolean; cancelled: boolean; state: ItemState; open: boolean }> = {
  fulfilled: { paid: true, cancelled: false, state: 'delivered', open: false },
  dead: { paid: false, cancelled: true, state: 'to_build', open: false },
  in_progress: { paid: true, cancelled: false, state: 'building', open: true },
  not_started: { paid: true, cancelled: false, state: 'to_build', open: true },
}

/** Whether a sale is still to be made (in progress or not started): the ones that get build tasks. */
export function isOpenSale(sale: Pick<OldSale, 'status'>): boolean {
  return STATUSES[sale.status]?.open === true
}

const DELIVERY: Record<string, Delivery> = { shipping: 'shipping', local: 'local_delivery' }

/**
 * One group (groupSales) as an order with a line per sale, or why it is skipped. `leadDays` is the lead time and
 * `buildOwnerId` who build tasks go to, both as Settings has them.
 */
export function mapSaleGroup(group: readonly OldSale[], opts: { leadDays: number; buildOwnerId: string | null }): { order: NewLegacyOrder } | { skip: string } {
  const first = group[0]
  const customerName = first.name.trim()
  if (customerName === '') return { skip: 'no name' }
  const status = STATUSES[first.status]
  if (!status) return { skip: `status ${JSON.stringify(first.status)}` }
  const delivery = DELIVERY[first.deliveryMethod]
  if (!delivery) return { skip: `delivery method ${JSON.stringify(first.deliveryMethod)}` }
  const day = typedDayOf(first.placedAt)
  if (!day) return { skip: 'unreadable placement date' }

  const orderId = crypto.randomUUID()
  const dueDay = status.paid ? dueDayFor(day, opts.leadDays) : null
  const items: NewLegacyOrder['items'] = []
  const tasks: NewLegacyOrder['tasks'] = []
  const todos: NewLegacyOrder['tasks'] = []
  const notes: string[] = []
  for (const [position, sale] of group.entries()) {
    const title = lineTitleOf(sale)
    if (title === null) return { skip: `no product on ${sale.id}` }
    const unitCents = sale.revenueCents ?? 0
    if (!Number.isInteger(unitCents) || unitCents < 0 || unitCents > MAX_ORDER_CENTS) return { skip: `an amount an order cannot hold on ${sale.id}` }
    const createdAt = instant(sale.createdAt)
    if (!createdAt) return { skip: 'unreadable created time' }
    const item: NewLegacyOrder['items'][number] = {
      id: crypto.randomUUID(), orderId, position, title, collection: sale.collectionName?.trim() ?? '', quantity: 1, unitCents, fromStock: false,
      state: status.state, taskId: null, legacySaleId: sale.id, createdAt, updatedAt: createdAt,
    }
    if (status.open && dueDay) {
      // The build task the reconcile would make for this line: made with it, so the line never points at an older task
      item.taskId = crypto.randomUUID()
      tasks.push({ id: item.taskId, title: buildTaskTitle(item), ownerId: opts.buildOwnerId, dueDay, completed: false, itemId: item.id })
    }
    items.push(item)
    // An open sale's subtasks are to-dos in its project; a closed one's are lines under its notes
    notes.push(notesOf(sale.notes, status.open ? [] : sale.subtasks))
    if (status.open) {
      for (const subtask of sale.subtasks) {
        const text = subtask.text.replace(/\s+/g, ' ').trim()
        if (text !== '') todos.push({ id: crypto.randomUUID(), title: text, ownerId: null, dueDay: null, completed: subtask.completed, itemId: null })
      }
    }
  }
  if (items.reduce((sum, item) => sum + lineCents(item), 0) > MAX_ORDER_CENTS) return { skip: 'a total an order cannot hold' }

  const projectId = crypto.randomUUID()
  const createdAt = items[0].createdAt
  return {
    order: {
      order: {
        id: orderId,
        source: 'legacy',
        customerName,
        customerEmail: '',
        delivery,
        address: '',
        channel: first.channelName?.trim() ?? '',
        shippingCents: 0,
        taxCents: 0,
        placedDay: day,
        paidDay: status.paid ? day : null,
        paidVia: null,
        dueDay,
        cancelledAt: status.cancelled ? noonUtc(day) : null,
        projectId,
        legacySaleId: first.id,
        createdAt,
        updatedAt: createdAt,
      },
      project: { id: projectId, notes: notes.filter((block) => block !== '').join('\n\n') },
      items,
      tasks: [...tasks, ...todos],
    },
  }
}

/**
 * The orders' lines as Numbers reads them (listPaidLines): only of an order that is paid and not cancelled, on
 * the day it was paid, quantity times price each. The script sums its revenue from these through numbersFor,
 * the page's own rule.
 */
export function paidLinesOf(orders: readonly NewLegacyOrder[]): PaidLine[] {
  return orders.flatMap(({ order, items }) => {
    const { paidDay } = order
    if (paidDay === null || order.cancelledAt !== null) return []
    return items.map((item) => ({ paidDay, collection: item.collection, channel: order.channel, cents: lineCents(item), orderId: order.id }))
  })
}
