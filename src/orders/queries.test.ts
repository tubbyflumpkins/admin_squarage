import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { getBuildOrder, listPaidLines, listSchedule, listToBuild, orderYears } from './queries'

// A stand-in database: each select answers the next queued rows (the order's, then its lines'), and records
// what it was asked to match
const fake = vi.hoisted(() => ({ results: [] as unknown[][], wheres: [] as unknown[], orders: [] as unknown[][], limits: [] as unknown[] }))
vi.mock('@/db', () => {
  const select = () => {
    const chain: Record<string, unknown> = {}
    for (const step of ['from', 'leftJoin', 'innerJoin']) chain[step] = () => chain
    chain.where = (condition: unknown) => (fake.wheres.push(condition), chain)
    chain.orderBy = (...by: unknown[]) => (fake.orders.push(by), chain)
    chain.limit = (count: unknown) => (fake.limits.push(count), chain)
    chain.then = (resolve: (rows: unknown[]) => unknown) => resolve(fake.results.shift() ?? [])
    return chain
  }
  return { db: { select, selectDistinct: select } }
})

const where = (at: number) => new PgDialect().sqlToQuery(fake.wheres[at] as SQL)
const order = { id: 'o1', projectId: 'p1', paidDay: '2026-12-05', dueDay: '2027-01-04', cancelledAt: null }
const line = { id: 'i1', title: 'Chuck', quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskDone: false }

beforeEach(() => {
  fake.results = []
  fake.wheres = []
  fake.orders = []
  fake.limits = []
})

test('an order as the plan reads it: each line says whether it has a task, and whether that task is open', async () => {
  fake.results = [[order], [line, { ...line, id: 'i2', taskId: 't2', taskDone: false }, { ...line, id: 'i3', taskId: 't3', taskDone: true }]]
  const read = await getBuildOrder({ orderId: 'o1' })
  expect(read).toMatchObject({ id: 'o1', projectId: 'p1', paidDay: '2026-12-05', dueDay: '2027-01-04', cancelled: false })
  expect(read?.items.map((item) => [item.id, item.taskId, item.taskOpen])).toEqual([['i1', null, null], ['i2', 't2', true], ['i3', 't3', false]])
  expect(read?.items[0]).toEqual({ id: 'i1', title: 'Chuck', quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskOpen: null })
})

test('a cancelled order reads as cancelled; no order reads as null', async () => {
  fake.results = [[{ ...order, cancelledAt: new Date() }], []]
  expect(await getBuildOrder({ orderId: 'o1' })).toMatchObject({ cancelled: true, items: [] })
  fake.results = [[], []]
  expect(await getBuildOrder({ orderId: 'gone' })).toBeNull()
})

test('asked by a line, it reads the order that line belongs to, and every line of it', async () => {
  fake.results = [[order], [line]]
  await getBuildOrder({ itemId: 'i1' })
  expect(where(0)).toEqual({ sql: '"orders"."id" = (select line.order_id from order_items line where line.id = $1)', params: ['i1'], typings: ['none'] })
  expect(where(1).sql).toBe('"order_items"."order_id" = (select line.order_id from order_items line where line.id = $1)')
})

// The Schedule: every line of a paid order that is not cancelled

const dialect = new PgDialect()
const orderedBy = (at: number) => fake.orders[at].map((by) => dialect.sqlToQuery(by as SQL).sql)
/** A line as the Schedule gets it, and as the database answers it (its order paid in cash: Stripe never touched it). */
const line0 = {
  itemId: 'i1', orderId: 'o1', orderNumber: 23, customerName: 'Sarah K.', title: 'Mateo chair', quantity: 4, fromStock: false, state: 'to_build',
  paidDay: '2026-12-05', dueDay: '2027-01-04',
}
const scheduled = { ...line0, paidVia: 'cash', stripePaidCents: null, refundedCents: null }
const shown = (over: Partial<typeof line0> = {}) => ({ ...line0, ...over, refunded: false })
const LIVE = '"orders"."paid_day" is not null and "orders"."due_day" is not null and "orders"."cancelled_at" is null'
const BY_DUE = ['"orders"."due_day" asc', '"orders"."number" asc', '"order_items"."position" asc', '"order_items"."created_at" asc']

test('the schedule: lines not delivered by due day then order number, and the 30 delivered lines most recently paid', async () => {
  fake.results = [[scheduled, { ...scheduled, itemId: 'i2', fromStock: true, state: 'ready' }], [{ ...scheduled, itemId: 'i3', state: 'delivered' }]]
  const schedule = await listSchedule()
  expect(schedule.toMake).toEqual([shown(), shown({ itemId: 'i2', fromStock: true, state: 'ready' })])
  expect(schedule.delivered).toEqual([shown({ itemId: 'i3', state: 'delivered' })])
  // to make: paid, not cancelled, anything but delivered, every one of them
  expect(where(0)).toMatchObject({ sql: `(${LIVE} and "order_items"."state" <> $1)`, params: ['delivered'] })
  expect(orderedBy(0)).toEqual(BY_DUE)
  // delivered: the same orders' delivered lines, newest paid first, thirty at most
  expect(where(1)).toMatchObject({ sql: `(${LIVE} and "order_items"."state" = $1)`, params: ['delivered'] })
  expect(orderedBy(1)).toEqual(['"orders"."paid_day" desc', '"orders"."number" desc', '"order_items"."position" asc', '"order_items"."created_at" asc'])
  expect(fake.limits).toEqual([30])
})

test('to build: the first few lines of the schedule still to build or being built', async () => {
  fake.results = [[scheduled]]
  expect(await listToBuild(5)).toEqual([shown()])
  expect(where(0)).toMatchObject({ sql: `(${LIVE} and "order_items"."state" in ($1, $2))`, params: ['to_build', 'building'] })
  expect(orderedBy(0)).toEqual(BY_DUE)
  expect(fake.limits).toEqual([5])
})

test('a line whose order has no paid day or due day is left out, should one ever be read', async () => {
  fake.results = [[{ ...scheduled, dueDay: null }, scheduled], []]
  expect((await listSchedule()).toMake).toEqual([shown()])
})

test('a line of an order Stripe refunded in full stays on the schedule, marked refunded; a part refund or a stray one is not', async () => {
  const stripe = { paidVia: 'stripe', stripePaidCents: 45_000 }
  fake.results = [[
    { ...scheduled, ...stripe, itemId: 'a', refundedCents: 45_000 },
    { ...scheduled, ...stripe, itemId: 'b', refundedCents: 44_999 },
    { ...scheduled, itemId: 'c', paidVia: 'transfer', stripePaidCents: 45_000, refundedCents: 45_000 },
  ], []]
  expect((await listSchedule()).toMake.map((row) => [row.itemId, row.refunded])).toEqual([['a', true], ['b', false], ['c', false]])
})

// Numbers: the lines of paid orders that are not cancelled

test('paid lines: every line of a paid order that is not cancelled, its total quantity times price each, shipping and tax left out', async () => {
  fake.results = [[
    { paidDay: '2026-12-05', collection: 'Warped', channel: 'Website', quantity: 4, unitCents: 20000, orderId: 'o1' },
    { paidDay: '2026-12-05', collection: '', channel: 'Website', quantity: 1, unitCents: 45000, orderId: 'o1' },
  ]]
  expect(await listPaidLines()).toEqual([
    { paidDay: '2026-12-05', collection: 'Warped', channel: 'Website', cents: 80000, orderId: 'o1' },
    { paidDay: '2026-12-05', collection: '', channel: 'Website', cents: 45000, orderId: 'o1' },
  ])
  expect(where(0)).toMatchObject({ sql: '("orders"."paid_day" is not null and "orders"."cancelled_at" is null)', params: [] })
})

test('paid lines after Stripe: a part refund comes off its order\'s lines, an order refunded in full is left out', async () => {
  const stripe = { paidDay: '2026-12-05', channel: 'Website', paidVia: 'stripe', paymentPendingAt: null, state: 'to_build' }
  fake.results = [[
    { ...stripe, collection: 'Warped', quantity: 1, unitCents: 60000, orderId: 'o1', stripePaidCents: 100000, refundedCents: 10000 },
    { ...stripe, collection: 'Posé', quantity: 1, unitCents: 40000, orderId: 'o1', stripePaidCents: 100000, refundedCents: 10000 },
    { ...stripe, collection: 'Tiled', quantity: 1, unitCents: 50000, orderId: 'o2', stripePaidCents: 50000, refundedCents: 50000 },
    { ...stripe, collection: 'Tiled', quantity: 2, unitCents: 1000, orderId: 'o3', stripePaidCents: 2000, refundedCents: null },
  ]]
  expect(await listPaidLines()).toEqual([
    { paidDay: '2026-12-05', collection: 'Warped', channel: 'Website', cents: 54000, orderId: 'o1' },
    { paidDay: '2026-12-05', collection: 'Posé', channel: 'Website', cents: 36000, orderId: 'o1' },
    { paidDay: '2026-12-05', collection: 'Tiled', channel: 'Website', cents: 2000, orderId: 'o3' },
  ])
})

test('order years: the years a paid order that is not cancelled was paid in, newest first', async () => {
  fake.results = [[{ year: 2025 }, { year: 2026 }]]
  expect(await orderYears()).toEqual([2026, 2025])
  expect(where(0)).toMatchObject({ sql: '("orders"."paid_day" is not null and "orders"."cancelled_at" is null)', params: [] })
})
