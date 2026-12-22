import bcrypt from 'bcryptjs'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { taxReadiness } from '@/payments/stripe'
import * as actions from './actions'
import { addUser, changeOwnPassword, resetUserPassword, saveBuildOwner, saveLeadTime, saveLocalDelivery, saveShipFrom, saveShippingHandling, saveStripeTax, setUserRole } from './actions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// Stripe Tax's readiness, which turning the tax switch on asks first: ready unless a test says otherwise
vi.mock('@/payments/stripe', () => ({ taxReadiness: vi.fn(async () => 'ready') }))

// A stand-in database: every query is recorded as the chain of calls that built it, and each one awaited takes
// the next queued result (an empty list when none is queued). A queued Error is thrown instead.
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
            const settled = result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => settled.then(resolve, reject)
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
/** What a builder write handed to `values` or `set`. */
function written(call = writes()[0]): Record<string, unknown> {
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}
/** Every value a write carried: the params of executed SQL, or what was handed to values or set. */
function writtenValues(): unknown[] {
  return writes().flatMap((call) => (call.chain[0] === 'execute' ? new PgDialect().sqlToQuery(call.args[0][0] as SQL).params : Object.values(written(call))))
}

const admin = { id: 'u-admin', name: 'Thomas', email: 't@example.com', role: 'admin' as const }
const PASSWORD = 'correct horse battery'
const NEW_PASSWORD = 'another long secret'

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockReset().mockResolvedValue(admin)
})
afterEach(() => vi.restoreAllMocks())

describe('who may', () => {
  test("a creator's session is refused by every settings action, under section settings, and nothing is read or written", async () => {
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
    const results = await Promise.all([
      addUser({ name: 'A', email: 'a@example.com', role: 'admin', password: PASSWORD }),
      setUserRole({ id: 'u2', role: 'admin' }),
      resetUserPassword({ id: 'u2', password: PASSWORD }),
      saveLeadTime({ days: 31 }),
      saveBuildOwner({ userId: 'u2' }),
      saveStripeTax({ on: true }),
      saveShipFrom(SHIP_FROM),
      saveLocalDelivery({ enabled: true, radiusMiles: 20, feeCents: 0 }),
      saveShippingHandling({ cents: 0 }),
    ])
    for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
    expect(fake.calls).toEqual([])
    for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['settings'])
  })

  test('changing your own password is guarded by section account', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(401))
    expect(await changeOwnPassword({ current: PASSWORD, next: NEW_PASSWORD })).toEqual({ ok: false, message: 'You are signed out. Sign in again.' })
    expect(vi.mocked(requireSectionForAction).mock.calls).toEqual([['account']])
    expect(fake.calls).toEqual([])
  })
})

describe('addUser', () => {
  const good = { name: ' New Person ', email: '  New@Example.COM ', role: 'creator', password: PASSWORD }

  test('stores the email trimmed and lower-cased, the role exactly, and a bcrypt hash at cost 10', async () => {
    fake.results = [{ rows: [{ id: 'x' }] }]
    const result = await addUser(good)
    expect(result).toEqual({ ok: true, data: undefined })
    const [query] = executed()
    expect(query.sql).toMatch(/insert into users/)
    const [id, name, email, hash, role] = query.params as string[]
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(name).toBe('New Person')
    expect(email).toBe('new@example.com')
    expect(role).toBe('creator')
    expect(hash).toMatch(/^\$2[aby]\$10\$/)
    expect(await bcrypt.compare(PASSWORD, hash)).toBe(true)
    // The hash is the only form the password takes in the write
    expect(writtenValues()).not.toContain(PASSWORD)
  })

  test('a duplicate differing only by case is refused on the email, by the one guarded statement', async () => {
    // The insert's where not exists found the email, compared lower-cased, and added nothing
    fake.results = [{ rows: [] }]
    const result = await addUser({ ...good, email: 'NEW@example.com' })
    expect(result).toEqual({ ok: false, message: 'Check the marked fields.', fields: { email: 'Someone has that email already.' } })
    const [query] = executed()
    expect(query.sql).toMatch(/where not exists \(select 1 from users where lower\(email\) = \$\d+\)/)
    expect(writes()).toHaveLength(1)
  })

  test('two adds at once: the unique index refusing the second is the same answer', async () => {
    const violation = Object.assign(new Error('Failed query: insert into users ... params: secret'), { cause: { code: '23505', constraint: 'users_email_unique' } })
    fake.results = [violation]
    expect(await addUser(good)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { email: 'Someone has that email already.' } })
  })

  test('any other unique violation is the general failure, not a taken email', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.results = [Object.assign(new Error('duplicate key'), { cause: { code: '23505', constraint: 'users_pkey' } })]
    expect(await addUser(good)).toEqual({ ok: false, message: 'That did not save. Try again.' })
  })

  test('a role other than admin or creator, a bad email, no name or a short password: nothing is written', async () => {
    for (const input of [
      { ...good, role: 'user' },
      { ...good, role: 'ADMIN' },
      { ...good, email: 'not an email' },
      { ...good, name: '  ' },
      { ...good, password: '123456789' },
      { ...good, password: 'a'.repeat(73) },
    ]) {
      const result = await addUser(input)
      expect(result.ok).toBe(false)
    }
    expect(fake.calls).toEqual([])
    const short = await addUser({ ...good, password: '123456789' })
    expect(short).toEqual({ ok: false, message: 'Check the marked fields.', fields: { password: 'Use at least 10 characters.' } })
  })
})

describe('setUserRole', () => {
  const people = (...rows: [string, string][]) => rows.map(([id, role]) => ({ id, role }))

  test('promotes with the one guarded statement and answers ok', async () => {
    fake.results = [people(['u-admin', 'admin'], ['u2', 'creator']), { rows: [{ found: true, changed: true }] }]
    expect(await setUserRole({ id: 'u2', role: 'admin' })).toEqual({ ok: true, data: undefined })
    const [query] = executed()
    expect(query.params).toEqual(expect.arrayContaining(['admin', 'u2', 'u-admin']))
  })

  test('your own role is refused, and nothing is written', async () => {
    fake.results = [people(['u-admin', 'admin'], ['u2', 'admin'])]
    expect(await setUserRole({ id: 'u-admin', role: 'creator' })).toEqual({ ok: false, message: 'You cannot change your own role.' })
    expect(writes()).toEqual([])
  })

  test('demoting the only admin is refused before the write', async () => {
    fake.results = [people(['u-admin', 'creator'], ['u2', 'admin'])]
    expect(await setUserRole({ id: 'u2', role: 'creator' })).toEqual({ ok: false, message: 'There has to be one admin.' })
    expect(writes()).toEqual([])
  })

  test('with one admin, a demotion called with a stale list of two admins is refused by the statement itself', async () => {
    // The read saw two admins; by the time of the write the other was made a creator, so the guarded update changed nothing
    fake.results = [people(['u-admin', 'admin'], ['u2', 'admin']), { rows: [{ found: true, changed: false }] }]
    expect(await setUserRole({ id: 'u2', role: 'creator' })).toEqual({ ok: false, message: 'There has to be one admin.' })
    const [query] = executed()
    // The guard: the admins locked in the same statement, another admin required for a demotion, never the actor's own row
    expect(query.sql).toMatch(/select id from users where role = 'admin' for update/)
    expect(query.sql).toMatch(/update users set role = \$\d+/)
    expect(query.sql).toMatch(/id <> \$\d+/)
    expect(query.sql).toMatch(/exists \(select 1 from admins where admins\.id <> \$\d+\)/)
    // and the actor must still be an admin when the write lands
    expect(query.sql).toMatch(/exists \(select 1 from admins where admins\.id = \$\d+\)/)
  })

  test('an id that does not exist: "That person is gone.", nothing written', async () => {
    fake.results = [people(['u-admin', 'admin'])]
    expect(await setUserRole({ id: 'nobody', role: 'admin' })).toEqual({ ok: false, message: 'That person is gone.' })
    expect(writes()).toEqual([])
    // Gone between the read and the write
    fake.calls = []
    fake.results = [people(['u-admin', 'admin'], ['u2', 'creator']), { rows: [{ found: false, changed: false }] }]
    expect(await setUserRole({ id: 'u2', role: 'admin' })).toEqual({ ok: false, message: 'That person is gone.' })
  })

  test('a role other than admin or creator is refused', async () => {
    expect((await setUserRole({ id: 'u2', role: 'user' })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})

describe('resetUserPassword', () => {
  test("sets the person's password to a bcrypt hash at cost 10, and cuts off their sessions, in one statement", async () => {
    fake.results = [{ rows: [{ changed: true }] }]
    expect(await resetUserPassword({ id: 'u2', password: NEW_PASSWORD })).toEqual({ ok: true, data: undefined })
    expect(writes()).toHaveLength(1)
    const [query] = executed()
    expect(query.sql).toMatch(/update users set password/)
    expect(query.sql).toMatch(/insert into session_cutoffs \(user_id, valid_after\)\s+select id, now\(\) from changed/)
    expect(query.sql).toMatch(/on conflict \(user_id\) do update set valid_after = excluded.valid_after/)
    const [hash, id] = query.params as string[]
    expect(id).toBe('u2')
    expect(hash).toMatch(/^\$2[aby]\$10\$/)
    expect(await bcrypt.compare(NEW_PASSWORD, hash)).toBe(true)
    // Not held to a hash: an admin sets it whatever it was
    expect(query.params).toHaveLength(2)
  })

  test('your own id is refused: your own is changed on /account, with the current one', async () => {
    expect(await resetUserPassword({ id: 'u-admin', password: NEW_PASSWORD })).toEqual({ ok: false, message: 'Change your own password on your account page.' })
    expect(fake.calls).toEqual([])
  })

  test('an id that does not exist: "That person is gone."', async () => {
    fake.results = [{ rows: [{ changed: false }] }]
    expect(await resetUserPassword({ id: 'nobody', password: NEW_PASSWORD })).toEqual({ ok: false, message: 'That person is gone.' })
  })

  test('a short password writes nothing', async () => {
    expect(await resetUserPassword({ id: 'u2', password: 'short' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { password: 'Use at least 10 characters.' } })
    expect(fake.calls).toEqual([])
  })
})

describe('changeOwnPassword', () => {
  let stored: string
  beforeAll(async () => {
    stored = await bcrypt.hash(PASSWORD, 10)
  })

  test("checks the current password against the session user's own row, never an id from the form", async () => {
    fake.results = [[{ password: stored }], { rows: [{ changed: true }] }]
    expect(await changeOwnPassword({ id: 'someone-else', current: PASSWORD, next: NEW_PASSWORD })).toEqual({ ok: true, data: undefined })
    const reads = fake.calls.filter((c) => c.chain[0] === 'select')
    expect(reads).toHaveLength(1)
    // Both the read and the write name the session's id; the form's id appears nowhere
    const whereOf = (call: (typeof fake.calls)[number]) => new PgDialect().sqlToQuery(call.args[call.chain.indexOf('where')][0] as SQL).params
    expect(whereOf(reads[0])).toEqual(['u-admin'])
    expect(writes()).toHaveLength(1)
    const [query] = executed()
    const [hash, id, held] = query.params as string[]
    expect(await bcrypt.compare(NEW_PASSWORD, hash)).toBe(true)
    expect(id).toBe('u-admin')
    // Held to the hash that was checked
    expect(held).toBe(stored)
    expect(query.sql).toMatch(/where id = \$2 and password = \$3/)
  })

  test('the new password and the cutoff of every older session are written together, in one statement', async () => {
    fake.results = [[{ password: stored }], { rows: [{ changed: true }] }]
    await changeOwnPassword({ current: PASSWORD, next: NEW_PASSWORD })
    const [query] = executed()
    expect(query.sql).toMatch(/update users set password/)
    expect(query.sql).toMatch(/insert into session_cutoffs \(user_id, valid_after\)\s+select id, now\(\) from changed/)
  })

  test('a wrong current password writes nothing', async () => {
    fake.results = [[{ password: stored }]]
    expect(await changeOwnPassword({ current: 'not my password', next: NEW_PASSWORD })).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { current: 'That is not your current password.' },
    })
    expect(writes()).toEqual([])
  })

  test('the new password must differ from the current one, and be a good one', async () => {
    expect(await changeOwnPassword({ current: PASSWORD, next: PASSWORD })).toEqual({
      ok: false,
      message: 'Check the marked fields.',
      fields: { next: 'Use a new password, not your current one.' },
    })
    expect(await changeOwnPassword({ current: PASSWORD, next: 'short' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { next: 'Use at least 10 characters.' } })
    expect(writes()).toEqual([])
  })

  test('a password changed meanwhile (the guarded update matched nothing) is not written over', async () => {
    fake.results = [[{ password: stored }], { rows: [{ changed: false }] }]
    expect(await changeOwnPassword({ current: PASSWORD, next: NEW_PASSWORD })).toEqual({ ok: false, message: 'That did not save. Try again.' })
  })
})

const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }

describe('the shipping settings', () => {
  test('ship-from is stored as JSON on ship_from, with the state in capitals', async () => {
    expect(await saveShipFrom({ ...SHIP_FROM, state: ' ca ' })).toEqual({ ok: true, data: undefined })
    const [call] = writes()
    expect(call.chain).toEqual(['insert', 'values', 'onConflictDoUpdate'])
    expect(written(call)).toMatchObject({ key: 'ship_from' })
    expect(JSON.parse(written(call).value as string)).toEqual(SHIP_FROM)
  })

  test('the studio\'s own email is optional on ship-from, kept trimmed when given; a value that is not an email is refused (A6: USPS asks for one on a label)', async () => {
    expect(await saveShipFrom({ ...SHIP_FROM, email: ' studio@example.test ' })).toEqual({ ok: true, data: undefined })
    expect(JSON.parse(written().value as string)).toEqual({ ...SHIP_FROM, email: 'studio@example.test' })
    fake.calls = []
    expect(await saveShipFrom({ ...SHIP_FROM, email: '' })).toEqual({ ok: true, data: undefined })
    expect(JSON.parse(written().value as string)).toEqual({ ...SHIP_FROM, email: '' })
    fake.calls = []
    expect(await saveShipFrom({ ...SHIP_FROM, email: 'not an email' })).toMatchObject({ ok: false, fields: { email: 'Enter an email address like name@example.com.' } })
    expect(fake.calls).toEqual([])
  })

  test('ship-from with a missing street, a bad state or ZIP, or an extra key is refused and nothing is written', async () => {
    for (const bad of [{ ...SHIP_FROM, street1: ' ' }, { ...SHIP_FROM, state: 'Calif' }, { ...SHIP_FROM, zip: '9001' }, { ...SHIP_FROM, extra: 1 }, null]) {
      expect((await saveShipFrom(bad)).ok).toBe(false)
    }
    expect(fake.calls).toEqual([])
  })

  test('local delivery: a free-from amount is stored with the rest, left out when not given, and refused at 0 or in part cents', async () => {
    expect(await saveLocalDelivery({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 25_000 })).toEqual({ ok: true, data: undefined })
    expect(JSON.parse(written().value as string)).toEqual({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 25_000 })
    fake.calls = []
    expect(await saveLocalDelivery({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: undefined })).toEqual({ ok: true, data: undefined })
    expect(JSON.parse(written().value as string)).toEqual({ enabled: true, radiusMiles: 10, feeCents: 2000 })
    fake.calls = []
    expect(await saveLocalDelivery({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 0 })).toMatchObject({ ok: false, fields: { freeFromCents: 'Enter an amount above $0, or leave it empty.' } })
    expect((await saveLocalDelivery({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 10.5 })).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })

  test('local delivery: the radius must be above 0, the fee whole cents from 0 (a free delivery is allowed)', async () => {
    expect(await saveLocalDelivery({ enabled: true, radiusMiles: 12.5, feeCents: 0 })).toEqual({ ok: true, data: undefined })
    expect(written()).toMatchObject({ key: 'local_delivery' })
    expect(JSON.parse(written().value as string)).toEqual({ enabled: true, radiusMiles: 12.5, feeCents: 0 })
    fake.calls = []
    for (const bad of [{ enabled: true, radiusMiles: 0, feeCents: 0 }, { enabled: true, radiusMiles: 10, feeCents: -1 }, { enabled: true, radiusMiles: 10, feeCents: 1.5 }, { enabled: 'yes', radiusMiles: 10, feeCents: 0 }]) {
      expect((await saveLocalDelivery(bad)).ok).toBe(false)
    }
    expect(fake.calls).toEqual([])
  })

  test('handling: whole cents from 0', async () => {
    expect(await saveShippingHandling({ cents: 250 })).toEqual({ ok: true, data: undefined })
    expect(written()).toMatchObject({ key: 'shipping_handling', value: '{"cents":250}' })
    fake.calls = []
    for (const bad of [{ cents: -1 }, { cents: 2.5 }, { cents: '5' }, {}]) expect((await saveShippingHandling(bad)).ok).toBe(false)
    expect(fake.calls).toEqual([])
  })
})

describe('saveLeadTime', () => {
  test('0, 366, 2.5 and text are refused, and nothing is written', async () => {
    for (const days of [0, 366, 2.5, -1, '31', null]) {
      expect(await saveLeadTime({ days })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { days: 'Enter a whole number from 1 to 365.' } })
    }
    expect(fake.calls).toEqual([])
  })

  test('1 and 365 are kept; the value is written with one upsert on lead_time_days', async () => {
    for (const days of [1, 365, 31]) {
      fake.calls = []
      expect(await saveLeadTime({ days })).toEqual({ ok: true, data: undefined })
      const [call] = writes()
      expect(call.chain).toEqual(['insert', 'values', 'onConflictDoUpdate'])
      expect(written(call)).toMatchObject({ key: 'lead_time_days', value: String(days) })
    }
  })
})

describe('saveBuildOwner', () => {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

  test('a person is stored by one upsert that takes the id from the users table itself', async () => {
    fake.results = [{ rows: [{ key: 'build_owner_id' }] }]
    expect(await saveBuildOwner({ userId: 'u2' })).toEqual({ ok: true, data: undefined })
    const [statement, ...more] = executed()
    expect(more).toEqual([])
    expect(flat(statement.sql)).toMatch(/^insert into settings \(key, value, updated_at\) select \$1, u\.id, now\(\) from users u where u\.id = \$2 on conflict \(key\) do update set /)
    expect(statement.params).toEqual(['build_owner_id', 'u2'])
  })

  test('an id that is not a user is refused: the upsert found nobody and wrote nothing', async () => {
    fake.results = [{ rows: [] }]
    expect(await saveBuildOwner({ userId: 'gone' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { userId: 'Pick someone from the list.' } })
  })

  test('Nobody removes the setting', async () => {
    expect(await saveBuildOwner({ userId: null })).toEqual({ ok: true, data: undefined })
    expect(writes().map((call) => call.chain)).toEqual([['delete', 'where']])
  })

  test('anything but an id or null is refused, and nothing is written', async () => {
    for (const userId of ['', 7, undefined, 'x'.repeat(256)]) {
      const result = await saveBuildOwner({ userId })
      expect(result.ok).toBe(false)
      expect(!result.ok && result.fields?.userId).toBeTruthy()
    }
    expect(fake.calls).toEqual([])
  })
})

test('there is no bank switch to save any more: payment methods are switched in Stripe', () => {
  expect(Object.keys(actions)).not.toContain('savePayByBank')
})

describe.each([
  ['saveStripeTax', saveStripeTax, 'stripe_tax'],
] as const)('%s', (_, save, key) => {
  test('on and off are each one upsert of the switch, stored as the words its reader takes', async () => {
    for (const [on, value] of [[true, 'true'], [false, 'false']] as const) {
      fake.calls = []
      expect(await save({ on })).toEqual({ ok: true, data: undefined })
      const [call, ...more] = writes()
      expect(more).toEqual([])
      expect(call.chain).toEqual(['insert', 'values', 'onConflictDoUpdate'])
      expect(written(call)).toMatchObject({ key, value })
      const conflict = call.args[call.chain.indexOf('onConflictDoUpdate')][0] as { set: Record<string, unknown> }
      expect(conflict.set).toMatchObject({ value })
    }
  })

  test('anything but true or false is refused, and nothing is written', async () => {
    for (const input of [{ on: 'true' }, { on: 1 }, { on: null }, {}, null, 'on']) {
      const result = await save(input)
      expect(result.ok).toBe(false)
    }
    expect(fake.calls).toEqual([])
  })
})

describe('saveStripeTax and Stripe Tax\'s readiness', () => {
  test('turning it on is refused while Stripe\'s tax settings are not set up, and nothing is written', async () => {
    vi.mocked(taxReadiness).mockResolvedValueOnce('not_set_up')
    expect(await saveStripeTax({ on: true })).toEqual({ ok: false, message: 'Stripe Tax is not set up yet. Add your business address in Stripe first.' })
    expect(writes()).toEqual([])
  })

  test('turning it on is refused while a key is set and Stripe Tax could not be checked, and nothing is written', async () => {
    vi.mocked(taxReadiness).mockResolvedValueOnce('unknown')
    expect(await saveStripeTax({ on: true })).toEqual({ ok: false, message: 'Could not check Stripe Tax. Try again.' })
    expect(writes()).toEqual([])
  })

  test.each(['ready', 'no_registration', null] as const)('turning it on with Stripe Tax %s is saved (no registration: the card warns; null: no key)', async (state) => {
    vi.mocked(taxReadiness).mockResolvedValueOnce(state)
    expect(await saveStripeTax({ on: true })).toEqual({ ok: true, data: undefined })
    expect(written(writes()[0])).toMatchObject({ key: 'stripe_tax', value: 'true' })
  })

  test('turning it off always works, and asks Stripe nothing', async () => {
    vi.mocked(taxReadiness).mockClear()
    expect(await saveStripeTax({ on: false })).toEqual({ ok: true, data: undefined })
    expect(taxReadiness).not.toHaveBeenCalled()
    expect(written(writes()[0])).toMatchObject({ key: 'stripe_tax', value: 'false' })
  })
})

describe('no password or hash leaves an action', () => {
  test('a database failure carrying the hash in its message is logged as a fixed line, and the answer is plain', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const leaky = (params: string) => new Error(`Failed query: update users set password = $1 params: ${params}`)
    fake.results = [leaky('$2b$10$abcdefghijklmnopqrstuv')]
    const reset = await resetUserPassword({ id: 'u2', password: NEW_PASSWORD })
    fake.results = [leaky(PASSWORD)]
    const added = await addUser({ name: 'N', email: 'n@example.com', role: 'admin', password: PASSWORD })
    for (const result of [reset, added]) expect(result).toEqual({ ok: false, message: 'That did not save. Try again.' })
    const logged = JSON.stringify(errors.mock.calls.map((args) => args.map(String)))
    expect(logged).not.toContain('$2b$')
    expect(logged).not.toContain(PASSWORD)
    expect(logged).not.toContain('params')
    expect(errors).toHaveBeenCalled()
  })

  test('a refused password is never echoed back in the answer', async () => {
    const results = [
      await addUser({ name: 'N', email: 'n@example.com', role: 'admin', password: 'tooshort' }),
      await resetUserPassword({ id: 'u2', password: 'x'.repeat(80) }),
      await changeOwnPassword({ current: 'my-current-one', next: 'tooshort' }),
    ]
    const answers = JSON.stringify(results)
    for (const secret of ['tooshort', 'x'.repeat(80), 'my-current-one']) expect(answers).not.toContain(secret)
  })
})
