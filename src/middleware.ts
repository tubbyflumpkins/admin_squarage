import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { REQUEST_PATH_HEADER, isPublicPath, loginUrlFor } from '@/auth/paths'
import { clientIp } from '@/email-capture/request'
import { TOO_MANY_TRIES, payLimits } from '@/payments/limits'

// The customer's payment link page is counted here, the one place its 429 can be answered (a page cannot set
// its status): 60 views a minute per address, per running instance. Its payment form's ask is counted by its own
// route. A server action posted to the page (Next's `next-action` header: the confirming page asking whether the
// payment has landed, payments/confirming.ts) reads the order as a view does, so it is counted as one.
const limits = payLimits()
const isPayPage = (pathname: string, method: string, action: boolean) =>
  (method === 'GET' || method === 'HEAD' || (method === 'POST' && action)) && (pathname === '/pay' || pathname.startsWith('/pay/'))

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

  if (isPayPage(pathname, request.method, request.headers.has('next-action')) && !limits.page(clientIp(request.headers), Date.now())) {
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
