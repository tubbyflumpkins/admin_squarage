import type { DefaultSession } from 'next-auth'
import type { Role } from '@/auth/roles'

declare module 'next-auth' {
  // The stored role, raw (labs' 'user', 'admin', ...); read it through roleOf
  interface User {
    role: string
    // At sign-in only: the user's session cutoff (epoch ms) read with their password, if they have one
    validAfter?: number
  }

  interface Session {
    user: {
      id: string
      role: Role
      // When this session signed in (epoch ms), from the token; absent on a token minted elsewhere
      signedInAt?: number
    } & DefaultSession['user']
  }
}

declare module 'next-auth/jwt' {
  // Set at sign-in: the user's id and stored role, raw. Read the role through roleOf.
  // A token minted elsewhere may lack them, so reads still check.
  interface JWT {
    id?: string
    role?: string
    // Set once, at sign-in (epoch ms), never moved: a password change cuts off sessions stamped before it.
    // Not iat, which next-auth rewrites whenever it re-issues the cookie. Labs' tokens carry none.
    signedInAt?: number
  }
}
