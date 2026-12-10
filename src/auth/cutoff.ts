// Pure: no next-auth, no database

/**
 * Whether a session still counts, given when it signed in (the token's `signedInAt`, epoch ms) and the user's
 * cutoff (`session_cutoffs.valid_after`, written when their password changes). No cutoff: valid. With one, only
 * a token stamped at or after it. A token with no stamp (an older one, or labs') is refused once a cutoff exists.
 */
export function sessionStillValid(signedInAtMs: number | undefined, validAfter: Date | null): boolean {
  if (validAfter === null) return true
  return typeof signedInAtMs === 'number' && signedInAtMs >= validAfter.getTime()
}
