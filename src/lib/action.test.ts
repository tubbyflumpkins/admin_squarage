import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { AccessError } from '@/auth/access'
import { failureLine, failureOf, postgresCodeOf, refusedBy } from './action'

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/auth/options', () => ({ authOptions: {} }))
vi.mock('@/db', () => ({ db: null }))

afterEach(() => vi.restoreAllMocks())

test('signed out', () => expect(failureOf(new AccessError(401))).toEqual({ ok: false, message: 'You are signed out. Sign in again.' }))

test('a role that may not', () => expect(failureOf(new AccessError(403))).toEqual({ ok: false, message: 'You cannot do that.' }))

test('a ZodError marks each field by its first path segment, first message wins', () => {
  const schema = z.object({ title: z.string().min(1, 'Add a title.'), links: z.array(z.object({ url: z.string().min(1, 'Add an address.') })) })
  const parsed = schema.safeParse({ title: '', links: [{ url: '' }] })
  expect(parsed.success).toBe(false)
  expect(failureOf(parsed.error)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { title: 'Add a title.', links: 'Add an address.' } })
  const twice = z.object({ code: z.string().min(3, 'Too short.').regex(/^\d+$/, 'Digits only.') }).safeParse({ code: 'ab' })
  expect(twice.error!.issues).toHaveLength(2)
  expect(failureOf(twice.error)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { code: 'Too short.' } })
})

test('anything else is logged as its name only, and never shown', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const error = new Error('connection to db.internal refused')
  const result = failureOf(error)
  expect(result).toEqual({ ok: false, message: 'That did not save. Try again.' })
  expect(log).toHaveBeenCalledTimes(1)
  const line = String(log.mock.calls[0]![0])
  expect(line).toContain('Error')
  expect(line).not.toContain('db.internal')
  expect(log.mock.calls[0]).toHaveLength(1)
  expect(failureOf('a string')).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

test('a query error logs its name, Postgres code and SQL, never its parameters or its cause\'s message', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const cause = Object.assign(new Error('duplicate key value: Key (title)=(Pick up the private walnut) already exists'), { code: '23505', detail: 'Key (title)=(Pick up the private walnut)' })
  // The shape of drizzle's DrizzleQueryError: message carries the params, as do `params` and the cause
  const params = ['Pick up the private walnut', 'a private note about the client']
  const error = Object.assign(new Error(`Failed query: insert into tasks (title, notes) values ($1, $2)\nparams: ${params.join(',')}`), {
    query: 'insert into tasks (title, notes) values ($1, $2)',
    params,
    cause,
  })
  expect(failureOf(error)).toEqual({ ok: false, message: 'That did not save. Try again.' })
  const logged = JSON.stringify(log.mock.calls)
  expect(logged).toContain('Error')
  expect(logged).toContain('23505')
  expect(logged).toContain('insert into tasks (title, notes) values ($1, $2)')
  for (const value of [...params, 'walnut', 'duplicate key', 'params']) expect(logged).not.toContain(value)
})

test('a ZodError with a root issue and a field issue gives both message and fields', () => {
  const schema = z
    .object({ title: z.string().min(1, 'Add a title.'), from: z.string(), to: z.string() })
    .refine((v) => v.from <= v.to, 'The end must come after the start.')
  // A refine runs only when the shape passes, so build the error from both issues directly
  const shapeError = schema.safeParse({ title: '', from: 'a', to: 'b' }).error!
  const rootError = schema.safeParse({ title: 'x', from: 'b', to: 'a' }).error!
  const both = new z.ZodError([...shapeError.issues, ...rootError.issues])
  expect(failureOf(both)).toEqual({ ok: false, message: 'The end must come after the start.', fields: { title: 'Add a title.' } })
})

test('a root-level issue (an object refine) becomes the message, so something is always said', () => {
  const schema = z.object({ from: z.string(), to: z.string() }).refine((v) => v.from <= v.to, 'The end must come after the start.')
  expect(failureOf(schema.safeParse({ from: 'b', to: 'a' }).error)).toEqual({ ok: false, message: 'The end must come after the start.' })
})

test('redirect() and notFound() inside an action are thrown on, never swallowed', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const navigate of [() => redirect('/projects'), () => notFound()]) {
    let thrown: unknown
    try {
      navigate()
    } catch (e) {
      thrown = e
    }
    expect(() => failureOf(thrown)).toThrow(thrown as Error)
  }
  expect(log).not.toHaveBeenCalled()
})

describe('failureLine', () => {
  test('an error that is not a database error: its name and the first line of its stack inside src/, never its message', () => {
    const error = new TypeError('Cannot read the private walnut order for a client')
    const line = failureLine(error)
    expect(line).toMatch(/^Action failed: TypeError at .*src\/lib\/action\.test\.ts:\d+:\d+/)
    for (const value of ['walnut', 'private', 'client', 'Cannot read']) expect(line).not.toContain(value)
    // only the part from src/ on: no home folder or build path
    expect(line).not.toMatch(/\/Users\/|webpack-internal|node_modules/)
  })

  test('a stack line from outside src/ is skipped, and a message that looks like a stack line is never read as one', () => {
    const error = new Error('a typed note\n    at evil (src/typed/by/someone.ts:1:1)')
    error.stack = [
      'Error: a typed note',
      '    at evil (src/typed/by/someone.ts:1:1)',
      '    at Object.query (/app/node_modules/drizzle-orm/src/neon-http/session.js:10:5)',
      '    at saveTask (webpack-internal:///(rsc)/./src/tasks/actions.ts:42:7)',
    ].join('\n')
    const line = failureLine(error)
    expect(line).toBe('Action failed: Error at saveTask (src/tasks/actions.ts:42:7)')
  })

  test('no stack inside src/: its name only', () => {
    const error = new Error('x')
    error.stack = 'Error: x\n    at run (/app/node_modules/next/dist/server.js:1:1)'
    expect(failureLine(error)).toBe('Action failed: Error')
    expect(failureLine('a string')).toBe('Action failed: string')
  })

  test('a database error adds its constraint name; never a parameter, its message or its cause\'s message', () => {
    const params = ['Pick up the private walnut', 'a-customer@example.com']
    const cause = Object.assign(new Error(`duplicate key value violates unique constraint "users_email_unique": Key (email)=(${params[1]})`), {
      code: '23505',
      constraint: 'users_email_unique',
      detail: `Key (email)=(${params[1]}) already exists.`,
    })
    const error = Object.assign(new Error(`Failed query: insert into users (name, email) values ($1, $2)\nparams: ${params.join(',')}`), {
      name: 'DrizzleQueryError',
      query: 'insert into users (name, email) values ($1, $2)',
      params,
      cause,
    })
    const line = failureLine(error)
    expect(line).toBe('Action failed: DrizzleQueryError (Postgres 23505, constraint users_email_unique) query: insert into users (name, email) values ($1, $2)')
    for (const value of [...params, 'walnut', 'example.com', 'duplicate key', 'Failed query', 'already exists']) expect(line).not.toContain(value)
  })

  test('a constraint that is not a plain name is left out', () => {
    const error = Object.assign(new Error('x'), { code: '23514', constraint: 'a typed (value)' })
    expect(failureLine(error)).toBe('Action failed: Error (Postgres 23514)')
  })
})

describe('refusedBy', () => {
  const driverError = (code: string, constraint?: string) => Object.assign(new Error('duplicate key value violates unique constraint'), { code, constraint })
  const wrapped = (cause: unknown) => Object.assign(new Error('Failed query'), { name: 'DrizzleQueryError', cause })

  test('the code and constraint on the error itself, or on the driver error drizzle wraps', () => {
    expect(refusedBy(driverError('23505', 'things_handle_unique'), '23505', 'things_handle_unique')).toBe(true)
    expect(refusedBy(wrapped(driverError('23505', 'things_handle_unique')), '23505', 'things_handle_unique')).toBe(true)
    expect(refusedBy(wrapped(wrapped(driverError('23503', 'things_owner_fk'))), '23503', 'things_owner_fk')).toBe(true)
  })

  test('another code or another constraint is not this refusal', () => {
    expect(refusedBy(wrapped(driverError('23505', 'things_handle_unique')), '23503', 'things_handle_unique')).toBe(false)
    expect(refusedBy(wrapped(driverError('23505', 'others_handle_unique')), '23505', 'things_handle_unique')).toBe(false)
    expect(refusedBy(wrapped(driverError('23505')), '23505', 'things_handle_unique')).toBe(false)
  })

  test('the first Postgres code found decides; anything that is not a database error is not a refusal', () => {
    // a wrapper carrying a code of its own is read first
    expect(refusedBy(Object.assign(wrapped(driverError('23505', 'x')), { code: '40001' }), '23505', 'x')).toBe(false)
    expect(refusedBy(new Error('no code'), '23505', 'x')).toBe(false)
    expect(refusedBy(Object.assign(new Error('node'), { code: 'ECONNRESET' }), '23505', 'x')).toBe(false)
    expect(refusedBy('a string', '23505', 'x')).toBe(false)
    expect(refusedBy(null, '23505', 'x')).toBe(false)
  })
})

test('postgresCodeOf: the first Postgres code on the error or what it wraps, or null', () => {
  const driverError = Object.assign(new Error('division by zero'), { code: '22012' })
  expect(postgresCodeOf(driverError)).toBe('22012')
  expect(postgresCodeOf(Object.assign(new Error('Failed query'), { cause: driverError }))).toBe('22012')
  expect(postgresCodeOf(Object.assign(new Error('node'), { code: 'ECONNRESET' }))).toBeNull()
  expect(postgresCodeOf(new Error('lost'))).toBeNull()
  expect(postgresCodeOf(undefined)).toBeNull()
})

test('anything else is told in the action\'s own words when it gives some (an action that saves nothing)', () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(failureOf(new Error('boom'), 'The refund could not be sent. Try again.')).toEqual({ ok: false, message: 'The refund could not be sent. Try again.' })
  expect(failureOf(new Error('boom'))).toEqual({ ok: false, message: 'That did not save. Try again.' })
  // a refusal and a zod error keep their own words
  expect(failureOf(new AccessError(403), 'Other words.')).toEqual({ ok: false, message: 'You cannot do that.' })
  logged.mockRestore()
})
