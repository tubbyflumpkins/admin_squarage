import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import type { SessionUser } from '@/auth/roles'
import { databaseLabel, pendingMigrations } from '../../scripts/migrations'
import { e2eDatabase, e2eDatabaseAddress } from './database'
import { checkDeadProxyPort } from './deadProxy'

// The session reads the user's row on every request, so a minted session needs a real row. These two are
// made before the run and deleted after it, pass or fail. Their password is random and never kept. They go
// only into the tests' own database (e2eDatabase), never the copy.
export const admin: SessionUser = { id: 'e2e-admin', email: 'e2e-admin@example.com', name: 'E2E Admin', role: 'admin' }
export const creator: SessionUser = { id: 'e2e-creator', email: 'e2e-creator@example.com', name: 'E2E Creator', role: 'creator' }

/** Refuses to start while the tests' database lacks a migration in migrations/, naming the command that applies them. */
async function refuseWhileMigrationsPending(): Promise<void> {
  const files = readdirSync(fileURLToPath(new URL('../../migrations', import.meta.url))).filter((file) => !file.startsWith('.'))
  const [ledger] = await e2eDatabase()`select to_regclass('admin_migrations') is not null as exists`
  const applied = ledger.exists ? (await e2eDatabase()`select name from admin_migrations`).map((row) => String(row.name)) : []
  const pending = pendingMigrations(files, applied)
  if (pending.length === 0) return
  const label = databaseLabel(e2eDatabaseAddress(), 'E2E_DATABASE_URL')
  throw new Error(`The tests' database ${label} has migrations pending (${pending.join(', ')}). Apply them first: npm run migrate -- --e2e --apply --host ${label}`)
}

/**
 * Playwright's global setup: the dead proxy's port checked closed (else the browser could reach outside hosts),
 * the tests' database checked up to date, the two users in, and a teardown that takes them out.
 */
export default async function setup(): Promise<() => Promise<void>> {
  await checkDeadProxyPort()
  await refuseWhileMigrationsPending()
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
