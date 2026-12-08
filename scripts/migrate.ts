/**
 * npm run migrate: the SQL files in migrations/ not yet recorded in admin_migrations, against the database
 * DATABASE_URL (from .env.local) names. It prints that database's host label first, then what is pending,
 * and writes nothing. With --apply (which must name that label, --host <label>, or it refuses before connecting) it applies each pending file in name order, each in one transaction
 * together with its admin_migrations row, and stops at the first file that fails (that file leaves nothing).
 * It prints a failing migration's own SQL error; any other error (the connection's above all, which can name
 * the full host or the role) only as a fixed line and its code.
 *
 * One transaction per file: the Neon driver's Client, over a WebSocket, holds one session, so BEGIN, the
 * whole file (sent as one simple query, so it may hold many statements) and the row's insert either all
 * COMMIT or all ROLLBACK. The HTTP driver cannot: it runs one statement per query.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { databaseLabel, pendingMigrations, requireHostForApply, safeErrorLine } from './migrations'

const CREATE_LEDGER = `create table if not exists admin_migrations (
  name varchar(255) primary key,
  applied_at timestamp with time zone not null default now()
)`

async function main(): Promise<number> {
  const root = fileURLToPath(new URL('..', import.meta.url))
  config({ path: join(root, '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const dir = join(root, 'migrations')

  const label = databaseLabel(process.env.DATABASE_URL)
  console.log(`Database: ${label}. ${apply ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  // Before connecting or reading: a write must name the database it means
  requireHostForApply(args, label)

  const client = new Client({ connectionString: process.env.DATABASE_URL })
  client.on('error', () => {}) // a dropped socket shows up as the failed query below
  try {
    await client.connect()
  } catch (error) {
    console.error(safeErrorLine(error, `Could not connect to ${label}.`))
    return 1
  }
  try {
    const files = readdirSync(dir).filter((file) => !file.startsWith('.'))
    const ledger = await client.query<{ exists: boolean }>(`select to_regclass('admin_migrations') is not null as exists`)
    const applied = ledger.rows[0].exists
      ? (await client.query<{ name: string }>('select name from admin_migrations')).rows.map((row) => row.name)
      : []
    const pending = pendingMigrations(files, applied)

    if (!apply) {
      console.log(pending.length ? `Pending:\n${pending.map((name) => `  ${name}`).join('\n')}` : 'Pending: none')
      console.log(`Dry run: nothing was written. Add --apply --host ${label} to apply.`)
      return 0
    }
    if (!pending.length) {
      console.log('Pending: none. Nothing to apply.')
      return 0
    }

    await client.query(CREATE_LEDGER)
    for (const name of pending) {
      const sql = readFileSync(join(dir, name), 'utf8')
      try {
        await client.query('begin')
        // The row first: a second run racing this one waits on it, then fails on the primary key
        await client.query('insert into admin_migrations (name) values ($1)', [name])
        await client.query(sql)
        await client.query('commit')
        console.log(`Applied: ${name}`)
      } catch (error) {
        await client.query('rollback').catch(() => {})
        console.error(`Failed: ${name}, rolled back. Nothing after it was applied.`)
        // Postgres's own statement error (it has a severity) prints in full; anything else, as the fixed line
        const fromPostgres = error instanceof Error && 'severity' in error
        console.error(fromPostgres ? error.message : safeErrorLine(error, 'The connection failed.'))
        return 1
      }
    }
    return 0
  } finally {
    await client.end()
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'The run failed.'))
    process.exit(1)
  },
)
