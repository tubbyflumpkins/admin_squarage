import type { OldEvent } from '@/carryover/events'
import { paidLinesOf, type NewLegacyOrder, type OldSale } from '@/carryover/sales'
import type { OldTodo } from '@/carryover/todos'
import { numbersFor } from '@/orders/numbers'
import { RunnerError } from './migrations'
import { planEvents, planSales, planTodos, runCarryOver, type CarryOverDeps, type PlanLine, type SaleSource } from './carryOver'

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
    plan: vi.fn(async () => ({ lines })),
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

// The sales. Invented rows: the names are nobody's, and no run may print them.
const sale: OldSale = {
  id: 's1', name: 'Private Ada', productName: 'Chuck', collectionName: 'Tiled', colorName: 'Green', revenueCents: 85000,
  placedAt: '2025-06-30T19:00:00.000Z', createdAt: '2025-08-20T01:10:00.000Z', deliveryMethod: 'local', channelName: 'Flea', status: 'fulfilled',
  notes: 'Private notes', subtasks: [{ text: 'Private subtask', completed: true }],
}
const sales: OldSale[] = [
  sale,
  { ...sale, id: 's2', productName: 'Harper', colorName: null, revenueCents: 45000, createdAt: '2025-08-20T01:11:00.000Z' },
  { ...sale, id: 's3', name: 'Private Ben', status: 'dead', revenueCents: 50000, placedAt: '2025-07-21T00:00:00.000Z', channelName: null },
  { ...sale, id: 's4', name: 'Private Cy', status: 'in_progress', revenueCents: 75000, placedAt: '2026-12-05T20:00:00.000Z', deliveryMethod: 'shipping', productName: 'Speakers', collectionName: 'Blob', colorName: null },
  { ...sale, id: 's5', name: 'Private Di', status: 'in_progress', revenueCents: null, placedAt: '2026-12-05T20:00:00.000Z', deliveryMethod: 'shipping', createdAt: '2025-08-20T01:12:00.000Z' },
  { ...sale, id: 's6', name: 'Private Eve', status: 'shipped' },
]
function source(over: Partial<SaleSource> = {}): SaleSource {
  return { sales, users, leadDays: 30, buildOwnerId: 'u-dylan', carriedOrders: new Set(), carriedLines: new Set(), ...over }
}
const rowsOf = (lines: PlanLine<NewLegacyOrder>[]) => lines.flatMap((l) => (l.row ? [l.row] : []))

test('planSales: one line per order by sale id, where it stands, day, item and amount, in the order they will be numbered', () => {
  const { lines } = planSales(source(), null)
  expect(lines.map((l) => [l.oldId, l.outcome, l.detail])).toEqual([
    ['s1', 'carry', 'delivered  2025-06-30  Chuck, Green $850 + s2: Harper $450'],
    ['s6', 'skip', 'status "shipped"'],
    ['s3', 'carry', 'cancelled  2025-07-21  Chuck, Green $500'],
    ['s4', 'carry', 'to make    2026-12-05  Speakers $750  1 build task for Dylan, due 2027-01-04  1 to-do from its subtasks'],
    ['s5', 'carry', 'to make    2026-12-05  Chuck, Green $0 (no amount stored)  1 build task for Dylan, due 2027-01-04  1 to-do from its subtasks'],
  ])
  expect(rowsOf(lines).map((row) => row.order.legacySaleId)).toEqual(['s1', 's3', 's4', 's5'])
  expect(JSON.stringify(lines.map((l) => [l.oldId, l.outcome, l.detail]))).not.toMatch(/Private/)
})

test('planSales: the totals count sales, orders, lines, where they stand and build tasks, and the revenue is numbersFor of what is to be written', () => {
  const { lines, totals } = planSales(source(), null)
  expect(totals).toEqual([
    '6 sales in 5 orders: 4 to add, 0 already carried, 1 skipped.',
    'To add: 5 lines. 1 delivered, 2 to make, 1 cancelled. 2 build tasks, due 2027-01-04. 2 to-dos from subtasks.',
    'Revenue 2025: Jun $1,300. $1,300 in all.',
    'Revenue 2026: Dec $750. $750 in all.',
    'Revenue, every year: $2,050. Paid and not cancelled, as Numbers counts it.',
  ])
  const paid = paidLinesOf(rowsOf(lines))
  expect(numbersFor(2025, paid, []).revenueCents + numbersFor(2026, paid, []).revenueCents).toBe(205000)
  expect(numbersFor(2025, paid, []).months[5].revenueCents).toBe(130000)
  expect(totals!.join('\n')).not.toMatch(/Private/)
})

test('planSales: a group whose first sale is already an order is left alone, and a sale typed into it since is named', () => {
  const carried = planSales(source({ carriedOrders: new Set(['s1']), carriedLines: new Set(['s1', 's2']) }), null)
  expect(carried.lines[0]).toEqual({ oldId: 's1', outcome: 'already carried', detail: '2025-06-30  Chuck, Green $850 + s2: Harper $450' })
  expect(carried.totals![0]).toBe('6 sales in 5 orders: 3 to add, 1 already carried, 1 skipped.')

  const grown = planSales(source({ carriedOrders: new Set(['s1']), carriedLines: new Set(['s1']) }), null)
  expect(grown.lines[0]).toMatchObject({ outcome: 'already carried', detail: '2025-06-30  Chuck, Green $850 + s2: Harper $450  s2 is not on the carried order: add it by hand' })
  expect(grown.lines[0].row).toBeUndefined()
})

test('planSales: a sale that is already a line of another carried order skips its group, so no batch fails on it', () => {
  const { lines } = planSales(source({ carriedLines: new Set(['s2']) }), null)
  expect(lines[0]).toEqual({ oldId: 's1', outcome: 'skip', detail: 's2 is already a line of a carried order' })
})

test('planSales: every sale carried, nothing is left and no revenue is listed', () => {
  const all = new Set(['s1', 's2', 's3', 's4', 's5'])
  const { lines, totals } = planSales(source({ carriedOrders: all, carriedLines: all, buildOwnerId: null }), null)
  expect(rowsOf(lines)).toEqual([])
  expect(totals).toEqual(['6 sales in 5 orders: 0 to add, 4 already carried, 1 skipped.'])
})

test('planSales: build tasks go to whoever Settings names; --owner is then not used, and the totals say so', () => {
  const { lines, totals } = planSales(source({ buildOwnerId: 'u-thomas' }), 'Dylan')
  expect(rowsOf(lines).flatMap((row) => row.tasks.filter((t) => t.itemId !== null).map((t) => t.ownerId))).toEqual(['u-thomas', 'u-thomas'])
  expect(lines[3].detail).toMatch(/1 build task for Thomas, due 2027-01-04/)
  expect(totals!.at(-1)).toBe('--owner is not used: Settings already names who build tasks go to.')
})

test('planSales: with nobody named in Settings and an open sale to carry, --owner is needed and names one person by first name', () => {
  expect(() => planSales(source({ buildOwnerId: null }), null)).toThrow(RunnerError)
  expect(() => planSales(source({ buildOwnerId: null }), null)).toThrow(/Settings names nobody for them\. Add --owner "<first name>"\. Nothing written\./)
  expect(() => planSales(source({ buildOwnerId: null }), 'Mateo')).toThrow(/--owner "Mateo" is nobody's first name\. Give a first name only\. Nothing written\./)
  // The match is the first word of a user's name, so a full name is nobody's: the words say what to give instead
  expect(() => planSales(source({ buildOwnerId: null, users: [{ id: 'u-ada', name: 'Ada Invented' }] }), 'Ada Invented')).toThrow(/--owner "Ada Invented" is nobody's first name\. Give a first name only\./)
  expect(() => planSales(source({ buildOwnerId: null, users: [...users, { id: 'u-d2', name: 'Dylan Two' }] }), 'dylan')).toThrow(/--owner "dylan" is the first name of two or more people\. Nothing written\./)

  const { lines } = planSales(source({ buildOwnerId: null }), ' thomas ')
  expect(rowsOf(lines).flatMap((row) => row.tasks.filter((t) => t.itemId !== null).map((t) => t.ownerId))).toEqual(['u-thomas', 'u-thomas'])
  expect(lines[3].detail).toMatch(/1 build task for Thomas, due 2027-01-04/)
})

test('planSales: with no open sale left to carry, nobody is needed', () => {
  const closed = sales.filter((s) => s.status !== 'in_progress')
  expect(planSales(source({ sales: closed, buildOwnerId: null }), null).lines.filter((l) => l.row)).toHaveLength(2)
  const carried = planSales(source({ buildOwnerId: null, carriedOrders: new Set(['s4', 's5']), carriedLines: new Set(['s4', 's5']) }), null)
  expect(carried.lines.filter((l) => l.row)).toHaveLength(2)
  expect(planSales(source({ sales: closed, buildOwnerId: null }), 'Dylan').totals!.at(-1)).toBe('--owner is not used: no open sale is left to carry.')
})

test('sales: a dry run prints the plan and its own totals, hands --owner to the plan, and writes nothing', async () => {
  const plan = vi.fn(async ({ owner }: { owner: string | null }) => planSales(source({ buildOwnerId: null }), owner))
  const { d, out, text } = deps<NewLegacyOrder>([], { plan })
  expect(await runCarryOver('sales', 'carry-over-sales.ts', ['--owner', 'Dylan'], d)).toBe(0)
  expect(plan).toHaveBeenCalledWith({ owner: 'Dylan' })
  expect(out[0]).toBe('Database: ep-copy-123, from .env.local (the copy). Dry run, nothing will be written.')
  expect(text()).toMatch(/^s4  carry {12}to make {4}2026-12-05  Speakers \$750  1 build task for Dylan, due 2027-01-04/m)
  expect(text()).toMatch(/^6 sales in 5 orders: 4 to add, 0 already carried, 1 skipped\.$/m)
  expect(text()).toMatch(/^Revenue, every year: \$2,050\./m)
  expect(text()).toMatch(/Dry run: would add 4\. Add --apply --host ep-copy-123 to write, and keep --owner "Dylan"\.$/)
  expect(text()).not.toMatch(/Private/)
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('a dry run\'s closing hint repeats the flags the run was given, so the apply it describes is the whole command', async () => {
  const plan = vi.fn(async ({ owner }: { owner: string | null }) => planSales(source({ buildOwnerId: null }), owner))
  const sales = deps<NewLegacyOrder>([], { source: 'environment', plan })
  expect(await runCarryOver('sales', 'carry-over-sales.ts', ['--production', '--owner', 'Dylan'], sales.d)).toBe(0)
  expect(sales.out.at(-1)).toBe('Dry run: would add 4. Add --apply --host ep-copy-123 to write, and keep --production --owner "Dylan".')

  const owner = deps<NewLegacyOrder>([], { plan })
  await runCarryOver('sales', 'carry-over-sales.ts', ['--owner', 'thomas'], owner.d)
  expect(owner.out.at(-1)).toBe('Dry run: would add 4. Add --apply --host ep-copy-123 to write, and keep --owner "thomas".')

  const todo = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }), { source: 'environment' })
  await runCarryOver('to-dos', 'carry-over-todos.ts', ['--production'], todo.d)
  expect(todo.out.at(-1)).toBe('Dry run: would add 3. Add --apply --host ep-copy-123 to write, and keep --production.')

  // Given no flag, it names none
  const plain = deps(planTodos({ todos, subtasks: new Map(), users, carried: new Set() }))
  await runCarryOver('to-dos', 'carry-over-todos.ts', [], plain.d)
  expect(plain.out.at(-1)).toBe('Dry run: would add 3. Add --apply --host ep-copy-123 to write.')
})

test('sales: --apply hands every order to add to one batch, in the order they will be numbered', async () => {
  const { d, text } = deps<NewLegacyOrder>([], { plan: vi.fn(async () => planSales(source(), null)) })
  expect(await runCarryOver('sales', 'carry-over-sales.ts', ['--apply', '--host', 'ep-copy-123'], d)).toBe(0)
  expect(d.insertAll).toHaveBeenCalledTimes(1)
  expect(vi.mocked(d.insertAll).mock.calls[0][0].map((row) => row.order.legacySaleId)).toEqual(['s1', 's3', 's4', 's5'])
  expect(text()).toMatch(/Added 4\./)
})

test('sales: a run that needs --owner and has none stops before anything is written', async () => {
  const { d } = deps<NewLegacyOrder>([], { plan: vi.fn(async ({ owner }: { owner: string | null }) => planSales(source({ buildOwnerId: null }), owner)) })
  await expect(runCarryOver('sales', 'carry-over-sales.ts', ['--apply', '--host', 'ep-copy-123'], d)).rejects.toThrow(/--owner/)
  expect(d.insertAll).not.toHaveBeenCalled()
})

test('--owner is the sales script\'s alone, and needs a name', async () => {
  const todo = deps([])
  await expect(runCarryOver('to-dos', 'carry-over-todos.ts', ['--owner', 'Dylan'], todo.d)).rejects.toThrow(/Usage: npx tsx scripts\/carry-over-todos\.ts \[--production\] \[--apply --host <label>\]$/)
  expect(todo.d.plan).not.toHaveBeenCalled()
  for (const args of [['--owner'], ['--owner', '--apply', '--host', 'ep-copy-123']]) {
    const { d } = deps<NewLegacyOrder>([])
    await expect(runCarryOver('sales', 'carry-over-sales.ts', args, d)).rejects.toThrow(/Usage: npx tsx scripts\/carry-over-sales\.ts \[--production\] \[--apply --host <label>\] \[--owner "<first name>"\]$/)
    expect(d.plan).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
  }
})

test('sales: --production is refused from .env.local, and runs from the command\'s environment, apply still naming the label', async () => {
  for (const args of [['--production'], ['--production', '--apply', '--host', 'ep-copy-123', '--owner', 'Dylan']]) {
    const { d } = deps<NewLegacyOrder>([])
    await expect(runCarryOver('sales', 'carry-over-sales.ts', args, d)).rejects.toThrow(/--production, but DATABASE_URL came from \.env\.local, which is the copy\. Nothing read\./)
    expect(d.plan).not.toHaveBeenCalled()
    expect(d.insertAll).not.toHaveBeenCalled()
  }
  const dry = deps<NewLegacyOrder>([], { source: 'environment', plan: vi.fn(async () => planSales(source(), null)) })
  expect(await runCarryOver('sales', 'carry-over-sales.ts', ['--production'], dry.d)).toBe(0)
  expect(dry.out[0]).toBe("Database: ep-copy-123, from this command's environment. Dry run, nothing will be written.")
  expect(dry.text()).not.toMatch(/Caution/)
  expect(dry.d.insertAll).not.toHaveBeenCalled()

  const unnamed = deps<NewLegacyOrder>([], { source: 'environment' })
  await expect(runCarryOver('sales', 'carry-over-sales.ts', ['--production', '--apply'], unnamed.d)).rejects.toThrow(/--apply needs --host/)
  expect(unnamed.d.plan).not.toHaveBeenCalled()

  const apply = deps<NewLegacyOrder>([], { source: 'environment', plan: vi.fn(async () => planSales(source(), null)) })
  expect(await runCarryOver('sales', 'carry-over-sales.ts', ['--production', '--apply', '--host', 'ep-copy-123'], apply.d)).toBe(0)
  expect(apply.out[0]).toBe("Database: ep-copy-123, from this command's environment. APPLY: this run writes to it.")
  expect(apply.d.insertAll).toHaveBeenCalledTimes(1)
})
