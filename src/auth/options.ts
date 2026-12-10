import 'server-only'
import type { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/db'
import { users } from '@/db/schema'
import { LOOKUP_FAILED, roleOf, verifyCredentials, type UserRecord } from './credentials'
import { passwordProof } from './cutoff'

/** The one row, or null: none, or two emails differing only in case, refuse the sign-in. */
export function onlyUser(rows: UserRecord[]): UserRecord | null {
  return rows.length === 1 ? rows[0] : null
}

/** The user whose email, in lower case, is this one. No database finds nobody, and says so in the server log. */
export async function findUser(email: string): Promise<UserRecord | null> {
  if (!db) {
    console.error(LOOKUP_FAILED)
    return null
  }
  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name, password: users.password, role: users.role })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(2)
  return onlyUser(rows)
}

// Session and cookie settings are NextAuth's defaults, as in labs, so one secret serves both sites
export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null
        // Keep the row, so the token gets the stored role raw, as labs' does
        const found: { row: UserRecord | null } = { row: null }
        const user = await verifyCredentials(credentials.email, credentials.password, async (email) => {
          found.row = await findUser(email)
          return found.row
        })
        // No signing secret, no proof: fail closed
        const secret = process.env.NEXTAUTH_SECRET
        if (!user || !found.row || !secret) return null
        // The proof of the very hash the compare just verified, not a second read
        return { ...user, role: found.row.role, passwordProof: passwordProof(found.row.password, secret) }
      },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        // The stored role, raw, as labs puts it; roleOf is applied wherever a role is read
        token.id = user.id
        token.role = user.role
        // The proof of the hash this sign-in verified, set here once. Only a sign-in sets it: an update from the
        // browser (trigger 'update', its `session`) is never read here, so it cannot set or move it
        if (typeof user.passwordProof === 'string') token.passwordProof = user.passwordProof
      }
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = typeof token.id === 'string' ? token.id : ''
        session.user.role = roleOf(typeof token.role === 'string' ? token.role : '')
      }
      return session
    },
  },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  secret: process.env.NEXTAUTH_SECRET,
}
