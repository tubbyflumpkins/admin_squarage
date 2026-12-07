import type { DefaultSession } from 'next-auth'
import type { Role } from '@/auth/credentials'

declare module 'next-auth' {
  // The stored role, raw (labs' 'user', 'admin', ...); read it through roleOf
  interface User {
    role: string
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
  }
}
