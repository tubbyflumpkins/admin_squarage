import type { DefaultSession } from 'next-auth'
import type { Role } from '@/auth/roles'

declare module 'next-auth' {
  // The stored role, raw (labs' 'user', 'admin', ...); read it through roleOf
  interface User {
    role: string
    // At sign-in only: the proof of the password hash the sign-in verified (passwordProof), for the token
    passwordProof?: string
  }

  interface Session {
    user: {
      id: string
      role: Role
    } & DefaultSession['user']
  }
}

declare module 'next-auth/jwt' {
  // Set at sign-in: the user's id and stored role, raw. Read the role through roleOf.
  // A token minted elsewhere may lack them, so reads still check.
  interface JWT {
    id?: string
    role?: string
    // Set once, at sign-in, never moved: the proof of the password hash it signed in against (passwordProof).
    // A password change replaces the hash, so the session stops. Never on the session object. Labs' tokens carry none.
    passwordProof?: string
  }
}
