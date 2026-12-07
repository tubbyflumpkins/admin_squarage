import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { roleOf, type Role, type SessionUser } from './credentials'
import { authOptions } from './options'

export const SECTIONS = ['home', 'projects', 'calendar', 'orders', 'products', 'expenses', 'settings', 'kit'] as const
export type Section = (typeof SECTIONS)[number]

const CREATOR_SECTIONS: readonly Section[] = ['home', 'projects', 'calendar']

/** Admin sees everything; a creator sees Home, Projects and Calendar. */
export function canSee(role: Role, section: Section): boolean {
  return role === 'admin' || CREATOR_SECTIONS.includes(section)
}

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
