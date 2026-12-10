import { createHmac, timingSafeEqual } from 'node:crypto'

// No next-auth, no database. Server only (node:crypto)

/**
 * A session's proof of the password hash it signed in against: HMAC-SHA256 of the stored hash, keyed with the
 * app's signing secret, base64url, the first 22 characters (132 bits). Made once at sign-in from the hash the
 * bcrypt compare verified, and kept on the token. It names the hash without revealing it. Never on the session
 * object pages or the browser see, never logged.
 */
export function passwordProof(passwordHash: string, secret: string): string {
  if (!secret) throw new Error('passwordProof needs the signing secret')
  return createHmac('sha256', secret).update(passwordHash).digest('base64url').slice(0, 22)
}

/**
 * Whether a session still counts. A token with a proof counts only while that proof is the proof of the hash
 * stored now: a password change replaces the hash, so every session signed in against the old one stops,
 * whichever hash a sign-in racing the change read. A token with no proof (signed in before proofs began, or the
 * old admin's) counts only while the user has no `session_cutoffs` row, that is, until their password is first
 * changed here. Anything else does not count.
 */
export function sessionStillValid(tokenProof: string | undefined, currentProof: string, hasCutoff: boolean): boolean {
  if (tokenProof === undefined) return !hasCutoff
  if (typeof tokenProof !== 'string') return false
  const given = Buffer.from(tokenProof)
  const stored = Buffer.from(currentProof)
  return given.length === stored.length && timingSafeEqual(given, stored)
}
