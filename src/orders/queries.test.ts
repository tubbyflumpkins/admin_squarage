import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { getBuildOrder } from './queries'

// A stand-in database: each select answers the next queued rows (the order's, then its lines'), and records
// what it was asked to match
const fake = vi.hoisted(() => ({ results: [] as unknown[][], wheres: [] as unknown[] }))
vi.mock('@/db', () => {
  const select = () => {
    const chain: Record<string, unknown> = {}
    for (const step of ['from', 'leftJoin', 'orderBy', 'limit']) chain[step] = () => chain
    chain.where = (condition: unknown) => (fake.wheres.push(condition), chain)
    chain.then = (resolve: (rows: unknown[]) => unknown) => resolve(fake.results.shift() ?? [])
    return chain
  }
  return { db: { select } }
})

const where = (at: number) => new PgDialect().sqlToQuery(fake.wheres[at] as SQL)
const order = { id: 'o1', projectId: 'p1', paidDay: '2026-12-05', dueDay: '2027-01-04', cancelledAt: null }
const line = { id: 'i1', title: 'Chuck', quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskDone: false }

beforeEach(() => {
  fake.results = []
  fake.wheres = []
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
