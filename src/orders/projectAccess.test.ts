import { PgDialect } from 'drizzle-orm/pg-core'
import { events, tasks } from '@/db/schema'
import { hiddenInOrderProject, mayWriteInProject, orderProjectAccess } from './projectAccess'

// A stand-in database client: the one select answers `rows`, and records what it was asked
const fake = vi.hoisted(() => ({ rows: [] as unknown[], asked: [] as unknown[][] }))
vi.mock('@/db', () => {
  const query = {
    select: (...args: unknown[]) => (fake.asked.push(['select', ...args]), query),
    from: (...args: unknown[]) => (fake.asked.push(['from', ...args]), query),
    where: (...args: unknown[]) => (fake.asked.push(['where', ...args]), query),
    limit: async () => fake.rows,
  }
  return { db: query }
})

beforeEach(() => {
  fake.rows = []
  fake.asked = []
})

test("a project no order owns: no order, and anyone may write in it", async () => {
  expect(await orderProjectAccess('p1', 'creator')).toEqual({ orderId: null, mayWrite: true })
  expect(await orderProjectAccess('p1', 'admin')).toEqual({ orderId: null, mayWrite: true })
})

test("an order's project: its order, and only a role that can see orders may write in it", async () => {
  fake.rows = [{ id: 'o1' }]
  expect(await orderProjectAccess('p-order', 'creator')).toEqual({ orderId: 'o1', mayWrite: false })
  expect(await orderProjectAccess('p-order', 'admin')).toEqual({ orderId: 'o1', mayWrite: true })
})

test('it reads the orders table by project', async () => {
  await orderProjectAccess('p1', 'creator')
  const where = fake.asked.find((step) => step[0] === 'where')![1]
  const query = new PgDialect().sqlToQuery(where as never)
  expect(query.sql).toContain('"orders"."project_id" = $1')
  expect(query.params).toEqual(['p1'])
})

test('mayWriteInProject: no project asks nothing and allows; an order\'s project follows the role', async () => {
  expect(await mayWriteInProject(null, 'creator')).toBe(true)
  expect(await mayWriteInProject(undefined, 'creator')).toBe(true)
  expect(fake.asked).toEqual([])
  fake.rows = [{ id: 'o1' }]
  expect(await mayWriteInProject('p-order', 'creator')).toBe(false)
  expect(await mayWriteInProject('p-order', 'admin')).toBe(true)
})

const rendered = (fragment: ReturnType<typeof hiddenInOrderProject>) => new PgDialect().sqlToQuery(fragment).sql

test("for a role that cannot see orders a column is blanked in an order's project, in the read itself", () => {
  expect(rendered(hiddenInOrderProject(tasks.notes, tasks.projectId, 'creator'))).toBe(
    `case when exists (select 1 from orders o where o.project_id = "tasks"."project_id") then '' else "tasks"."notes" end`,
  )
  expect(rendered(hiddenInOrderProject(events.location, events.projectId, 'creator'))).toBe(
    `case when exists (select 1 from orders o where o.project_id = "events"."project_id") then '' else "events"."location" end`,
  )
})

test('for a role that can see orders the column is read as it is', () => {
  expect(rendered(hiddenInOrderProject(tasks.notes, tasks.projectId, 'admin'))).toBe('"tasks"."notes"')
})
