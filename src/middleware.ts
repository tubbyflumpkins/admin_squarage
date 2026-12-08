import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { isPublicPath, loginUrlFor } from '@/auth/paths'

async function isSignedIn(request: NextRequest): Promise<boolean> {
  try {
    const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET })
    return typeof token?.id === 'string' && token.id !== ''
  } catch {
    // An unreadable token, or no secret: signed out
    return false
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // /login is public and always let through: a signed token may name a user whose row is gone, and only the
  // page can read the row. It sends a real user on to the page asked for (src/app/login/page.tsx)
  if (isPublicPath(pathname)) return NextResponse.next()
  if (await isSignedIn(request)) return NextResponse.next()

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
