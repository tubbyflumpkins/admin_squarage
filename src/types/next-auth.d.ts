import type { DefaultSession } from 'next-auth'
import type { Role } from '@/auth/credentials'

declare module 'next-auth' {
  interface User {
    role?: string
  }

  interface Session {
    user: {
      id: string
      role: Role
    } & DefaultSession['user']
  }
}

declare module 'next-auth/jwt' {
  // Optional: a token minted by labs or the old admin may lack either
  interface JWT {
    id?: string
    role?: string
  }
}
