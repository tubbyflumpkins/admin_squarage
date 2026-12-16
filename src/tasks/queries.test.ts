import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { listDoneTasks, listOpenTasks } from './queries'

// A stand-in database: the select records the columns it was asked for, and every query answers no rows
const fake = vi.hoisted(() => ({ columns: [] as Record<string, unknown>[] }))
vi.mock('@/db', () => {
  const chain: Record<string, unknown> = {}
  for (const step of ['from', 'leftJoin', 'where', 'orderBy', 'limit']) chain[step] = () => chain
  chain.then = (resolve: (rows: unknown[]) => unknown) => resolve([])
  return { db: { select: (columns: Record<string, unknown>) => (fake.columns.push(columns), chain) } }
})

const notesRead = () => new PgDialect().sqlToQuery(fake.columns.at(-1)!.notes as SQL).sql
const BLANKED = `case when exists (select 1 from orders o where o.project_id = "tasks"."project_id") then '' else "tasks"."notes" end`

beforeEach(() => {
  fake.columns = []
})

test("for a creator, the notes of a task in an order's project are blanked in the read, open and done", async () => {
  await listOpenTasks({ viewer: 'creator' })
  expect(notesRead()).toBe(BLANKED)
  await listDoneTasks({ viewer: 'creator' })
  expect(notesRead()).toBe(BLANKED)
})

test('for an admin, notes are read as they are', async () => {
  await listOpenTasks({ viewer: 'admin' })
  expect(notesRead()).toBe('"tasks"."notes"')
})

test('every row carries the order whose project holds it, and the order line whose build task it is', async () => {
  await listOpenTasks({ viewer: 'creator' })
  expect(Object.keys(fake.columns[0])).toEqual(expect.arrayContaining(['orderId', 'buildItemId']))
  expect((fake.columns[0].buildItemId as { name: string; table: unknown }).name).toBe('id')
})
