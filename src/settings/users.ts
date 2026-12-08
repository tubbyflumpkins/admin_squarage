import type { Role } from '@/auth/roles'

// Pure: no database, no bcrypt, so the forms can use the same rules as the actions

export const MIN_PASSWORD_LENGTH = 10
/** bcrypt reads only the first 72 bytes of a password and ignores the rest without a word. */
export const MAX_PASSWORD_BYTES = 72

/**
 * Why this role change may not happen, or null. Nobody changes their own role, and the last admin is never
 * made a creator. `admins` are the ids stored with the role `admin`. The action's write holds the same rule
 * in one statement, so two changes at once cannot get past it either.
 */
export function roleChangeProblem(args: { actorId: string; targetId: string; newRole: Role; admins: string[] }): string | null {
  if (args.actorId === args.targetId) return 'You cannot change your own role.'
  if (args.newRole === 'creator' && !args.admins.some((id) => id !== args.targetId)) return 'There has to be one admin.'
  return null
}

/** Why this password will not do, or null. It never repeats the password. */
export function passwordProblem(password: string): string | null {
  // Counted in Unicode code points: an emoji is one, an accent typed as its own mark is another
  if (Array.from(password).length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) return 'That is too long. Use at most 72 plain letters and numbers, fewer with accents or emoji.'
  return null
}
