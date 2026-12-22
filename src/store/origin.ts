/**
 * The origin photo addresses are built on: STORE_PHOTO_ORIGIN, a plain http(s) origin (no path, query or
 * credentials; one with a path keeps only its origin). Null when it is unset or not an address. Never the
 * request's own origin: a Host header is whatever the caller says (and under `next dev` it is not even the
 * address the website was told to allow), so an unset variable is a refusal, not a guess.
 */
export function storeOrigin(configured: string | undefined): string | null {
  const value = configured?.trim()
  if (!value) return null
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.origin
  } catch {
    // not an address
  }
  return null
}
