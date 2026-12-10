import { getToken } from 'next-auth/jwt'
import { redirect } from 'next/navigation'
import { passwordProof } from './cutoff'
import { REQUEST_PATH_HEADER } from './paths'
import { AccessError, SECTIONS, canSee, getSessionUser, redirectToLogin, refusal, requireSection, requireSectionForAction } from './access'

// The session is the token itself (getToken), never the session object: the token's password proof must not
// pass through the session callback, which also answers the browser
vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))
// Like the real one, redirect throws, so nothing after it runs
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`)
  }),
}))
// The request's headers (the path the middleware wrote, if any) and its cookies
const request = vi.hoisted(() => ({ headers: new Headers(), cookies: { getAll: () => [] } }))
vi.mock('next/headers', () => ({ headers: async () => request.headers, cookies: async () => request.cookies }))

// The users table joined to session_cutoffs: the row the session reads by the token's id (its password hash, and
// cutoffUser when the user has a cutoff row), or no database at all
const table = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], connected: true, reads: 0 }))
vi.mock('@/db', () => {
  const db = {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: () => {
            table.reads++
            return { limit: async () => table.rows }
          },
        }),
      }),
    }),
  }
  return {
    get db() {
      return table.connected ? db : null
    },
  }
})

const SECRET = 'test-signing-secret'
const HASH = '$2b$10$stand-in-hash-one'
const NEW_HASH = '$2b$10$stand-in-hash-two'
const proofOf = (hash: string) => passwordProof(hash, SECRET)

/** The request's token: these claims, or none. */
const session = (claims: Record<string, unknown> | undefined) => vi.mocked(getToken).mockResolvedValue((claims ?? null) as never)
/** The user's row: stored hash HASH and no cutoff unless the test says otherwise. */
const row = (user: Record<string, unknown> | null) => {
  table.rows = user ? [{ password: HASH, cutoffUser: null, ...user }] : []
}
/** A token for this user, proving their stored hash, and their row saying the same. */
const signedIn = (user: Record<string, unknown>) => {
  session({ ...user, passwordProof: proofOf(HASH) })
  row(user)
}

beforeEach(() => vi.stubEnv('NEXTAUTH_SECRET', SECRET))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  table.rows = []
  table.connected = true
  table.reads = 0
})

test('access.ts still hands on SECTIONS and canSee', () => {
  expect(SECTIONS).toContain('kit')
  expect(canSee('creator', 'calendar')).toBe(true)
})

test('no session, or a session with no id, is signed out', async () => {
  session(undefined)
  expect(await getSessionUser()).toBeNull()
  session({ email: 'a@b.c', role: 'admin' })
  expect(await getSessionUser()).toBeNull()
  session({ id: '', email: 'a@b.c', role: 'admin' })
  expect(await getSessionUser()).toBeNull()
})

test('a foreign or old role in the row is read through roleOf', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'user' })
  expect((await getSessionUser())!.role).toBe('creator')
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'ADMIN' })
  expect((await getSessionUser())!.role).toBe('creator')
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
  expect(await getSessionUser()).toEqual({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
})

test('the row, not the token, says who the user is now', async () => {
  session({ id: 'u1', email: 'old@b.c', name: 'Old', role: 'admin' })
  row({ id: 'u1', email: 'new@b.c', name: 'New', role: 'creator' })
  expect(await getSessionUser()).toEqual({ id: 'u1', email: 'new@b.c', name: 'New', role: 'creator' })
  const refused = await requireSectionForAction('orders').catch((e: unknown) => e)
  expect(refused).toMatchObject({ status: 403 })
})

test('a token whose row is gone is signed out', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
  row(null)
  expect(await getSessionUser()).toBeNull()
  await expect(requireSectionForAction('home')).rejects.toMatchObject({ status: 401 })
})

describe('a password change ends older sessions', () => {
  const user = { id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' }

  test('the token is read from the request with the signing secret', async () => {
    signedIn(user)
    await getSessionUser()
    expect(vi.mocked(getToken).mock.calls).toEqual([[{ req: { headers: request.headers, cookies: request.cookies }, secret: SECRET }]])
  })

  test('the race: a token proving the old hash is refused once the row holds the new one; the new hash\'s proof is let in', async () => {
    // Whichever hash a sign-in racing the change read, its token proves that hash; the next request compares it
    // with the hash stored now. No time is compared
    session({ ...user, passwordProof: proofOf(HASH) })
    row({ ...user, password: NEW_HASH, cutoffUser: 'u1' })
    expect(await getSessionUser()).toBeNull()
    request.headers = new Headers({ [REQUEST_PATH_HEADER]: '/account' })
    await expect(requireSection('account')).rejects.toThrow('redirect:/login?callbackUrl=%2Faccount')
    await expect(requireSectionForAction('account')).rejects.toMatchObject({ status: 401 })

    session({ ...user, passwordProof: proofOf(NEW_HASH) })
    expect(await getSessionUser()).toEqual(user)
  })

  test('a stale proof is refused even with no cutoff row', async () => {
    session({ ...user, passwordProof: proofOf(HASH) })
    row({ ...user, password: NEW_HASH })
    expect(await getSessionUser()).toBeNull()
  })

  test('a token with no proof is let in while the user has no cutoff row, and refused once they have one', async () => {
    session(user)
    row(user)
    expect(await getSessionUser()).toEqual(user)
    row({ ...user, cutoffUser: 'u1' })
    expect(await getSessionUser()).toBeNull()
  })

  test('a proof that is not a string is refused', async () => {
    session({ ...user, passwordProof: 42 })
    row(user)
    expect(await getSessionUser()).toBeNull()
  })

  test('the hash never leaves: the user handed back holds only id, email, name and role', async () => {
    signedIn(user)
    const me = await getSessionUser()
    expect(Object.keys(me!).sort()).toEqual(['email', 'id', 'name', 'role'])
    expect(JSON.stringify(me)).not.toContain(HASH)
  })

  test('no signing secret is signed out', async () => {
    signedIn(user)
    vi.stubEnv('NEXTAUTH_SECRET', '')
    expect(await getSessionUser()).toBeNull()
  })

  test('the hash and the cutoff are read with the row: one read, never a second query', async () => {
    session({ ...user, passwordProof: proofOf(HASH) })
    row({ ...user, password: NEW_HASH, cutoffUser: 'u1' })
    await getSessionUser()
    expect(table.reads).toBe(1)
  })
})

test('no database is signed out', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
  table.connected = false
  expect(await getSessionUser()).toBeNull()
})

test('a signed-out request does not read the database', async () => {
  session(undefined)
  await getSessionUser()
  expect(table.reads).toBe(0)
})

test('requireSection sends a signed-out visitor to /login', async () => {
  session(undefined)
  request.headers = new Headers()
  await expect(requireSection('home')).rejects.toThrow('redirect:/login')
  expect(redirect).toHaveBeenCalledWith('/login')
})

test('requireSection sends a signed-out visitor to /login carrying the path they asked for', async () => {
  session(undefined)
  request.headers = new Headers({ [REQUEST_PATH_HEADER]: '/projects/p1?tab=links' })
  await expect(requireSection('projects')).rejects.toThrow()
  expect(redirect).toHaveBeenCalledWith('/login?callbackUrl=%2Fprojects%2Fp1%3Ftab%3Dlinks')
})

test('a path that is not safe never rides along: plain /login', async () => {
  session(undefined)
  for (const path of ['//evil.example', 'https://evil.example/', '/login', '/']) {
    vi.mocked(redirect).mockClear()
    request.headers = new Headers({ [REQUEST_PATH_HEADER]: path })
    await expect(requireSection('home')).rejects.toThrow()
    expect(redirect).toHaveBeenCalledWith('/login')
  }
})

test('redirectToLogin (the office layout\'s fallback) carries the path asked for, as requireSection does', async () => {
  request.headers = new Headers({ [REQUEST_PATH_HEADER]: '/account' })
  await expect(redirectToLogin()).rejects.toThrow('redirect:/login?callbackUrl=%2Faccount')
  request.headers = new Headers({ [REQUEST_PATH_HEADER]: '//evil.example' })
  await expect(redirectToLogin()).rejects.toThrow(/^redirect:\/login$/)
})

test('requireSection sends a creator away from an admin section to home', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  await expect(requireSection('orders')).rejects.toThrow('redirect:/')
  expect(redirect).toHaveBeenCalledWith('/')
})

test('requireSection hands back a user who may see the section', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  expect(await requireSection('projects')).toMatchObject({ id: 'u1', role: 'creator' })
  signedIn({ id: 'u2', email: 'b@b.c', name: 'B', role: 'admin' })
  expect(await requireSection('settings')).toMatchObject({ id: 'u2', role: 'admin' })
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction refuses a signed-out caller with 401, and never redirects', async () => {
  session(undefined)
  const error = await requireSectionForAction('orders').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(AccessError)
  expect(error).toMatchObject({ status: 401 })
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction refuses a role that may not see the section with 403', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  const error = await requireSectionForAction('orders').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(AccessError)
  expect(error).toMatchObject({ status: 403 })
  expect((error as Error).message).not.toMatch(/creator|orders|a@b\.c/)
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction hands back a user who may see the section', async () => {
  signedIn({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  expect(await requireSectionForAction('calendar')).toMatchObject({ id: 'u1', role: 'creator' })
  signedIn({ id: 'u2', email: 'b@b.c', name: 'B', role: 'admin' })
  expect(await requireSectionForAction('orders')).toMatchObject({ id: 'u2', role: 'admin' })
})

test('refusal turns an AccessError into a JSON answer, and anything else into null', async () => {
  const unauthorized = refusal(new AccessError(401))!
  expect(unauthorized.status).toBe(401)
  expect(await unauthorized.json()).toEqual({ error: expect.any(String) })
  const forbidden = refusal(new AccessError(403))!
  expect(forbidden.status).toBe(403)
  expect(await forbidden.json()).toEqual({ error: expect.any(String) })
  expect(refusal(new Error('boom'))).toBeNull()
  expect(refusal('nope')).toBeNull()
})
