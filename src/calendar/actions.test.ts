import { requireSectionForAction, AccessError } from '@/auth/access'
import { deleteEvent, saveEvent } from './actions'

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
  NOT_ALLOWED: 'Not allowed.',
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

const creator = { id: 'u2', name: 'Mateo', email: 'm@example.com', role: 'creator' as const }

beforeEach(() => {
  access.orderProjects = new Set()
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
})
afterEach(() => vi.restoreAllMocks())

const event = {
  title: 'Studio meeting',
  startDay: '2026-12-08',
  endDay: '2026-12-08',
  allDay: false,
  startTime: '14:00',
  endTime: '15:00',
  location: '',
  notes: '',
  repeat: null,
  repeatUntil: null,
  projectId: null,
}

/** The values the one insert or update was given. */
function written(kind: 'insert' | 'update'): Record<string, unknown> {
  const call = fake.calls.find((c) => c.chain[0] === kind)!
  return call.args[call.chain.indexOf(kind === 'insert' ? 'values' : 'set')][0] as Record<string, unknown>
}

async function refusedField(changes: Record<string, unknown>, field: string) {
  const result = await saveEvent({ ...event, ...changes })
  expect(result.ok).toBe(false)
  expect(!result.ok && result.fields?.[field]).toBeTruthy()
  expect(writes()).toEqual([])
  return !result.ok ? result.fields?.[field] : undefined
}

test('a refused session returns ok: false and writes nothing, from both actions', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  for (const result of await Promise.all([saveEvent(event), deleteEvent({ id: 'e1' })])) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(requireSectionForAction).toHaveBeenCalledWith('calendar')
})

test('a blank title is refused', async () => {
  await refusedField({ title: '   ' }, 'title')
})

test('an end day before the start day is refused on the end day', async () => {
  expect(await refusedField({ endDay: '2026-12-07' }, 'endDay')).toBe('The end is before the start.')
})

test('an end time before the start time on the same day is refused on the end time', async () => {
  expect(await refusedField({ startTime: '15:00', endTime: '14:30' }, 'endTime')).toBe('The end is before the start.')
})

test('an end time before the start time is fine on a later day', async () => {
  expect((await saveEvent({ ...event, endDay: '2026-12-09', startTime: '20:00', endTime: '02:00' })).ok).toBe(true)
})

test.each(['9am', '25:00', '14:60', '1400', '14:00:00'])('a time that is not HH:MM (%j) is refused', async (time) => {
  await refusedField({ startTime: time }, 'startTime')
})

test('a timed event needs both times', async () => {
  await refusedField({ endTime: null }, 'endTime')
  await refusedField({ startTime: null }, 'startTime')
})

test('an Until day before the start is refused', async () => {
  await refusedField({ repeat: 'weekly', repeatUntil: '2026-12-01' }, 'repeatUntil')
})

test('a day that is not a real day is refused', async () => {
  await refusedField({ startDay: '2026-02-30' }, 'startDay')
})

test('an unknown project is refused, and nothing is written', async () => {
  // the projects lookup finds nothing
  fake.results = [[]]
  await refusedField({ projectId: 'gone' }, 'projectId')
})

test('a creator may save: a new event with a new id, its title trimmed', async () => {
  const result = await saveEvent({ ...event, title: '  Studio meeting  ' })
  expect(result.ok).toBe(true)
  expect(requireSectionForAction).toHaveBeenCalledWith('calendar')
  const values = written('insert')
  expect(values).toMatchObject({ title: 'Studio meeting', startDay: '2026-12-08', endDay: '2026-12-08', startTime: '14:00', endTime: '15:00', repeat: null, repeatUntil: null, projectId: null })
  expect(values.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(result.ok && result.data.id).toBe(values.id)
})

test('an all-day event stores no times, whatever the times say', async () => {
  expect((await saveEvent({ ...event, allDay: true, startTime: 'junk', endTime: null })).ok).toBe(true)
  expect(written('insert')).toMatchObject({ startTime: null, endTime: null })
})

test('no repeat stores no Until day', async () => {
  expect((await saveEvent({ ...event, repeat: null, repeatUntil: '2027-01-01' })).ok).toBe(true)
  expect(written('insert')).toMatchObject({ repeat: null, repeatUntil: null })
})

test('saving an event changes the whole series and marks it updated', async () => {
  // the project exists, the stored row is found, the update lands
  fake.results = [[{ id: 'p1' }], [{ projectId: null }], [{ id: 'e1' }]]
  const result = await saveEvent({ ...event, id: 'e1', repeat: 'weekly', repeatUntil: '2027-03-01', projectId: 'p1' })
  expect(result).toEqual({ ok: true, data: { id: 'e1' } })
  const set = written('update')
  expect(set).toMatchObject({ repeat: 'weekly', repeatUntil: '2027-03-01', projectId: 'p1' })
  expect(set.updatedAt).toBeDefined()
})

test('saving an event that is gone says so', async () => {
  fake.results = [[]]
  expect(await saveEvent({ ...event, id: 'gone' })).toEqual({ ok: false, message: 'That event is gone.' })
  expect(writes()).toEqual([])
})

test('deleting an event, or one already gone, is ok', async () => {
  // found, then deleted; the second time found nowhere, so nothing to delete
  fake.results = [[{ projectId: 'p1' }], [], []]
  expect(await deleteEvent({ id: 'e1' })).toEqual({ ok: true, data: undefined })
  expect(await deleteEvent({ id: 'e1' })).toEqual({ ok: true, data: undefined })
  expect(writes().map((c) => c.chain[0])).toEqual(['delete'])
})

test("a creator cannot put an event into an order's project, change one in it, or delete one in it; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  fake.results = [[{ id: 'p-order' }]]
  expect(await saveEvent({ ...event, projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  // an event already in it, its title changed and left in it, or moved out
  fake.results = [[{ id: 'p-order' }], [{ projectId: 'p-order' }]]
  expect(await saveEvent({ ...event, id: 'e1', title: 'Renamed', projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ projectId: 'p-order' }]]
  expect(await saveEvent({ ...event, id: 'e1', projectId: null })).toEqual({ ok: false, message: 'Not allowed.' })
  // an event of its own, moved into it
  fake.results = [[{ id: 'p-order' }], [{ projectId: null }]]
  expect(await saveEvent({ ...event, id: 'e1', projectId: 'p-order' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ projectId: 'p-order' }]]
  expect(await deleteEvent({ id: 'e1' })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test("an admin may put an event into an order's project and delete it", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue({ ...creator, role: 'admin' })
  fake.results = [[{ id: 'p-order' }]]
  expect((await saveEvent({ ...event, projectId: 'p-order' })).ok).toBe(true)
  fake.results = [[{ projectId: 'p-order' }]]
  expect((await deleteEvent({ id: 'e1' })).ok).toBe(true)
  expect(writes().map((c) => c.chain[0])).toEqual(['insert', 'delete'])
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await saveEvent(event)).toEqual({ ok: false, message: 'That did not save. Try again.' })
})
