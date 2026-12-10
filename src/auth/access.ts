import 'server-only'
import { getServerSession } from 'next-auth'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { sessionCutoffs, users } from '@/db/schema'
import { sessionStillValid } from './cutoff'
import { roleOf, type SessionUser } from './roles'
import { authOptions } from './options'
import { loginPathFor, REQUEST_PATH_HEADER } from './paths'
import { canSee, type Section } from './sections'

export { SECTIONS, canSee, type Section } from './sections'

/**
 * Who is signed in, or null. The token only names the user: their row is read on every request, so a role
 * change or a removed user takes effect at once. The name, email and role are the row's, the role read
 * through roleOf. A token with no id, a row that is gone, or no database is signed out. So is a token that
 * signed in before the user's session cutoff (a password change), read in the same statement as the row.
 * Cached for the request, so the layout and the page share one session read and one row read.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const session = await getServerSession(authOptions)
  const id = session?.user?.id
  if (typeof id !== 'string' || !id || !db) return null
  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name, role: users.role, validAfter: sessionCutoffs.validAfter })
    .from(users)
    .leftJoin(sessionCutoffs, eq(sessionCutoffs.userId, users.id))
    .where(eq(users.id, id))
    .limit(1)
  if (!row) return null
  if (!sessionStillValid(session?.user?.signedInAt, row.validAfter ?? null)) return null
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
