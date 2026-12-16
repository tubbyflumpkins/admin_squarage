// Pure: no bcrypt, no next-auth, no database, so client code may import from it

export type Role = 'admin' | 'creator'

export interface SessionUser {
  id: string
  email: string
  name: string
  role: Role
}

/** 'admin' is admin. Anything else (labs' 'user', an empty value, 'ADMIN') gets the least access. */
export function roleOf(stored: string): Role {
  return stored === 'admin' ? 'admin' : 'creator'
}
