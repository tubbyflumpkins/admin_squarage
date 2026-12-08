import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { listNotes } from './queries'

// A stand-in database that records the where clause the query was built with
const seen = vi.hoisted(() => ({ where: null as unknown, connected: true }))
vi.mock('@/db', () => {
  const query = {
    select: () => query,
    from: () => query,
    where: (condition: unknown) => {
      seen.where = condition
      return query
    },
    orderBy: async () => [],
  }
  return {
    get db() {
      return seen.connected ? query : null
    },
  }
})

afterEach(() => {
  seen.where = null
  seen.connected = true
})

test("a person reads only their own notes and the ownerless ones, never another person's", async () => {
  await listNotes('u2')
  const where = new PgDialect().sqlToQuery(seen.where as SQL)
  expect(where.sql).toBe('("notes"."user_id" = $1 or "notes"."user_id" is null)')
  expect(where.params).toEqual(['u2'])
})

test('with no database it throws', async () => {
  seen.connected = false
  await expect(listNotes('u2')).rejects.toThrow()
})
