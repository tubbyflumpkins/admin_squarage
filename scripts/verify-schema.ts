/**
 * Run by hand after a migration (not part of npm run check: it reads the database DATABASE_URL in .env.local
 * names). Selects zero rows from each of the rebuild's tables through drizzle, so a column the schema declares
 * and the database lacks fails, and reads getLeadTimeDays(). One line each; exits 1 on any failure.
 *
 *   npx tsx --conditions=react-server scripts/verify-schema.ts
 *
 * --conditions=react-server resolves `server-only` to its empty module, as Next's server bundle does, so the
 * app's own db client and queries load here unchanged. Reads only. An error prints as a fixed line and its
 * code (42P01 no such table, 42703 no such column), never its message, which can name the host or the role.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { RunnerError, databaseLabel, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  console.log(`Database: ${databaseLabel(process.env.DATABASE_URL)}`)
  // After .env.local is loaded: the client reads DATABASE_URL when it is imported
  const { db } = await import('@/db')
  const schema = await import('@/db/schema')
  const { getLeadTimeDays } = await import('@/settings/queries')
  if (!db) throw new RunnerError('No database.')

  const tables = {
    projects: schema.projects,
    project_links: schema.projectLinks,
    tasks: schema.tasks,
    events: schema.events,
    settings: schema.settings,
    admin_migrations: schema.adminMigrations,
  }
  let failed = 0
  for (const [name, table] of Object.entries(tables)) {
    try {
      await db.select().from(table).limit(0)
      console.log(`ok    ${name}`)
    } catch (error) {
      failed++
      console.log(`FAIL  ${name}: ${safeErrorLine(error, 'could not read it.')}`)
    }
  }
  try {
    console.log(`ok    getLeadTimeDays() = ${await getLeadTimeDays()}`)
  } catch (error) {
    failed++
    console.log(`FAIL  getLeadTimeDays(): ${safeErrorLine(error, 'could not read it.')}`)
  }
  return failed ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'The check failed.'))
    process.exit(1)
  },
)
