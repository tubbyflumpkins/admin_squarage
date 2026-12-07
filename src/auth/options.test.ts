import bcrypt from 'bcryptjs'
import type { Session } from 'next-auth'
import type { JWT } from 'next-auth/jwt'
import { authOptions, findUser, onlyUser } from './options'
import type { UserRecord } from './credentials'

// No database: db is null, as when DATABASE_URL is missing
vi.mock('@/db', () => ({ db: null }))

const row = (id: string, email: string): UserRecord => ({ id, email, name: id, password: 'x', role: 'admin' })

type JwtArgs = Parameters<NonNullable<NonNullable<typeof authOptions.callbacks>['jwt']>>[0]
type SessionArgs = Parameters<NonNullable<NonNullable<typeof authOptions.callbacks>['session']>>[0]
const jwt = (args: Partial<JwtArgs>) => authOptions.callbacks!.jwt!(args as JwtArgs)
const session = async (token: JWT) =>
  (await authOptions.callbacks!.session!({ session: { user: { email: 'a@b.c', name: 'A' }, expires: '' }, token } as SessionArgs)) as Session

test('onlyUser takes exactly one row, and refuses none or two', () => {
  expect(onlyUser([])).toBeNull()
  expect(onlyUser([row('u1', 'thomas@squarage.com')])).toEqual(row('u1', 'thomas@squarage.com'))
  expect(onlyUser([row('u1', 'thomas@squarage.com'), row('u2', 'Thomas@squarage.com')])).toBeNull()
})

test('with no database, findUser finds nobody and sign-in fails closed', async () => {
  expect(await findUser('thomas@squarage.com')).toBeNull()
  const compare = vi.spyOn(bcrypt, 'compare')
  try {
    const provider = authOptions.providers[0] as unknown as {
      options: { authorize: (c: Record<string, string>, req: unknown) => Promise<unknown> }
    }
    expect(await provider.options.authorize({ email: 'thomas@squarage.com', password: 'secret' }, {})).toBeNull()
    // The dummy comparison still runs, so the refusal takes as long
    expect(compare).toHaveBeenCalledTimes(1)
  } finally {
    compare.mockRestore()
  }
})

test('the token stores the raw role, as labs does; the session reads it through roleOf', async () => {
  const token = await jwt({ token: {}, user: { id: 'u1', role: 'user' } as JwtArgs['user'] })
  expect(token.id).toBe('u1')
  expect(token.role).toBe('user')
  expect((await session(token)).user.role).toBe('creator')
})

test('a token with no role, or an admin one, is read through roleOf', async () => {
  expect((await session({ id: 'u1' })).user.role).toBe('creator')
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
