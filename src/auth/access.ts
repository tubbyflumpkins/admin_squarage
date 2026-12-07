import 'server-only'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { roleOf, type SessionUser } from './roles'
import { authOptions } from './options'
import { canSee, type Section } from './sections'

export { SECTIONS, canSee, type Section } from './sections'

/**
 * Who is signed in, or null. A token from labs or the old admin is read through roleOf; one with no id is signed out.
 * Cached for the request, so the layout and the page share one session read.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const session = await getServerSession(authOptions)
  const user = session?.user
  if (!user || typeof user.id !== 'string' || !user.id) return null
  return {
    id: user.id,
    email: user.email ?? '',
    name: user.name ?? '',
    role: roleOf(typeof user.role === 'string' ? user.role : ''),
  }
})

/** The signed-in user, if they may see this section. Otherwise off to /login, or home. For pages only. */
export async function requireSection(section: Section): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) redirect('/login')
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
