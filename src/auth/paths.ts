/** Paths a signed-out visitor may reach. */
export const PUBLIC_PREFIXES: readonly string[] = [
  '/login',
  '/api/auth',
  // The website's welcome-code popup; the route checks its own key
  '/api/email-capture/public/subscribe',
  // A customer's payment link (/pay/<token>) and its form's checkout route: they find the order by the token themselves
  '/pay',
  // Stripe's events (stage 5): the route verifies Stripe's signature itself
  '/api/stripe/webhook',
  // The website's server (the product feed, photos; later checkout): each route checks its own bearer secret, or serves a product photo only
  '/api/store',
  '/_next',
  '/fonts',
  '/images',
  '/favicon',
]

// Matched as whole path segments: the path is the prefix, or carries on with '/'
const SEGMENT_PREFIXES = PUBLIC_PREFIXES.filter((p) => p !== '/favicon')

// A '.' or '..' segment, plain or percent-encoded. The URL parser resolves these before the middleware sees a
// path; refusing them here too means no public prefix can ever stand for a neighbour reached through '..'
const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(\/|$)/i

export function isPublicPath(pathname: string): boolean {
  if (DOT_SEGMENT.test(pathname)) return false
  // /favicon starts a file name in the site's root: /favicon.ico, /favicon-32.png
  if (/^\/favicon[.-][^/]*$/.test(pathname)) return true
  return SEGMENT_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

const HOME = '/'
const ORIGIN = 'http://admin.invalid'
const MAX_LENGTH = 2000

const UNSAFE = /[\\\u0000-\u001f\u007f]/

/** A path on this site, one slash at the start, no backslash, nothing unprintable. */
function isPlainPath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && !UNSAFE.test(value)
}

/** The path, query and hash a value means on this site, or null if it means another origin. */
function resolve(value: string): string | null {
  try {
    const url = new URL(value, ORIGIN)
    return url.origin === ORIGIN ? url.pathname + url.search + url.hash : null
  } catch {
    return null
  }
}

/** True for the login page however it is spelled: capitals, percent-encoding, a trailing slash, anything under it. */
function isLoginPath(path: string): boolean {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return true
  }
  const lower = decoded.toLowerCase()
  return lower === '/login' || lower.startsWith('/login/')
}

/**
 * Where a sign-in may send someone: a path on this site, or '/'. Guards against an open redirect.
 * The input is checked, and so is the output: parsing drops '.' and '..' segments, so a path
 * like '/.//evil.example' only becomes '//evil.example' once it is built.
 */
export function safeCallbackUrl(raw: string | null | undefined): string {
  if (!raw || raw.length > MAX_LENGTH || !isPlainPath(raw)) return HOME

  const out = resolve(raw)
  if (out === null || !isPlainPath(out)) return HOME
  // A fixed point: what is returned means exactly itself on this site
  if (resolve(out) !== out) return HOME

  const pathname = new URL(out, ORIGIN).pathname
  if (isLoginPath(pathname)) return HOME
  return out
}

/** The login URL for a signed-out request, carrying the page asked for (the root carries nothing). */
export function loginUrlFor(url: { origin: string; pathname: string; search: string }): URL {
  const login = new URL('/login', url.origin)
  const target = url.pathname + url.search
  if (target !== '/') login.searchParams.set('callbackUrl', target)
  return login
}

/**
 * The request header that carries the path and query a page request asked for, from the middleware to the
 * page (a server component cannot read the request's address). The middleware writes it on every request it
 * lets through, over anything the browser sent under that name; it is still read through `safeCallbackUrl`.
 */
export const REQUEST_PATH_HEADER = 'x-admin-request-path'

/** The login page's path for a page asked for: `/login?callbackUrl=…`, or plain `/login` for the root or an unsafe value. */
export function loginPathFor(raw: string | null | undefined): string {
  const target = safeCallbackUrl(raw)
  return target === HOME ? '/login' : `/login?${new URLSearchParams({ callbackUrl: target })}`
}
