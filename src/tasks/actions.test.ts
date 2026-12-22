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
/** How many transactions were handed over. */
const transactions = () => fake.calls.filter((c) => c.chain[0] === 'batch').length
// The first statement of a tick or a reopen: the order whose line points at the task, locked. No line, no row, no lock
const LOCK = 'select o.id from orders o where o.id = (select line.order_id from order_items line where line.task_id = $1) for update'
/** A tick's or a reopen's transaction as the database answers it: the lock's rows (none for a plain task), then the write's. */
const answered = (rows: Record<string, unknown>[], locked: Record<string, unknown>[] = []) => [{ rows: locked }, { rows }]
/** What a reopen's statement answers for a task no line points at. */
const plain = { finished: true, from_stock: null, paid: null, cancelled: null }
// The statement on one line, without the spaces inside its brackets
const flat = (text: string) => text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()

/** What ends a tick or a reopen: the step of the order whose line points at the task follows its lines (no order, for a task no line points at). */
function followsTheLines(more: { sql: string; params: unknown[] }[], taskId = 't1') {
  expect(more).toHaveLength(1)
  const text = flat(more[0].sql)
  expect(text).toMatch(/^update orders o set step = said\.step, step_days = /)
  // every line of the order is read (all delivered is handed over), the lines to make decide the rest
  expect(text).toContain('from orders ord where ord.id = (select line.order_id from order_items line where line.task_id = $1)')
  expect(text).toContain('from order_items it where it.order_id = (select line.order_id from order_items line where line.task_id = $2) having count(*) > 0')
  expect(text).toContain('where o.id = (select line.order_id from order_items line where line.task_id = $3) and o.paid_day is not null and o.cancelled_at is null')
  expect(more[0].params).toEqual([taskId, taskId, taskId])
}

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
  // the stored task, then the owner (found), then the project (not)
  fake.results = [[{ projectId: null, dueDay: '2026-01-31', repeat: null, repeatAnchorDay: null, buildItemId: null }], [{ id: 'u1' }], []]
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

test('a task added from the dialog keeps its notes and repeat, and the repeat aims at its due day', async () => {
  const result = await addTask({ title: 'File the taxes', dueDay: '2026-01-31', notes: 'Ask Thomas', repeat: 'monthly' })
  expect(result.ok).toBe(true)
  const insert = fake.calls.find((c) => c.chain[0] === 'insert')!
  const values = insert.args[insert.chain.indexOf('values')][0] as Record<string, unknown>
  expect(values).toMatchObject({ title: 'File the taxes', dueDay: '2026-01-31', notes: 'Ask Thomas', repeat: 'monthly', repeatAnchorDay: 31 })
})

test('a task added with no repeat stores no anchor and empty notes', async () => {
  expect((await addTask({ title: 'Call the printer', dueDay: '2026-12-09', repeat: null })).ok).toBe(true)
  const insert = fake.calls.find((c) => c.chain[0] === 'insert')!
  const values = insert.args[insert.chain.indexOf('values')][0] as Record<string, unknown>
  expect(values).toMatchObject({ notes: '', repeat: null, repeatAnchorDay: null })
})

test('a task added with a repeat and no due day returns fields.dueDay and writes nothing', async () => {
  const result = await addTask({ title: 'File the taxes', repeat: 'monthly' })
  expect(!result.ok && result.fields?.dueDay).toBe('A repeat needs a due day.')
  expect(writes()).toEqual([])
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

test('completing a repeating task is one transaction: the lock, then the guarded update with the insert only from the row it returned, then the order step following its lines', async () => {
  fake.results = [[{ ...task, repeatAnchorDay: 31, completedAt: null }], answered([{ project_id: null, next_id: 'n1' }])]
  expect((await completeTask({ id: 't1' })).ok).toBe(true)
  expect(transactions()).toBe(1)
  const [lock, statement, ...more] = executed()
  followsTheLines(more)
  expect({ text: flat(lock.sql), params: lock.params }).toEqual({ text: LOCK, params: ['t1'] })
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
    answered([]),
    [{ ...task, repeatAnchorDay: 31, completedAt: new Date() }],
  ]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  expect(transactions()).toBe(1)
})

test('reopening deletes the successor it made only if still open and unedited, in the same statement; nothing is read first', async () => {
  fake.results = [answered([{ reopened: 1, ...plain }])]
  expect((await reopenTask({ id: 't1' })).ok).toBe(true)
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['execute', 'execute', 'execute', 'batch'])
  const [lock, statement, ...more] = executed()
  followsTheLines(more)
  expect({ text: flat(lock.sql), params: lock.params }).toEqual({ text: LOCK, params: ['t1'] })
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
  fake.results = [[{ projectId: null, dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }], [{ id: 'p-order' }]]
  expect(await updateTask({ ...task, projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test("a creator cannot change a task already in an order's project, whatever the change, nor move it out; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  const stored = { projectId: 'p-order', dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }
  fake.results = [[stored], [{ id: 'p-order' }]]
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
  fake.results = [
    [{ dueDay: null, repeat: null, repeatAnchorDay: null, completedAt: null, projectId: 'p-order' }],
    answered([{ project_id: 'p-order', next_id: null }]),
    answered([{ reopened: 1, ...plain }]),
  ]
  expect((await completeTask({ id: 't1' })).ok).toBe(true)
  expect((await reopenTask({ id: 't1' })).ok).toBe(true)
  expect(orderProjectAccess).not.toHaveBeenCalled()
  expect(mayWriteInProject).not.toHaveBeenCalled()
})

test("an admin may change and delete a task in an order's project", async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[{ projectId: 'p-order', dueDay: '2026-01-31', repeat: 'monthly', repeatAnchorDay: 31 }], [{ id: 'p-order' }], [{ id: 't1' }]]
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

// A build task: the task an order line points at (order_items.task_id)

const BUILD_REFUSAL = "This is an order's build task. Mark the item From stock on the order."
const build = { projectId: 'p-order', dueDay: '2027-01-04', repeat: null, repeatAnchorDay: null, buildItemId: 'i1' }

test("an order's build task is not deleted from the task side, open or finished: it says where to go, and nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[build]]
  expect(await deleteTask({ id: 't1' })).toEqual({ ok: false, message: BUILD_REFUSAL })
  expect(writes()).toEqual([])
})

test('a delete carries the check itself: it takes a task only while no order line points at it', async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[{ projectId: 'p-order', buildItemId: null }]]
  expect((await deleteTask({ id: 't1' })).ok).toBe(true)
  const [remove] = writes()
  const where = new PgDialect().sqlToQuery(remove.args[remove.chain.indexOf('where')][0] as SQL)
  expect(flat(where.sql)).toContain('not exists (select 1 from order_items line where line.task_id = tasks.id)')
})

test('deleting a task already gone is still ok', async () => {
  fake.results = [[], []]
  expect(await deleteTask({ id: 'gone' })).toEqual({ ok: true, data: undefined })
})

test("a creator is told Not allowed for a build task, as for any task in an order's project", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
  fake.results = [[build]]
  expect(await deleteTask({ id: 't1' })).toEqual({ ok: false, message: 'Not allowed.' })
})

test("a build task keeps its project and stays without a repeat, whatever a save sends; its title, owner, day and notes are saved", async () => {
  access.orderProjects = new Set(['p-order'])
  // the stored task, the owner's lookup, the write: the project sent is never looked up
  fake.results = [[build], [{ id: 'u2' }], [{ id: 't1' }]]
  const result = await updateTask({ id: 't1', title: 'Build Chuck, walnut', ownerId: 'u2', dueDay: '2027-01-10', notes: 'Walnut top.', projectId: 'p-elsewhere', repeat: 'monthly' })
  expect(result).toEqual({ ok: true, data: undefined })
  const update = fake.calls.find((c) => c.chain[0] === 'update')!
  expect(update.args[update.chain.indexOf('set')][0]).toMatchObject({
    title: 'Build Chuck, walnut', ownerId: 'u2', dueDay: '2027-01-10', notes: 'Walnut top.', projectId: 'p-order', repeat: null, repeatAnchorDay: null,
  })
  // moved out of the order's project it is not
  fake.results = [[build], [{ id: 't1' }]]
  expect((await updateTask({ ...task, projectId: null, repeat: null })).ok).toBe(true)
  const second = fake.calls.filter((c) => c.chain[0] === 'update')[1]
  expect(second.args[second.chain.indexOf('set')][0]).toMatchObject({ projectId: 'p-order', repeat: null })
})

// A build task and its line follow each other. Ticked or reopened from the to-do list, the line's state moves
// in the same statement (stateAfterTask), behind the order's lock, taken first as the order side takes it

const openBuild = { ...build, completedAt: null, fromStock: false, orderPaidDay: '2026-12-05', orderCancelledAt: null }

test("ticking a build task makes its line ready in the same statement, behind the order's lock; a ready or delivered line stays; then the order's step follows", async () => {
  fake.results = [[openBuild], answered([{ project_id: 'p-order', next_id: null }], [{ id: 'o1' }])]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  expect(transactions()).toBe(1)
  const [lock, statement, ...more] = executed()
  followsTheLines(more)
  expect({ text: flat(lock.sql), params: lock.params }).toEqual({ text: LOCK, params: ['t1'] })
  const text = flat(statement.sql)
  expect(text).toContain("moved as (update order_items it set state = 'ready', updated_at = now() from done where it.task_id = done.id and it.state in ('to_build', 'building') returning it.id)")
  // the write itself takes no build task of an order not paid or cancelled, whatever was read before it
  expect(text).toContain('and not exists (select 1 from order_items line join orders o on o.id = line.order_id where line.task_id = tasks.id and (o.paid_day is null or o.cancelled_at is not null))')
})

test('the tick is the same transaction for a plain task and a build task: only the read tells them apart', async () => {
  const sent: unknown[] = []
  for (const stored of [{ ...openBuild, projectId: null, buildItemId: null, fromStock: null, orderPaidDay: null }, openBuild]) {
    fake.calls = []
    fake.results = [[stored], answered([{ project_id: null, next_id: null }])]
    expect((await completeTask({ id: 't1' })).ok).toBe(true)
    sent.push(executed().map((query) => flat(query.sql)))
  }
  expect(sent[1]).toEqual(sent[0])
})

test.each([
  ['cancelled', { orderCancelledAt: new Date() }, 'This order is cancelled.'],
  ['not paid', { orderPaidDay: null }, 'This order is not paid yet.'],
])("a build task of an order %s is not ticked: it says why, and nothing is written", async (_, order, message) => {
  fake.results = [[{ ...openBuild, ...order }]]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: false, message })
  expect(writes()).toEqual([])
  expect(transactions()).toBe(0)
})

test('an order cancelled while its build task was being ticked: the write takes nothing, and the task is read again to say why', async () => {
  fake.results = [[openBuild], answered([], [{ id: 'o1' }]), [{ ...openBuild, orderCancelledAt: new Date() }]]
  expect(await completeTask({ id: 't1' })).toEqual({ ok: false, message: 'This order is cancelled.' })
  expect(transactions()).toBe(1)
})

test("reopening a build task makes its line building again in the same statement, behind the order's lock, and titles and dates the task as its line and order are now", async () => {
  fake.results = [answered([{ reopened: 1, finished: true, from_stock: false, paid: true, cancelled: false }], [{ id: 'o1' }])]
  expect(await reopenTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  expect(transactions()).toBe(1)
  const [lock, statement] = executed()
  expect({ text: flat(lock.sql), params: lock.params }).toEqual({ text: LOCK, params: ['t1'] })
  const text = flat(statement.sql)
  expect(text).toContain("moved as (update order_items it set state = 'building', updated_at = now() from reopened where it.task_id = reopened.id and it.state <> 'building' returning it.id)")
  // the write itself leaves a finished build task finished on a line from stock, or an order not paid or cancelled
  expect(text).toMatch(/where id = \$\d+ and completed_at is not null and not exists \(select 1 from build where build\.from_stock or not build\.paid or build\.cancelled\)/)
  expect(text).toContain(
    "with build as (select it.from_stock, o.paid_day is not null as paid, o.cancelled_at is not null as cancelled, case when it.quantity = 1 then 'Build ' || it.title else 'Build ' || it.quantity || ' × ' || it.title end as title, o.due_day from order_items it join orders o on o.id = it.order_id where it.task_id = $1)",
  )
  // The line's title and the order's due day may have changed while the task was finished: the reopen brings both
  // back in step. A task no line points at has no `build` row, and keeps its own title and day
  expect(text).toContain('update tasks set completed_at = null, title = coalesce((select title from build), tasks.title), due_day = coalesce((select due_day from build), tasks.due_day), updated_at = now() where id =')
})

test.each([
  ['its order is cancelled', { from_stock: false, paid: true, cancelled: true }, 'This order is cancelled.'],
  ['its order is cancelled and its line from stock', { from_stock: true, paid: true, cancelled: true }, 'This order is cancelled.'],
  ['its order is not paid', { from_stock: false, paid: false, cancelled: false }, 'This order is not paid yet.'],
  ['its line is from stock', { from_stock: true, paid: true, cancelled: false }, 'This item is from stock. It has no build task.'],
])('a finished build task is not reopened when %s: the statement took nothing and says why', async (_, facts, message) => {
  fake.results = [answered([{ reopened: 0, finished: true, ...facts }], [{ id: 'o1' }])]
  expect(await reopenTask({ id: 't1' })).toEqual({ ok: false, message })
})

test('reopening a task already open, or one that is gone, is still ok, a build task or not', async () => {
  fake.results = [answered([{ reopened: 0, ...plain, finished: false }])]
  expect(await reopenTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
  fake.results = [answered([{ reopened: 0, ...plain, finished: null }])]
  expect(await reopenTask({ id: 'gone' })).toEqual({ ok: true, data: undefined })
  // an open build task on a cancelled order (the reconcile removes those) is not a refusal: nothing was asked of it
  fake.results = [answered([{ reopened: 0, finished: false, from_stock: false, paid: true, cancelled: true }], [{ id: 'o1' }])]
  expect(await reopenTask({ id: 't1' })).toEqual({ ok: true, data: undefined })
})
