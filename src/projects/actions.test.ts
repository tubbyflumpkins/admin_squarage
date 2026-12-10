import { requireSectionForAction, AccessError } from '@/auth/access'
import {
  addProjectLink,
  createProject,
  deleteProject,
  removeProjectLink,
  renameProject,
  saveProjectNotes,
  setProjectDone,
  updateProjectLink,
} from './actions'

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
/** What the one write handed to `values` or `set`. */
function written(): Record<string, unknown> {
  const [call] = writes()
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}

const creator = { id: 'u2', name: 'Mateo', email: 'm@example.com', role: 'creator' as const }
const ADDRESS_MESSAGE = 'Use a web address that starts with http or https.'

beforeEach(() => {
  access.orderProjects = new Set()
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(creator)
})
afterEach(() => vi.restoreAllMocks())

test('a creator may create a project: section projects, a new id, the name trimmed', async () => {
  const result = await createProject({ name: '  Holiday pop-up ' })
  expect(requireSectionForAction).toHaveBeenCalledWith('projects')
  expect(result.ok).toBe(true)
  const id = result.ok ? result.data.id : ''
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  expect(written()).toMatchObject({ id, name: 'Holiday pop-up' })
})

test('a refused session returns ok: false and writes nothing, from every action', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    createProject({ name: 'Pop-up' }),
    renameProject({ id: 'p1', name: 'Pop-up' }),
    saveProjectNotes({ id: 'p1', notes: 'Load-in is 8am.' }),
    setProjectDone({ id: 'p1', done: true }),
    deleteProject({ id: 'p1' }),
    addProjectLink({ projectId: 'p1', label: 'Venue', url: 'https://example.com' }),
    updateProjectLink({ id: 'l1', label: 'Venue', url: 'https://example.com' }),
    removeProjectLink({ id: 'l1' }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['projects'])
})

test('a blank name returns fields.name', async () => {
  const created = await createProject({ name: '   ' })
  expect(!created.ok && created.fields?.name).toBeTruthy()
  const renamed = await renameProject({ id: 'p1', name: '' })
  expect(!renamed.ok && renamed.fields?.name).toBeTruthy()
  expect(fake.calls).toEqual([])
})

test.each(['javascript:alert(1)', 'data:text/html,x', '/relative', ''])('%j is refused as a link address, with its message', async (url) => {
  const added = await addProjectLink({ projectId: 'p1', label: 'Venue', url })
  expect(added).toEqual({ ok: false, message: 'Check the marked fields.', fields: { url: ADDRESS_MESSAGE } })
  const updated = await updateProjectLink({ id: 'l1', label: 'Venue', url })
  expect(updated).toEqual({ ok: false, message: 'Check the marked fields.', fields: { url: ADDRESS_MESSAGE } })
  expect(fake.calls).toEqual([])
})

test('a link is stored with its address made safe: https added to a bare address', async () => {
  fake.results = [[{ id: 'p1' }]]
  const result = await addProjectLink({ projectId: 'p1', label: ' Venue contract ', url: 'example.com/contract' })
  expect(result.ok).toBe(true)
  expect(written()).toMatchObject({ projectId: 'p1', label: 'Venue contract', url: 'https://example.com/contract' })
})

test('a link for a project that is gone is refused', async () => {
  fake.results = [[]]
  const result = await addProjectLink({ projectId: 'gone', label: 'Venue', url: 'https://example.com' })
  expect(result).toEqual({ ok: false, message: 'That project is gone.' })
  expect(writes()).toEqual([])
})

test('a blank label returns fields.label', async () => {
  const result = await addProjectLink({ projectId: 'p1', label: ' ', url: 'https://example.com' })
  expect(!result.ok && result.fields?.label).toBeTruthy()
})

test('deleting an unknown id returns ok: false', async () => {
  fake.results = [[]]
  const result = await deleteProject({ id: 'nobody-knows' })
  expect(result.ok).toBe(false)
  expect(writes().map((c) => c.chain[0])).toEqual(['delete'])
})

test('marking done sets done_at and touches nothing else; reopening clears it', async () => {
  fake.results = [[{ id: 'p1' }]]
  expect((await setProjectDone({ id: 'p1', done: true })).ok).toBe(true)
  expect(writes()).toHaveLength(1)
  expect(Object.keys(written()).sort()).toEqual(['doneAt', 'updatedAt'])
  expect(written().doneAt).not.toBeNull()
  fake.calls = []
  fake.results = [[{ id: 'p1' }]]
  expect((await setProjectDone({ id: 'p1', done: false })).ok).toBe(true)
  expect(written().doneAt).toBeNull()
})

test('renaming, saving notes or changing a link that is gone says so', async () => {
  expect(await renameProject({ id: 'gone', name: 'Pop-up' })).toEqual({ ok: false, message: 'That project is gone.' })
  expect(await saveProjectNotes({ id: 'gone', notes: '' })).toEqual({ ok: false, message: 'That project is gone.' })
  expect(await updateProjectLink({ id: 'gone', label: 'Venue', url: 'https://example.com' })).toEqual({ ok: false, message: 'That link is gone.' })
})

test('removing a link that is already gone is ok, on purpose: the person wanted it gone, and it is', async () => {
  fake.results = [[]]
  expect(await removeProjectLink({ id: 'gone' })).toEqual({ ok: true, data: undefined })
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await createProject({ name: 'Pop-up' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }

test("an order's project cannot be renamed, marked done or deleted from here, by anyone; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  for (const who of [creator, admin]) {
    vi.mocked(requireSectionForAction).mockResolvedValue(who)
    expect(await renameProject({ id: 'p-order', name: 'Pop-up' })).toEqual({ ok: false, message: 'This belongs to an order.' })
    expect(await setProjectDone({ id: 'p-order', done: true })).toEqual({ ok: false, message: 'This belongs to an order.' })
    expect(await deleteProject({ id: 'p-order' })).toEqual({ ok: false, message: 'This belongs to an order.' })
  }
  expect(writes()).toEqual([])
})

test("a creator cannot write an order's project's notes or links; nothing is written", async () => {
  access.orderProjects = new Set(['p-order'])
  expect(await saveProjectNotes({ id: 'p-order', notes: 'x' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ id: 'p-order' }]]
  expect(await addProjectLink({ projectId: 'p-order', label: 'Venue', url: 'https://example.com' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ projectId: 'p-order' }]]
  expect(await updateProjectLink({ id: 'l1', label: 'Venue', url: 'https://example.com' })).toEqual({ ok: false, message: 'Not allowed.' })
  fake.results = [[{ projectId: 'p-order' }]]
  expect(await removeProjectLink({ id: 'l1' })).toEqual({ ok: false, message: 'Not allowed.' })
  expect(writes()).toEqual([])
})

test("an admin may write an order's project's notes and links", async () => {
  access.orderProjects = new Set(['p-order'])
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
  fake.results = [[{ id: 'p-order' }]]
  expect((await saveProjectNotes({ id: 'p-order', notes: 'x' })).ok).toBe(true)
  fake.results = [[{ id: 'p-order' }]]
  expect((await addProjectLink({ projectId: 'p-order', label: 'Venue', url: 'https://example.com' })).ok).toBe(true)
  fake.results = [[{ projectId: 'p-order' }], [{ projectId: 'p-order' }]]
  expect((await updateProjectLink({ id: 'l1', label: 'Venue', url: 'https://example.com' })).ok).toBe(true)
  fake.results = [[{ projectId: 'p-order' }], [{ projectId: 'p-order' }]]
  expect((await removeProjectLink({ id: 'l1' })).ok).toBe(true)
  expect(writes().map((c) => c.chain[0])).toEqual(['update', 'insert', 'update', 'delete'])
})
