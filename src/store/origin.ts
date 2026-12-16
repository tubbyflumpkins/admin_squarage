/**
 * The origin photo addresses are built on: STORE_PHOTO_ORIGIN when it is a plain http(s) origin, else the
 * request's own. No trailing slash; anything else in the variable (a path, a query, a bad value) is ignored.
 */
export function storeOrigin(configured: string | undefined, requestOrigin: string): string {
  const value = configured?.trim()
  if (value) {
    try {
      const url = new URL(value)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.origin
    } catch {
      // not an address: fall back to the request's
    }
  }
  return requestOrigin
}
