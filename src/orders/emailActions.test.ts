import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { AccessError, requireSectionForAction } from '@/auth/access'
import { sendRow } from '@/mail/orderMailLive'
import { emailOrder } from './emailActions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// The sender is stood in: no test here mails. What it is asked to send is the row the queue statement answered
vi.mock('@/mail/orderMailLive', () => ({ sendRow: vi.fn() }))
const fake = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], executed: [] as unknown[], fails: false }))
vi.mock('@/db', () => ({
  db: {
    execute: async (statement: unknown) => {
      fake.executed.push(statement)
      if (fake.fails) throw new Error('the database is away, with a@example.test in its words')
      return { rows: fake.rows }
    },
  },
}))

const dialect = new PgDialect()
const sent = () => fake.executed.map((statement) => dialect.sqlToQuery(statement as SQL))
const answer = (over: Record<string, unknown> = {}) => [{ found: 1, has_email: true, cancelled: false, at_step: true, id: 'new-row', existing: null, ...over }]

beforeEach(() => {
  fake.rows = answer()
  fake.executed = []
  fake.fails = false
  vi.mocked(revalidatePath).mockClear()
  vi.mocked(requireSectionForAction).mockReset().mockResolvedValue({ id: 'u1', role: 'admin' } as never)
  vi.mocked(sendRow).mockReset().mockResolvedValue({ kind: 'sent' })
})

test('refused without the orders section: nothing is queued and nothing is sent', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  expect(await emailOrder({ id: 'o1', kind: 'receipt' })).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(requireSectionForAction).toHaveBeenCalledWith('orders')
  expect(fake.executed).toEqual([])
  expect(sendRow).not.toHaveBeenCalled()
})

test.each([
  [{ id: 'o1', kind: 'confirmation' }],
  [{ id: 'o1', kind: 'shipped' }],
  [{ id: 'o1', kind: 'welcome' }],
  [{ id: 'o1' }],
  [{ id: '', kind: 'receipt' }],
  [null],
])('only the four emails the office sends by hand are taken: %j is refused before anything is read', async (input) => {
  expect((await emailOrder(input)).ok).toBe(false)
  expect(fake.executed).toEqual([])
  expect(sendRow).not.toHaveBeenCalled()
})

test.each(['in_production', 'built', 'ready_for_pickup'] as const)('an email about a step (%s) is queued once, never made new, and the row it made is sent now', async (kind) => {
  expect(await emailOrder({ id: 'o1', kind })).toEqual({ ok: true, data: { message: 'Sent.' } })
  const [queue, ...more] = sent()
  expect(more).toEqual([])
  expect(queue.sql).toMatch(/^\s*with o as \(\s*select id, btrim\(customer_email\) as email/)
  // the row's own new id, the order, the kind, and that it is not sent again
  expect(queue.params).toContain('o1')
  expect(queue.params.filter((param) => param === kind).length).toBeGreaterThanOrEqual(4)
  expect(queue.params).toContain(false)
  expect(queue.params).not.toContain(true)
  const made = queue.params.find((param) => typeof param === 'string' && /^[0-9a-f-]{36}$/.test(param))
  expect(made).toBeDefined()
  expect(sendRow).toHaveBeenCalledExactlyOnceWith('new-row')
  expect(revalidatePath).toHaveBeenCalled()
})

test('the receipt can be sent again: the statement is told so', async () => {
  expect(await emailOrder({ id: 'o1', kind: 'receipt' })).toEqual({ ok: true, data: { message: 'Sent.' } })
  expect(sent()[0].params).toContain(true)
  expect(sendRow).toHaveBeenCalledExactlyOnceWith('new-row')
})

test('a row the order already has (no new one made) is the one sent: waiting or failed it goes, sent already it says so', async () => {
  fake.rows = answer({ id: null, existing: 'old-row' })
  vi.mocked(sendRow).mockResolvedValue({ kind: 'taken' })
  expect(await emailOrder({ id: 'o1', kind: 'built' })).toEqual({ ok: false, message: 'That email is sent or being sent already.' })
  expect(sendRow).toHaveBeenCalledExactlyOnceWith('old-row')
})

test.each([
  ['the order is gone', [], 'That order is gone.'],
  ['the order is gone (no row found)', answer({ found: 0, has_email: false, at_step: false, id: null }), 'That order is gone.'],
  ['it is cancelled', answer({ cancelled: true, id: null }), 'This order is cancelled.'],
  ['it has no email address', answer({ has_email: false, id: null }), 'This order has no email address.'],
  ['it is no longer at that step', answer({ at_step: false, id: null }), 'This order is not at that step now.'],
  ['no row came of it', answer({ id: null }), 'That did not send. Try again.'],
])('nothing is sent when %s, and the pages come back fresh', async (_, rows, message) => {
  fake.rows = rows
  expect(await emailOrder({ id: 'o1', kind: 'built' })).toEqual({ ok: false, message })
  expect(sendRow).not.toHaveBeenCalled()
  expect(revalidatePath).toHaveBeenCalled()
})

test.each([
  [{ kind: 'held' } as const, { ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } }],
  [{ kind: 'off' } as const, { ok: false, message: 'Email is not set up on this machine.' }],
  [{ kind: 'not_sent', reason: 'Not sent: the order is not a pickup.' } as const, { ok: false, message: 'Not sent: the order is not a pickup.' }],
  [{ kind: 'failed', reason: 'The send failed.' } as const, { ok: false, message: 'It did not send. The send failed.' }],
])('what the sender says is the answer: %j', async (outcome, expected) => {
  vi.mocked(sendRow).mockResolvedValue(outcome)
  expect(await emailOrder({ id: 'o1', kind: 'receipt' })).toEqual(expected)
})

test('a database error says nothing of what it held', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fake.fails = true
  const result = await emailOrder({ id: 'o1', kind: 'receipt' })
  expect(result.ok).toBe(false)
  expect(JSON.stringify(result)).not.toContain('example.test')
  expect(sendRow).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})
