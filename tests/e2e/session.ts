import { encode } from 'next-auth/jwt'
import type { SessionUser } from '@/auth/roles'

/** The host name of a local origin (the admin runs at 127.0.0.1); anything else throws, so no session is ever minted for a deployed site. */
function localHost(baseURL: string | undefined): string {
  let url: URL
  try {
    url = new URL(baseURL ?? '')
  } catch {
    throw new Error('sessionCookie needs a local base URL: pass one or set NEXTAUTH_URL')
  }
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error(`sessionCookie mints sessions for a local host only, not ${url.hostname}`)
  }
  return url.hostname
}

/**
 * A signed session cookie for the base URL's host (127.0.0.1), as a real sign-in would set it, without a password
 * or a database. Stamped `signedInAt` now, as a sign-in is, so a user with a session cutoff is still let in by a
 * cookie minted after it. Local origins only.
 */
export async function sessionCookie(
  user: SessionUser,
  baseURL: string | undefined = process.env.NEXTAUTH_URL,
): Promise<{ name: string; value: string; domain: string; path: string }> {
  const domain = localHost(baseURL)
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set: playwright.config.ts loads it from .env.local')
  const value = await encode({
    secret,
    token: { sub: user.id, id: user.id, email: user.email, name: user.name, role: user.role, signedInAt: Date.now() },
  })
  return { name: 'next-auth.session-token', value, domain, path: '/' }
}
