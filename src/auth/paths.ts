/** Paths a signed-out visitor may reach. */
export const PUBLIC_PREFIXES: readonly string[] = ['/login', '/api/auth', '/_next', '/fonts', '/images', '/favicon']

// Matched as whole path segments: the path is the prefix, or carries on with '/'
const SEGMENT_PREFIXES = PUBLIC_PREFIXES.filter((p) => p !== '/favicon')

export function isPublicPath(pathname: string): boolean {
  // /favicon starts a file name in the site's root: /favicon.ico, /favicon.png
  if (pathname.startsWith('/favicon') && !pathname.includes('/', 1)) return true
  return SEGMENT_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

const HOME = '/'
const ORIGIN = 'http://admin.invalid'

/** Where a sign-in may send someone: a path on this site, or '/'. Guards against an open redirect. */
export function safeCallbackUrl(raw: string | null | undefined): string {
  if (!raw) return HOME
  // A path, not a scheme-relative URL
  if (!raw.startsWith('/') || raw.startsWith('//')) return HOME
  // Browsers read a backslash as a slash, and drop tabs and newlines: refuse them all
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return HOME

  let url: URL
  try {
    url = new URL(raw, ORIGIN)
  } catch {
    return HOME
  }
  if (url.origin !== ORIGIN) return HOME
  // Never back to the login page
  if (url.pathname === '/login' || url.pathname.startsWith('/login/')) return HOME
  return url.pathname + url.search + url.hash
}

/** The login URL for a signed-out request, carrying the page asked for (the root carries nothing). */
export function loginUrlFor(url: { origin: string; pathname: string; search: string }): URL {
  const login = new URL('/login', url.origin)
  const target = url.pathname + url.search
  if (target !== '/') login.searchParams.set('callbackUrl', target)
  return login
}
