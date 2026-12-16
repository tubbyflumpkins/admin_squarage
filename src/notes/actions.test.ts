import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { addNote, deleteNote, saveNote } from './actions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

// A stand-in database: every query is recorded as the chain of calls that built it, and each one awaited takes
// the next queued result (an empty list when none is queued).
const fake = vi.hoisted(() => ({
  connected: true,
  results: [] as unknown[],
  calls: [] as { chain: string[]; args: unknown[][] }[],
}))
vi.mock('@/db', () => {
  type Call = { chain: string[]; args: unknown[][] }
  function chain(call: Call): unknown {
    return new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') {
            const result = fake.results.length > 0 ? fake.results.shift() : []
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => Promise.resolve(result).then(resolve, reject)
          }
          return (...args: unknown[]) => {
            call.chain.push(String(prop))
            call.args.push(args)
            return chain(call)
          }
        },
      },
    )
  }
  const db = new Proxy(
    {},
    {
      get(_, prop) {
        return (...args: unknown[]) => {
          const call: Call = { chain: [String(prop)], args: [args] }
          fake.calls.push(call)
          return chain(call)
        }
      },
    },
  )
  return {
    get db() {
      return fake.connected ? db : null
    },
  }
})

const WRITES = ['insert', 'update', 'delete', 'execute']
const writes = () => fake.calls.filter((c) => WRITES.includes(c.chain[0]))
/** What the one write handed to `values` or `set`. */
function written(): Record<string, unknown> {
  const [call] = writes()
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}
/** The one write's `where`, as SQL text and its parameters. */
function writtenWhere() {
  const [call] = writes()
  const at = call.chain.indexOf('where')
  return new PgDialect().sqlToQuery(call.args[at][0] as SQL)
}

const creator = { id: 'u2', name: 'Mateo', email: 'm@example.com', role: 'creator' as const }
const GONE = { ok: false, message: 'That note is gone.' }

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and writes nothing, from every action, all under section home', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(401))
  const results = await Promise.all([
    addNote({ title: 'Fairs' }),
    saveNote({ id: 'n1', title: 'Fairs', content: '' }),
    deleteNote({ id: 'n1' }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You are signed out. Sign in again.' })
  expect(fake.calls).toEqual([])
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['home'])
})

test('a creator may add a note: a new id, owned by the session user whatever the form says, empty', async () => {
  const result = await addNote({ title: ' Fairs ', userId: 'u1' })
  expect(result.ok).toBe(true)
  const id = result.ok ? result.data.id : ''
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  expect(written()).toMatchObject({ id, userId: 'u2', title: 'Fairs', content: '' })
})

test('a blank title returns fields.title', async () => {
  const added = await addNote({ title: '  ' })
  expect(!added.ok && added.fields?.title).toBeTruthy()
  const saved = await saveNote({ id: 'n1', title: '', content: 'x' })
  expect(!saved.ok && saved.fields?.title).toBeTruthy()
  expect(fake.calls).toEqual([])
})

test("saving another person's note returns ok: false and writes nothing", async () => {
  fake.results = [[{ userId: 'u1' }]]
  expect(await saveNote({ id: 'n1', title: 'Mine now', content: 'x' })).toEqual(GONE)
  expect(writes()).toEqual([])
})

test("deleting another person's note deletes nothing, and answers as for a note that is not there", async () => {
  fake.results = [[{ userId: 'u1' }]]
  const theirs = await deleteNote({ id: 'n1' })
  const missing = await deleteNote({ id: 'gone' })
  expect(theirs).toEqual({ ok: true, data: undefined })
  expect(theirs).toEqual(missing)
  expect(writes()).toEqual([])
})

test('a creator may save their own note: title and body, and the write is held to their own or ownerless rows', async () => {
  fake.results = [[{ userId: 'u2' }], [{ id: 'n1' }]]
  expect(await saveNote({ id: 'n1', title: ' Fairs ', content: 'Booth 12.\nLoad-in at 8.' })).toEqual({ ok: true, data: undefined })
  expect(written()).toMatchObject({ title: 'Fairs', content: 'Booth 12.\nLoad-in at 8.' })
  expect(written()).not.toHaveProperty('userId')
  const where = writtenWhere()
  expect(where.sql).toMatch(/"user_id" = \$\d+ or "notes"."user_id" is null/)
  expect(where.params).toEqual(expect.arrayContaining(['n1', 'u2']))
})

test('a note with no owner can be saved by anyone, and saving does not take it over', async () => {
  fake.results = [[{ userId: null }], [{ id: 'n1' }]]
  expect((await saveNote({ id: 'n1', title: 'Materials', content: 'Plywood' })).ok).toBe(true)
  expect(written()).not.toHaveProperty('userId')
})

test('a creator may delete their own note or an ownerless one; the delete is held to those rows too', async () => {
  for (const owner of ['u2', null]) {
    fake.calls = []
    fake.results = [[{ userId: owner }]]
    expect(await deleteNote({ id: 'n1' })).toEqual({ ok: true, data: undefined })
    expect(writes().map((c) => c.chain[0])).toEqual(['delete'])
    expect(writtenWhere().params).toEqual(expect.arrayContaining(['n1', 'u2']))
  }
})

test('saving a note that is gone says so; deleting one is ok, on purpose', async () => {
  expect(await saveNote({ id: 'gone', title: 'Fairs', content: '' })).toEqual(GONE)
  expect(await deleteNote({ id: 'gone' })).toEqual({ ok: true, data: undefined })
  expect(writes()).toEqual([])
})

test('a note changed hands between the read and the save is not written over', async () => {
  // The row read says ownerless; by the update it is someone else's, so the update matches nothing
  fake.results = [[{ userId: null }], []]
  expect(await saveNote({ id: 'n1', title: 'Fairs', content: '' })).toEqual(GONE)
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await addNote({ title: 'Fairs' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})
