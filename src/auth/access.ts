import 'server-only'
import { getToken } from 'next-auth/jwt'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { sessionCutoffs, users } from '@/db/schema'
import { passwordProof, sessionStillValid } from './cutoff'
import { roleOf, type SessionUser } from './roles'
import { loginPathFor, REQUEST_PATH_HEADER } from './paths'
import { canSee, type Section } from './sections'

export { SECTIONS, canSee, type Section } from './sections'

/**
 * Who is signed in, or null. The token only names the user: their row is read on every request, so a role
 * change or a removed user takes effect at once. The name, email and role are the row's, the role read
 * through roleOf. A token with no id, a row that is gone, no signing secret or no database is signed out.
 * So is a session whose password proof is not the proof of the hash stored now (a password change), or a token
 * with no proof once the user has a `session_cutoffs` row: the hash and that row are read in the same statement
 * as the user's, and the hash never leaves this function.
 * The token is read with getToken, as the middleware does, not through the session callback: that one also
 * answers the browser, and the proof must never reach it.
 * Cached for the request, so the layout and the page share one token read and one row read.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) return null
  // getToken reads the cookie store through its getAll, and the headers for a bearer token
  const req = { headers: await headers(), cookies: await cookies() } as unknown as Parameters<typeof getToken>[0]['req']
  const token = await getToken({ req, secret })
  const id = token?.id
  if (!token || typeof id !== 'string' || !id || !db) return null
  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role, password: users.password, cutoffUser: sessionCutoffs.userId })
    .from(users)
    .leftJoin(sessionCutoffs, eq(sessionCutoffs.userId, users.id))
    .where(eq(users.id, id))
    .limit(1)
  if (!row) return null
  if (!sessionStillValid(token.passwordProof, passwordProof(row.password, secret), row.cutoffUser !== null)) return null
  return { id: row.id, email: row.email, name: row.name, role: roleOf(row.role) }
})

/**
 * Off to /login carrying the path asked for (from the middleware's REQUEST_PATH_HEADER, through safeCallbackUrl's
 * rules), so signing in lands back on it. For pages and layouts only.
 */
export async function redirectToLogin(): Promise<never> {
  redirect(loginPathFor((await headers()).get(REQUEST_PATH_HEADER)))
}

/**
 * The signed-in user, if they may see this section. Otherwise home, or off to /login (redirectToLogin). For
 * pages only.
 */
export async function requireSection(section: Section): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) return redirectToLogin()
  if (!canSee(user.role, section)) redirect('/')
  return user
}

const REFUSALS = { 401: 'Sign in first.', 403: 'Not allowed.' } as const

/** A refused server action or API call: 401 when nobody is signed in, 403 when the role may not. Says nothing more. */
export class AccessError extends Error {
  readonly status: 401 | 403
  constructor(status: 401 | 403) {
    super(REFUSALS[status])
    this.name = 'AccessError'
    this.status = status
  }
}

/**
 * The guard for every server action and API route: the signed-in user, if they may see this section.
 * Otherwise it throws an AccessError. It never redirects.
 */
export async function requireSectionForAction(section: Section): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) throw new AccessError(401)
  if (!canSee(user.role, section)) throw new AccessError(403)
  return user
}

/**
 * For a route handler's catch: an AccessError as a 401 or 403 JSON answer, `{ error }`; anything else null
 * (rethrow it). `catch (e) { const refused = refusal(e); if (refused) return refused; throw e }`
 */
export function refusal(error: unknown): Response | null {
  if (!(error instanceof AccessError)) return null
  return Response.json({ error: error.message }, { status: error.status })
}
