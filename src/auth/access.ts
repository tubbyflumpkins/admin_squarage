import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { roleOf, type SessionUser } from './credentials'
import { authOptions } from './options'
import { canSee, type Section } from './sections'

export { SECTIONS, canSee, type Section } from './sections'

/** Who is signed in, or null. A token from labs or the old admin is read through roleOf; one with no id is signed out. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions)
  const user = session?.user
  if (!user || typeof user.id !== 'string' || !user.id) return null
  return {
    id: user.id,
    email: user.email ?? '',
    name: user.name ?? '',
    role: roleOf(typeof user.role === 'string' ? user.role : ''),
  }
}

/** The signed-in user, if they may see this section. Otherwise off to /login, or home. */
export async function requireSection(section: Section): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) redirect('/login')
  if (!canSee(user.role, section)) redirect('/')
  return user
}
