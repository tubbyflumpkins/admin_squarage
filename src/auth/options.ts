import 'server-only'
import type { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/db'
import { sessionCutoffs, users } from '@/db/schema'
import { LOOKUP_FAILED, roleOf, verifyCredentials, type UserRecord } from './credentials'

/** The one row, or null: none, or two emails differing only in case, refuse the sign-in. */
export function onlyUser(rows: UserRecord[]): UserRecord | null {
  return rows.length === 1 ? rows[0] : null
}

/**
 * The user whose email, in lower case, is this one, with their session cutoff read in the same statement. No
 * database finds nobody, and says so in the server log.
 */
export async function findUser(email: string): Promise<UserRecord | null> {
  if (!db) {
    console.error(LOOKUP_FAILED)
    return null
  }
  const rows = await db
    .select({ id: users.id, email: users.email, name: users.name, password: users.password, role: users.role, validAfter: sessionCutoffs.validAfter })
    .from(users)
    .leftJoin(sessionCutoffs, eq(sessionCutoffs.userId, users.id))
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
        if (!user || !found.row) return null
        const validAfter = found.row.validAfter?.getTime()
        return { ...user, role: found.row.role, ...(validAfter === undefined ? {} : { validAfter }) }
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
        // The sign-in's stamp, set here once and never moved. The cutoff is written with the database's clock
        // and this with the server's; a database clock ahead of this one would refuse a sign-in made just
        // after a password change. This sign-in checked the password read in the same statement as the
        // cutoff, so it truly came after it: it is never stamped before it
        token.signedInAt = Math.max(Date.now(), user.validAfter ?? 0)
      }
      return token
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = typeof token.id === 'string' ? token.id : ''
        session.user.role = roleOf(typeof token.role === 'string' ? token.role : '')
        if (typeof token.signedInAt === 'number') session.user.signedInAt = token.signedInAt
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
