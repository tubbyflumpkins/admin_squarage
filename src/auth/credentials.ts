import bcrypt from 'bcryptjs'
import { roleOf, type SessionUser } from './roles'

// The shared types live in roles.ts (no bcrypt); handed on here so older imports keep working
export { roleOf, type Role, type SessionUser } from './roles'

/** A row of the shared users table, as the sign-in reads it. */
export interface UserRecord {
  id: string
  email: string
  name: string
  password: string
  role: string
  /** The database's time when this row was read (its now(), in the statement that read the password): the sign-in's stamp. */
  readAt?: Date
}

// A bcrypt hash (cost 10) of a random string nobody knows. An unknown email is compared
// against it, so a refusal takes as long whether the account exists or not.
const DUMMY_HASH = '$2b$10$N/w3sfFKLqLwYwscxHFFk.fzrohejLqkz6smkdEZ8RFdzIVKySJiu'

/**
 * Logged on the server when the user lookup fails (the database is unreachable or not configured).
 * A fixed line: never the email, the error or anything about the connection.
 */
export const LOOKUP_FAILED = 'Sign-in: the user lookup failed'

/** The email as stored: trimmed, lower case. */
export function normalizeEmail(typed: string): string {
  return typed.trim().toLowerCase()
}

/** The compare sign-in uses: this password against a stored bcrypt hash. Changing your own password uses it too. */
export async function passwordMatches(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash)
  } catch {
    // A stored value that is not a bcrypt hash matches nothing
    return false
  }
}

/** The user these credentials sign in, or null. Never says why a sign-in was refused. */
export async function verifyCredentials(
  email: string,
  password: string,
  findUser: (email: string) => Promise<UserRecord | null>,
): Promise<SessionUser | null> {
  const normalized = normalizeEmail(email)
  if (!normalized || !password) return null

  let user: UserRecord | null
  try {
    user = await findUser(normalized)
  } catch {
    // The person still sees a plain refusal; the server log says why
    console.error(LOOKUP_FAILED)
    return null
  }

  const ok = await passwordMatches(password, user ? user.password : DUMMY_HASH)
  if (!user || !ok) return null
  return { id: user.id, email: user.email, name: user.name, role: roleOf(user.role) }
}
