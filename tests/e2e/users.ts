import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { SessionUser } from '@/auth/roles'
import { e2eDatabase } from './database'

// The session reads the user's row on every request, so a minted session needs a real row. These two are
// made before the run and deleted after it, pass or fail. Their password is random and never kept. They go
// only into the tests' own database (e2eDatabase), never the copy.
export const admin: SessionUser = { id: 'e2e-admin', email: 'e2e-admin@example.com', name: 'E2E Admin', role: 'admin' }
export const creator: SessionUser = { id: 'e2e-creator', email: 'e2e-creator@example.com', name: 'E2E Creator', role: 'creator' }

/** Playwright's global setup: the two users in, and a teardown that takes them out. */
export default async function setup(): Promise<() => Promise<void>> {
  const sql = e2eDatabase()
  const ids = [admin.id, creator.id]
  for (const user of [admin, creator]) {
    const password = await bcrypt.hash(randomUUID(), 10)
    await sql`insert into users (id, name, email, password, role) values (${user.id}, ${user.name}, ${user.email}, ${password}, ${user.role})
      on conflict (id) do update set name = excluded.name, email = excluded.email, password = excluded.password, role = excluded.role`
  }
  return async () => {
    await e2eDatabase()`delete from users where id = any(${ids})`
  }
}
