import { encode } from 'next-auth/jwt'
import type { SessionUser } from '@/auth/credentials'

/** A signed session cookie, as a real sign-in would set it, without a password or a database. */
export async function sessionCookie(user: SessionUser): Promise<{ name: string; value: string; domain: string; path: string }> {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set: playwright.config.ts loads it from .env.local')
  const value = await encode({
    secret,
    token: { sub: user.id, id: user.id, email: user.email, name: user.name, role: user.role },
  })
  return { name: 'next-auth.session-token', value, domain: 'localhost', path: '/' }
}
