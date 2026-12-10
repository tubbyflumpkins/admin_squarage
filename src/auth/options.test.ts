import bcrypt from 'bcryptjs'
import type { Session } from 'next-auth'
import type { JWT } from 'next-auth/jwt'
import { authOptions, findUser, onlyUser } from './options'
import type { UserRecord } from './credentials'

// No database. A fake query builder stands in when a test sets rows; otherwise db is null,
// as when DATABASE_URL is missing
const fake = vi.hoisted(() => ({ rows: null as unknown[] | null, limit: vi.fn() }))
vi.mock('@/db', () => ({
  get db() {
    if (fake.rows === null) return null
    const builder = {
      select: () => builder,
      from: () => builder,
      leftJoin: () => builder,
      where: () => builder,
      limit: (n: number) => {
        fake.limit(n)
        return Promise.resolve(fake.rows)
      },
    }
    return builder
  },
}))

afterEach(() => {
  fake.rows = null
  fake.limit.mockReset()
})

let hash = ''
beforeAll(async () => {
  hash = await bcrypt.hash('secret', 4)
})

type Authorize = (c: Record<string, string>, req: unknown) => Promise<JwtArgs['user'] | null>
const authorize: Authorize = (c, req) =>
  (authOptions.providers[0] as unknown as { options: { authorize: Authorize } }).options.authorize(c, req)
const stored = (role: string) => ({ id: 'u1', email: 'thomas@example.com', name: 'Thomas', password: hash, role })

const row = (id: string, email: string): UserRecord => ({ id, email, name: id, password: 'x', role: 'admin' })

type JwtArgs = Parameters<NonNullable<NonNullable<typeof authOptions.callbacks>['jwt']>>[0]
type SessionArgs = Parameters<NonNullable<NonNullable<typeof authOptions.callbacks>['session']>>[0]
const jwt = (args: Partial<JwtArgs>) => authOptions.callbacks!.jwt!(args as JwtArgs)
const session = async (token: JWT) =>
  (await authOptions.callbacks!.session!({ session: { user: { email: 'a@b.c', name: 'A' }, expires: '' }, token } as SessionArgs)) as Session

test('onlyUser takes exactly one row, and refuses none or two', () => {
  expect(onlyUser([])).toBeNull()
  expect(onlyUser([row('u1', 'thomas@example.com')])).toEqual(row('u1', 'thomas@example.com'))
  expect(onlyUser([row('u1', 'thomas@example.com'), row('u2', 'Thomas@example.com')])).toBeNull()
})

test('with no database, findUser finds nobody and logs one fixed line', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await findUser('thomas@example.com')).toBeNull()
    expect(err.mock.calls).toEqual([['Sign-in: the user lookup failed']])
  } finally {
    err.mockRestore()
  }
})

test('with no database, sign-in fails closed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const compare = vi.spyOn(bcrypt, 'compare')
  try {
    expect(await authorize({ email: 'thomas@example.com', password: 'secret' }, {})).toBeNull()
    // The dummy comparison still runs, so the refusal takes as long
    expect(compare).toHaveBeenCalledTimes(1)
  } finally {
    compare.mockRestore()
    vi.mocked(console.error).mockRestore()
  }
})

test('a real sign-in: the token stores the stored role raw, as labs does; the session reads it through roleOf', async () => {
  fake.rows = [stored('user')]
  const user = await authorize({ email: 'Thomas@Example.com', password: 'secret' }, {})
  expect(user).toMatchObject({ id: 'u1', role: 'user' })
  const token = await jwt({ token: {} as JWT, user: user! })
  expect(token).toMatchObject({ id: 'u1', role: 'user' })
  expect((await session(token)).user).toMatchObject({ id: 'u1', role: 'creator' })

  fake.rows = [stored('admin')]
  const admin = await jwt({ token: {} as JWT, user: (await authorize({ email: 'thomas@example.com', password: 'secret' }, {}))! })
  expect(admin.role).toBe('admin')
  expect((await session(admin)).user.role).toBe('admin')
})

describe('the sign-in stamp', () => {
  const NOW = new Date('2026-12-10T12:00:00.000Z')
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  test('a sign-in stamps the token with the time, and the session hands it on', async () => {
    fake.rows = [{ ...stored('admin'), validAfter: null }]
    const token = await jwt({ token: {} as JWT, user: (await authorize({ email: 'thomas@example.com', password: 'secret' }, {}))! })
    expect(token.signedInAt).toBe(NOW.getTime())
    expect((await session(token)).user.signedInAt).toBe(NOW.getTime())
  })

  test('a later call never moves the stamp', async () => {
    const token = await jwt({ token: { id: 'u1', role: 'admin', signedInAt: 5 } })
    expect(token.signedInAt).toBe(5)
  })

  test("a sign-in that read a cutoff ahead of this server's clock is stamped at the cutoff, so it is not refused", async () => {
    // The database wrote the cutoff with its own clock, 2s ahead of this one. This sign-in checked the new
    // password, read in the same statement as the cutoff, so it truly came after it
    const ahead = new Date(NOW.getTime() + 2000)
    fake.rows = [{ ...stored('admin'), validAfter: ahead }]
    const token = await jwt({ token: {} as JWT, user: (await authorize({ email: 'thomas@example.com', password: 'secret' }, {}))! })
    expect(token.signedInAt).toBe(ahead.getTime())
  })

  test('a cutoff behind the clock leaves the stamp at the time', async () => {
    fake.rows = [{ ...stored('admin'), validAfter: new Date(NOW.getTime() - 60_000) }]
    const token = await jwt({ token: {} as JWT, user: (await authorize({ email: 'thomas@example.com', password: 'secret' }, {}))! })
    expect(token.signedInAt).toBe(NOW.getTime())
  })

  test('a token with no stamp gives a session with none', async () => {
    expect((await session({ id: 'u1', role: 'admin' })).user.signedInAt).toBeUndefined()
    expect((await session({ id: 'u1', role: 'admin', signedInAt: 'x' as unknown as number })).user.signedInAt).toBeUndefined()
  })
})

test('a refused sign-in gives null from authorize', async () => {
  fake.rows = [stored('admin')]
  expect(await authorize({ email: 'thomas@example.com', password: 'nope' }, {})).toBeNull()
  fake.rows = []
  expect(await authorize({ email: 'nobody@example.com', password: 'secret' }, {})).toBeNull()
  fake.rows = [stored('admin'), { ...stored('admin'), id: 'u2', email: 'Thomas@example.com' }]
  expect(await authorize({ email: 'thomas@example.com', password: 'secret' }, {})).toBeNull()
})

test('findUser asks for at least two rows, so a case-only duplicate is seen and refused', async () => {
  fake.rows = [stored('admin')]
  await findUser('thomas@example.com')
  expect(fake.limit).toHaveBeenCalledTimes(1)
  expect(fake.limit.mock.calls[0][0]).toBeGreaterThanOrEqual(2)
})

test('a token with no role, or an admin one, is read through roleOf', async () => {
  // A foreign token with no role, which the type says cannot happen
  expect((await session({ id: 'u1' } as JWT)).user.role).toBe('creator')
  expect((await session({ id: 'u1', role: 'ADMIN' })).user.role).toBe('creator')
  expect((await session({ id: 'u1', role: 'admin' })).user).toMatchObject({ id: 'u1', role: 'admin' })
})

test('a token with no id gives a session with an empty id (read as signed out)', async () => {
  expect((await session({ role: 'admin' })).user.id).toBe('')
})

test('later calls keep the token as it is', async () => {
  const token = await jwt({ token: { id: 'u1', role: 'admin' } })
  expect(token).toEqual({ id: 'u1', role: 'admin' })
})

test('the session settings match labs', () => {
  expect(authOptions.session).toEqual({ strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 })
  expect(authOptions.pages).toEqual({ signIn: '/login', error: '/login' })
  expect(authOptions.cookies).toBeUndefined()
})
