import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { REQUEST_PATH_HEADER, isPublicPath, loginUrlFor } from '@/auth/paths'
import { clientIp } from '@/email-capture/request'
import { TOO_MANY_TRIES, payLimits } from '@/payments/limits'

// The customer's payment link page is counted here, the one place its 429 can be answered (a page cannot set
// its status): 60 a minute per address, per running instance. EVERY request under /pay is counted, whatever its
// method or headers, because Next draws the page (one read of the order) for any of them, and runs the page's
// server action (payments/confirming.ts, the confirming page asking whether the payment has landed) for a post
// that names it in a header or in a form field alike. The one request not counted here is the payment form's own
// ask, a POST to the checkout route, which counts itself (5 a minute): a route handler never draws the page or
// runs an action, so letting it by lets nothing else by. It is matched as that route's exact shape, one segment
// then `checkout`: a post to /pay/checkout is the page of a link whose token is that word, and is counted.
const limits = payLimits()
const CHECKOUT_ROUTE = /^\/pay\/[^/]+\/checkout$/
const isPayPage = (pathname: string, method: string) =>
  (pathname === '/pay' || pathname.startsWith('/pay/')) && !(method === 'POST' && CHECKOUT_ROUTE.test(pathname))

async function isSignedIn(request: NextRequest): Promise<boolean> {
  try {
    const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET })
    return typeof token?.id === 'string' && token.id !== ''
  } catch {
    // An unreadable token, or no secret: signed out
    return false
  }
}

/**
 * On to the page, carrying the path and query asked for in REQUEST_PATH_HEADER (requireSection's callbackUrl),
 * written over any value the browser sent under that name.
 */
function onward(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers)
  headers.set(REQUEST_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search)
  return NextResponse.next({ request: { headers } })
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (isPayPage(pathname, request.method) && !limits.page(clientIp(request.headers), Date.now())) {
    return new NextResponse(TOO_MANY_TRIES, { status: 429, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } })
  }

  // /login is public and always let through: a signed token may name a user whose row is gone, and only the
  // page can read the row. It sends a real user on to the page asked for (src/app/login/page.tsx)
  if (isPublicPath(pathname)) return onward(request)
  if (await isSignedIn(request)) return onward(request)

  // API callers get a status they can read, not a login page
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Sign in to use this API' }, { status: 401 })
  }
  return NextResponse.redirect(loginUrlFor(request.nextUrl))
}

export const config = {
  // Only Next's static files and images skip the middleware; isPublicPath decides the rest
  matcher: ['/((?!_next/static|_next/image).*)'],
}
