import type { OldEvent } from '@/carryover/events'
import type { OldTodo } from '@/carryover/todos'
import { RunnerError } from './migrations'
import { planEvents, planTodos, runCarryOver, type CarryOverDeps, type PlanLine } from './carryOver'

const users = [
  { id: 'u-dylan', name: 'Dylan' },
  { id: 'u-thomas', name: 'Thomas' },
]
const base: OldTodo = {
  id: 't1', title: 'Private title', owner: 'Dylan', status: 'not_started', completed: false,
  dueDate: '2025-08-16T00:00:00.000Z', notes: 'Private notes', createdAt: '2025-08-16T23:32:00.000Z', updatedAt: '2025-08-22T00:49:00.000Z',
}
const todos: OldTodo[] = [
  base,
  { ...base, id: 't2', completed: true, owner: 'All', dueDate: null },
  { ...base, id: 't3', status: 'dead' },
  { ...base, id: 't4', owner: 'thomas', completed: true, dueDate: '2025-09-08T19:00:00.000Z' },
]
const event: OldEvent = {
  id: 'e1', title: 'Private event', description: 'Private description', location: 'Private place', allDay: true,
  startTime: '2025-08-24T07:00:00.000Z', endTime: '2025-08-25T06:59:59.000Z', recurringPattern: null, recurringEndDate: null,
  createdAt: '2025-08-23T15:40:05.000Z', updatedAt: '2025-08-23T15:40:05.000Z',
}

function deps<Row>(lines: PlanLine<Row>[], over: Partial<CarryOverDeps<Row>> = {}) {
  const out: string[] = []
  const d: CarryOverDeps<Row> = {
    hostLabel: 'ep-copy-123',
    source: '.env.local',
    plan: vi.fn(async () => lines),
    insertAll: vi.fn(async (rows: Row[]) => rows.length),
    log: (line) => out.push(line),
    ...over,
  }
  return { d, out, text: () => out.join('\n') }
}

test('planTodos: one line per to-do with its outcome, owner first name and day', () => {
  const lines = planTodos({ todos, subtasks: new Map(), users, carried: new Set() })
  expect(lines.map((l) => [l.oldId, l.outcome, l.detail])).toEqual([
    ['t1', 'carry open', 'Dylan  2025-08-16'],
    ['t2', 'carry done', 'nobody  no date'],
    ['t3', 'skip', 'dead'],
    ['t4', 'carry done', 'Thomas  2025-09-08'],
  ])
  expect(lines.filter((l) => l.row).map((l) => l.oldId)).toEqual(['t1', 't2', 't4'])
})

test('planTodos: a to-do already carried has no row to add, even when it was edited since', () => {
  const lines = planTodos({ todos: [{ ...base, title: 'Edited in the old admin' }], subtasks: new Map(), users, carried: new Set(['t1']) })
  expect(lines[0]).toMatchObject({ outcome: 'already carried' })
  expect(lines[0].row).toBeUndefined()
})

test('planTodos: two people sharing a first word is nobody, and the line says so', () => {
  const lines = planTodos({ todos: [base], subtasks: new Map(), users: [...users, { id: 'u-d2', name: 'Dylan Two' }], carried: new Set() })
  expect(lines[0].detail).toMatch(/^nobody  2025-08-16  owner matches two or more people/)
})

test('planEvents: one line per event with its days', () => {
  const lines = planEvents({
    events: [event, { ...event, id: 'e2', allDay: false, startTime: '2025-08-28T12:00:00.000Z', endTime: '2025-08-28T13:00:00.000Z' }, { ...event, id: 'e3', title: '' }],
    carried: new Set(),
  })
  expect(lines.map((l) => [l.oldId, l.outcome, l.detail])).toEqual([
    ['e1', 'carry', 'all day  2025-08-24 to 2025-08-24'],
    ['e2', 'carry', '2025-08-28 05:00 to 2025-08-28 06:00'],
    ['e3', 'skip', 'no title'],
  ])
})

test('a dry run prints the label first, every line and the totals, never a title, notes or place, and writes nothing', async () => {
  const todoLines = planTodos({ todos, subtasks: new Map([['t1', [{ text: 'Private subtask', completed: true }]]]), users, carried: new Set() })
  const { d, out, text } = deps(todoLines)
  expect(await runCarryOver('to-dos', 'carry-over-todos.ts', [], d)).toBe(0)
  expect(out[0]).toBe('Database: ep-copy-123, from .env.local (the copy). Dry run, nothing will be written.')
  expect(text()).toMatch(/4 to-dos: 3 to add \(2 done, 1 open\), 0 already carried, 1 skipped\./)
  expect(text()).toMatch(/would add 3\. Add --apply --host ep-copy-123/)
  expect(text()).not.toMatch(/Private/)
  expect(d.insertAll).not.toHaveBeenCalled()

  const events = deps(planEvents({ events: [event], carried: new Set() }))
  await runCarryOver('events', 'carry-over-events.ts', [], events.d)
  expect(events.text()).toMatch(/^1 event: 1 to add, 0 already carried, 0 skipped\.$/m)
  expect(events.text()).not.toMatch(/Private/)
})

test('--apply without --host is refused before anything is read or written', async () => {
  const { d } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }))
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply'], d)).rejects.toThrow(RunnerError)
  expect(d.plan).not.toHaveBeenCalled()
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('--apply naming another database is refused before anything is read or written', async () => {
  const { d } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }))
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-production-9'], d)).rejects.toThrow(/ep-production-9.*ep-copy-123/)
  expect(d.plan).not.toHaveBeenCalled()
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('an unknown argument is refused before anything is read', async () => {
  const { d } = deps([])
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--aply'], d)).rejects.toThrow(/Usage/)
  expect(d.plan).not.toHaveBeenCalled()
})

test('--apply naming this database adds every row to add in one batch', async () => {
  const { d, text } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set(['t4']) }))
  expect(await runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-copy-123'], d)).toBe(0)
  expect(d.insertAll).toHaveBeenCalledTimes(1)
  expect(vi.mocked(d.insertAll).mock.calls[0][0].map((t) => t.legacyTodoId)).toEqual(['t1', 't2'])
  expect(text()).toMatch(/Added 2\./)
})

test('a second run finds nothing left to add and says how many were carried', async () => {
  const { d, text } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set(['t1', 't2', 't4']) }))
  expect(await runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-copy-123'], d)).toBe(0)
  expect(text()).toMatch(/4 to-dos: 0 to add \(0 done, 0 open\), 3 already carried, 1 skipped\./)
  expect(text()).toMatch(/Nothing to add\./)
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('a failing batch prints its reason without a connection detail, and says what to do next', async () => {
  const error = Object.assign(new Error('connect to ep-secret-host.us-east-2.aws.neon.tech as neondb_owner failed'), { code: '57P01' })
  const { d, text } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }), { insertAll: vi.fn(async () => Promise.reject(error)) })
  expect(await runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-copy-123'], d)).toBe(1)
  expect(text()).toMatch(/The batch failed \(57P01\)/)
  expect(text()).toMatch(/most likely nothing was added/)
  expect(text()).toMatch(/Next: run the same command without --apply/)
  expect(text()).not.toMatch(/ep-secret|neon\.tech|neondb_owner/)
  expect(text()).not.toMatch(/^Added/m)
})

test('an apply says so on its first line, before it is refused or runs', async () => {
  const refused = deps([])
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-production-9'], refused.d)).rejects.toThrow(RunnerError)
  expect(refused.out[0]).toBe('Database: ep-copy-123, from .env.local (the copy). APPLY: this run writes to it.')
  const { d, out } = deps(planEvents({ events: [event], carried: new Set() }))
  await runCarryOver('events', 'carry-over-events.ts', ['--apply', '--host', 'ep-copy-123'], d)
  expect(out[0]).toBe('Database: ep-copy-123, from .env.local (the copy). APPLY: this run writes to it.')
})

test('the totals say to-do and event in the singular for one, the plural otherwise', async () => {
  const one = deps(planTodos({ todos: [base], subtasks: new Map(), users, carried: new Set() }))
  await runCarryOver('to-dos', 'carry-over-todos.ts', [], one.d)
  expect(one.text()).toMatch(/^1 to-do: 1 to add/m)
  const two = deps(planEvents({ events: [event, { ...event, id: 'e2' }], carried: new Set() }))
  await runCarryOver('events', 'carry-over-events.ts', [], two.d)
  expect(two.text()).toMatch(/^2 events: 2 to add/m)
})

test('a row the app would refuse to save unchanged still carries, with a note', () => {
  const [task] = planTodos({ todos: [{ ...base, title: 'x'.repeat(501) }], subtasks: new Map(), users, carried: new Set() })
  expect(task).toMatchObject({ outcome: 'carry open', detail: "Dylan  2025-08-16  title over the form's 500 characters" })
  expect(task.row).toBeDefined()
  const [e] = planEvents({ events: [{ ...event, location: 'y'.repeat(501) }], carried: new Set() })
  expect(e).toMatchObject({ outcome: 'carry', detail: "all day  2025-08-24 to 2025-08-24  location over the form's 500 characters" })
})

test('rows carried by someone else meanwhile are counted, not added again', async () => {
  const { d, text } = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }), { insertAll: vi.fn(async () => 1) })
  await runCarryOver('to-dos', 'carry-over-todos.ts', ['--apply', '--host', 'ep-copy-123'], d)
  expect(text()).toMatch(/Added 1\. 2 were carried meanwhile/)
})

test('the first line says the connection came from the command\'s environment, with a caution unless --production', async () => {
  const plain = deps([], { source: 'environment' })
  await runCarryOver('to-dos', 'carry-over-todos.ts', [], plain.d)
  expect(plain.out[0]).toBe("Database: ep-copy-123, from this command's environment. Dry run, nothing will be written.")
  expect(plain.out[1]).toMatch(/^Caution: this run is not reading \.env\.local\. If this database is production, add --production\.$/)

  const production = deps([], { source: 'environment' })
  await runCarryOver('to-dos', 'carry-over-todos.ts', ['--production'], production.d)
  expect(production.out[0]).toBe("Database: ep-copy-123, from this command's environment. Dry run, nothing will be written.")
  expect(production.text()).not.toMatch(/Caution/)
  expect(production.d.plan).toHaveBeenCalled()
})

test('--production with the connection from .env.local is refused before anything is read', async () => {
  for (const args of [['--production'], ['--production', '--apply', '--host', 'ep-copy-123']]) {
    const { d, out } = deps([])
    await expect(runCarryOver('events', 'carry-over-events.ts', args, d)).rejects.toThrow(/--production, but DATABASE_URL came from \.env\.local, which is the copy\. Nothing read\./)
    expect(out[0]).toMatch(/^Database: ep-copy-123, from \.env\.local \(the copy\)\./)
    expect(d.plan).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
  }
})

test('a production apply from the environment still needs this database\'s label', async () => {
  const { d } = deps([], { source: 'environment' })
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--production', '--apply'], d)).rejects.toThrow(/--apply needs --host/)
  expect(d.plan).not.toHaveBeenCalled()
})
