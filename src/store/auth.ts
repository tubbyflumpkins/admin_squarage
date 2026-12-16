import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * `Authorization: Bearer <secret>` against the secret the route is given (STORE_API_SECRET). An unset or empty
 * secret matches nothing, so with the variable missing every caller is refused, never let in. Compared as
 * fixed-length digests in constant time, the way email-capture's keyMatches does.
 */
export function bearerMatches(header: string | null, expected: string | undefined): boolean {
  // A secret that is blank (or only spaces) matches nothing; one pasted with a stray newline still matches
  const secret = expected?.trim()
  if (!secret || !header) return false
  const match = /^Bearer (.+)$/.exec(header)
  if (!match) return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(match[1]), digest(secret))
}
