import type { Role } from './credentials'

// Pure: no next-auth, no database, no next imports, so client components can use it

export const SECTIONS = ['home', 'projects', 'calendar', 'orders', 'products', 'expenses', 'settings', 'kit'] as const
export type Section = (typeof SECTIONS)[number]

const CREATOR_SECTIONS: readonly Section[] = ['home', 'projects', 'calendar']

/** Admin sees everything; a creator sees Home, Projects and Calendar. */
export function canSee(role: Role, section: Section): boolean {
  return role === 'admin' || CREATOR_SECTIONS.includes(section)
}
