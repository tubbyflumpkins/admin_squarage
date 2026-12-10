import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { getEvent, listEvents } from './queries'

// A stand-in database: the select records the columns it was asked for, and every query answers no rows
const fake = vi.hoisted(() => ({ columns: [] as Record<string, unknown>[] }))
vi.mock('@/db', () => {
  const chain: Record<string, unknown> = {}
  for (const step of ['from', 'leftJoin', 'where', 'orderBy', 'limit']) chain[step] = () => chain
  chain.then = (resolve: (rows: unknown[]) => unknown) => resolve([])
  return { db: { select: (columns: Record<string, unknown>) => (fake.columns.push(columns), chain) } }
})

const read = (key: 'notes' | 'location') => new PgDialect().sqlToQuery(fake.columns.at(-1)![key] as SQL).sql
const blanked = (column: string) => `case when exists (select 1 from orders o where o.project_id = "events"."project_id") then '' else "events"."${column}" end`

beforeEach(() => {
  fake.columns = []
})

test("for a creator, an event in an order's project has its place and notes blanked in the read", async () => {
  await listEvents('2026-12-01', '2026-12-31', 'creator')
  expect(read('notes')).toBe(blanked('notes'))
  expect(read('location')).toBe(blanked('location'))
  await getEvent('e1', 'creator')
  expect(read('notes')).toBe(blanked('notes'))
  expect(read('location')).toBe(blanked('location'))
})

test('for an admin, the place and notes are read as they are', async () => {
  await listEvents('2026-12-01', '2026-12-31', 'admin')
  expect(read('notes')).toBe('"events"."notes"')
  expect(read('location')).toBe('"events"."location"')
})
