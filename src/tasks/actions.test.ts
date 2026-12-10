import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { mayWriteInProject, orderProjectAccess } from '@/orders/projectAccess'
import { addTask, completeTask, deleteTask, reopenTask, updateTask } from './actions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// The order-project check (src/orders/projectAccess.ts) has its own answer here: no project is an order's
// unless a test says so
const access = vi.hoisted(() => ({ orderProjects: new Set<string>() }))
vi.mock('@/orders/projectAccess', () => ({
  BELONGS_TO_ORDER: 'This belongs to an order.',
  NOT_ALLOWED: 'Not allowed.',
  orderProjectAccess: vi.fn(async (projectId: string, role: string) => {
    const ofOrder = access.orderProjects.has(projectId)
    return { orderId: ofOrder ? `order-of-${projectId}` : null, mayWrite: !ofOrder || role === 'admin' }
  }),
  mayWriteInProject: vi.fn(async (projectId: string | null | undefined, role: string) => !projectId || !access.orderProjects.has(projectId) || role === 'admin'),
}))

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
const executed = () => fake.calls.filter((c) => c.chain[0] === 'execute').map((c) => new PgDialect().sqlToQuery(c.args[0][0] as SQL))
// The statement on one line, without the spaces inside its brackets
const flat = (text: string) => text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()

const someone = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }

beforeEach(() => {
  access.orderProjects = new Set()
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(someone)
})
afterEach(() => vi.restoreAllMocks())

const task = {
  id: 't1',
  title: 'File the quarterly taxes',
  ownerId: null,
  dueDay: '2026-01-31',
  notes: '',
  projectId: null,
  repeat: 'monthly',
}

test('a refused session returns ok: false and writes nothing, from every action', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    addTask({ title: 'Call the printer' }),
    updateTask(task),
    completeTask({ id: 't1' }),
    reopenTask({ id: 't1' }),
    deleteTask({ id: 't1' }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(requireSectionForAction).toHaveBeenCalledWith('home')
})

test('a blank title returns fields.title', async () => {
  const added = await addTask({ title: '   ' })
  expect(added.ok).toBe(false)
  expect(!added.ok && added.fields?.title).toBeTruthy()
  const updated = await updateTask({ ...task, title: '' })
  expect(!updated.ok && updated.fields?.title).toBeTruthy()
  expect(fake.calls).toEqual([])
})

test('a repeat without a due day returns fields.dueDay', async () => {
  const result = await updateTask({ ...task, dueDay: null })
  expect(result.ok).toBe(false)
  expect(!result.ok && result.fields?.dueDay).toBe('A repeat needs a due day.')
  expect(writes()).toEqual([])
})

test('an unknown owner is refused, and nothing is written', async () => {
  // the users lookup finds nobody
  fake.results = [[]]
  const result = await addTask({ title: 'Call the printer', ownerId: 'nobody' })
  expect(result.ok).toBe(false)
  expect(!result.ok && result.fields?.ownerId).toBeTruthy()
  expect(writes()).toEqual([])
})

test('an unknown project is refused, and nothing is written', async () => {
  fake.results = [[{ id: 'u1' }], []]
  const result = await updateTask({ ...task, ownerId: 'u1', projectId: 'gone' })
  expect(!result.ok && result.fields?.projectId).toBeTruthy()
  expect(writes()).toEqual([])
})

test('a task is added with a new id, its title trimmed', async () => {
  const result = await addTask({ title: '  Call the printer  ', dueDay: '2026-12-09' })
  expect(result.ok).toBe(true)
  const insert = fake.calls.find((c) => c.chain[0] === 'insert')!
  const values = insert.args[insert.chain.indexOf('values')][0] as Record<string, unknown>
  expect(values).toMatchObject({ title: 'Call the printer', dueDay: '2026-12-09', ownerId: null, projectId: null })
  expect(values.id).toMatch(/^[0-9a-f-]{36}$/)
})

/** Saves `task` with these changes over a stored row, and hands back what the update set. */
async function saved(stored: Record<string, unknown> | undefined, changes: Record<string, unknown>) {
  fake.results = [stored ? [{ projectId: null, ...stored }] : [], [{ id: 't1' }]]
  expect((await updateTask({ ...task, ...changes })).ok).toBe(true)
  const update = fake.calls.find((c) => c.chain[0] === 'update')!
  return update.args[update.chain.indexOf('set')][0] as Record<string, unknown>
}

test('setting a repeat on a plain task stores the due day of the month as its anchor', async () => {
  const set = await saved({ dueDay: '2026-01-31', repeat: null, repeatAnchorDay: null }, {})
  expect(set).toMatchObject({ repeat: 'monthly', repeatAnchorDay: 31, dueDay: '2026-01-31' })
})

test('saving the Feb 28 copy of a series set on the 31st, its day unchanged, keeps the anchor 31', async () => {
  const set = await saved({ dueDay: '2026-02-28', repeat: 'monthly', repeatAnchorDay: 31 }, { dueDay: '2026-02-28', title: 'Fixed a typo' })
  expect(set).toMatchObject({ repeatAnchorDay: 31 })
})

test('changing the due day of a repeating task sets the anchor to the new day', async () => {
  const set = await saved({ dueDay: '2026-02-28', repeat: 'monthly', repeatAnchorDay: 31 }, { dueDay: '2026-03-03' })
  expect(set).toMatchObject({ repeatAnchorDay: 3 })
})

test('clearing the repeat clears the anchor', async () => {
  const set = await saved({ dueDay: '2026-02-28', repeat: 'monthly', repeatAnchorDay: 31 }, { dueDay: '2026-02-28', repeat: null })
  expect(set).toMatchObject({ repeat: null, repeatAnchorDay: null })
})

test('completing a completed task makes no successor and returns ok', async () => {
  fake.results = [[{ ...task, repeatAnchorDay: 31, completedAt: new Date() }]]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  expect(writes()).toEqual([])
})

test('completing a repeating task is one statement: the guarded update, and the insert only from the row it returned', async () => {
  fake.results = [[{ ...task, repeatAnchorDay: 31, completedAt: null }], { rows: [{ project_id: null, next_id: 'n1' }] }]
  expect((await completeTask({ id: 't1' })).ok).toBe(true)
  const [statement, ...more] = executed()
  expect(more).toEqual([])
  const text = flat(statement.sql)
  expect(text).toMatch(/^with done as \(update tasks set completed_at = now\(\), updated_at = now\(\) where id = \$1 and completed_at is null and /)
  expect(text).toContain('returning')
  expect(text).toMatch(/insert into tasks \(.*repeat_of_id\) select .* from done where /)
  // never a second open copy: a task reopened and completed again keeps the copy it made, if still open
  expect(text).toMatch(/from done where .* and not exists \(select 1 from tasks open_copy where open_copy\.repeat_of_id = done\.id and open_copy\.completed_at is null\)/)
  // the next due day, aimed at the anchor and clamped to February
  expect(statement.params).toContain('2026-02-28')
})

test('a completion that loses the race makes no successor: it reads the task again, finds it done and returns ok', async () => {
  fake.results = [
    [{ ...task, repeatAnchorDay: 31, completedAt: null }],
    { rows: [] },
    [{ ...task, repeatAnchorDay: 31, completedAt: new Date() }],
  ]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  expect(executed()).toHaveLength(1)
})

test('reopening deletes the successor it made only if still open and unedited, in the same statement', async () => {
  fake.results = [{ rows: [{ project_id: null }] }]
  expect((await reopenTask({ id: 't1' })).ok).toBe(true)
  const [statement] = executed()
  const text = flat(statement.sql)
  expect(text).toContain('update tasks set completed_at = null')
  expect(text).toMatch(/delete from tasks where repeat_of_id in \(select id from reopened\) and completed_at is null and updated_at = created_at/)
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await addTask({ title: 'Call the printer' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

const creator = { id: 'u2', name: 'Mateo', email: 'm@example.com', role: 'creator' as const }

test("a creator cannot add a task to an order's project, nor move one into it; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  fake.results = [[{ id: 'p-order' }]]
  expect(await addTask({ title: 'Call the printer', projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ id: 'p-order' }], [{ projectId: null, dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }]]
  expect(await updateTask({ ...task, projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test("a creator cannot change a task already in an order's project, whatever the change, nor move it out; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  const stored = { projectId: 'p-order', dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }
  fake.results = [[{ id: 'p-order' }], [stored]]
  expect(await updateTask({ ...task, title: 'Renamed', projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[stored]]
  expect(await updateTask({ ...task, projectId: null })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test("a creator cannot delete a task in an order's project; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  fake.results = [[{ projectId: 'p-order' }]]
  expect(await deleteTask({ id: 't1' })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test('a creator may delete a task in any other project, or in none', async () => {
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  fake.results = [[{ projectId: 'p1' }]]
  expect((await deleteTask({ id: 't1' })).ok).toBe(true)
  expect(writes().map((c) => c.chain[0])).toEqual(['delete'])
})

test("a creator may tick off and reopen a task in an order's project: the tick asks no project", async () => {
  vi.mocked(orderProjectAccess).mockClear()
  vi.mocked(mayWriteInProject).mockClear()
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  fake.results = [[{ dueDay: null, repeat: null, repeatAnchorDay: null, completedAt: null, projectId: 'p-order' }], { rows: [{ project_id: 'p-order', next_id: null }] }]
  expect((await completeTask({ id: 't1' })).ok).toBe(true)
  expect((await reopenTask({ id: 't1' })).ok).toBe(true)
  expect(orderProjectAccess).not.toHaveBeenCalled()
  expect(mayWriteInProject).not.toHaveBeenCalled()
})

test("an admin may change and delete a task in an order's project", async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[{ id: 'p-order' }], [{ projectId: 'p-order', dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }], [{ id: 't1' }]]
  expect((await updateTask({ ...task, projectId: 'p-order' })).ok).toBe(true)
  fake.results = [[{ projectId: 'p-order' }]]
  expect((await deleteTask({ id: 't1' })).ok).toBe(true)
})

test("an admin may add a task to an order's project", async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[{ id: 'p-order' }]]
  expect((await addTask({ title: 'Send the invoice', projectId: 'p-order' })).ok).toBe(true)
  expect(writes().map((c) => c.chain[0])).toEqual(['insert'])
})
