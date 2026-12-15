import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { countUnmatchedPayments } from './queries'

// A stand-in database: records the table read and the condition, answers the queued rows
const read = vi.hoisted(() => ({ connected: true, rows: [] as { count: number }[], from: '', where: null as unknown, columns: {} as Record<string, unknown> }))
vi.mock('@/db', () => {
  const db = {
    select: (columns: Record<string, unknown>) => {
      read.columns = columns
      return {
        from: (table: Table) => {
          read.from = getTableName(table)
          return {
            where: async (condition: unknown) => {
              read.where = condition
              return read.rows
            },
          }
        },
      }
    },
  }
  return {
    get db() {
      return read.connected ? db : null
    },
  }
})

beforeEach(() => {
  read.connected = true
  read.rows = []
})

test('counts the recorded Stripe events whose payment matched no order', async () => {
  read.rows = [{ count: 3 }]
  expect(await countUnmatchedPayments()).toBe(3)
  expect(read.from).toBe('stripe_events')
  const where = new PgDialect().sqlToQuery(read.where as SQL)
  expect(where.sql).toBe('"stripe_events"."outcome" = $1')
  expect(where.params).toEqual(['no_order'])
})

test('none is 0', async () => {
  read.rows = [{ count: 0 }]
  expect(await countUnmatchedPayments()).toBe(0)
})

test('with no database it throws, as the settings reads do', async () => {
  read.connected = false
  await expect(countUnmatchedPayments()).rejects.toThrow('No database')
})
