/**
 * npm run migrate: the SQL files in migrations/ not yet recorded in admin_migrations, against the database
 * DATABASE_URL (from .env.local) names, or with --e2e the tests' own database, E2E_DATABASE_URL. It prints that
 * database's host label first, then what is pending, and writes nothing. With --apply (which must name that
 * label, --host <label>, or it refuses before connecting) it applies each pending file in name order, each in
 * one transaction together with its admin_migrations row, and stops at the first file that fails (that file
 * leaves nothing). It prints a failing migration's own SQL error; any other error (the connection's above all,
 * which can name the full host or the role) only as a fixed line and its code.
 *
 * Checksums: each row keeps the sha256 of its file as applied. Any run, dry or not, refuses while an applied
 * file on disk differs from its checksum, naming the file: an applied file is never edited. A row applied
 * before checksums were kept has none; --apply fills it from the file and says so (a dry run only says it
 * would), and adds the checksum column to admin_migrations, the runner's own table, if it is missing.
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
import { changedMigrations, checksumOf, databaseLabel, pendingMigrations, requireHostForApply, safeErrorLine } from './migrations'

const CREATE_LEDGER = `create table if not exists admin_migrations (
  name varchar(255) primary key,
  applied_at timestamp with time zone not null default now(),
  checksum text
)`

async function main(): Promise<number> {
  const root = fileURLToPath(new URL('..', import.meta.url))
  config({ path: join(root, '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const variable = args.includes('--e2e') ? 'E2E_DATABASE_URL' : 'DATABASE_URL'
  const dir = join(root, 'migrations')

  const label = databaseLabel(process.env[variable], variable)
  console.log(`Database: ${label}. ${apply ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  // Before connecting or reading: a write must name the database it means
  requireHostForApply(args, label)

  const client = new Client({ connectionString: process.env[variable] })
  client.on('error', () => {}) // a dropped socket shows up as the failed query below
  try {
    await client.connect()
  } catch (error) {
    console.error(safeErrorLine(error, `Could not connect to ${label}.`))
    return 1
  }
  try {
    const files = readdirSync(dir).filter((file) => !file.startsWith('.'))
    const ledger = await client.query<{ exists: boolean; checksums: boolean }>(
      `select to_regclass('admin_migrations') is not null as exists,
        exists (select 1 from information_schema.columns
          where table_schema = current_schema() and table_name = 'admin_migrations' and column_name = 'checksum') as checksums`,
    )
    const { exists, checksums } = ledger.rows[0]
    const applied = !exists
      ? []
      : (await client.query<{ name: string; checksum: string | null }>(
          checksums ? 'select name, checksum from admin_migrations' : 'select name, null::text as checksum from admin_migrations',
        )).rows
    const pending = pendingMigrations(files, applied.map((row) => row.name))

    const text = new Map(files.map((name) => [name, readFileSync(join(dir, name), 'utf8')]))
    const onDisk = files.map((name) => ({ name, checksum: checksumOf(text.get(name)!) }))
    const changed = changedMigrations(onDisk, applied)
    if (changed.length) {
      console.error(`Changed since applied: ${changed.join(', ')}. An applied file is never edited: put it back as it was and add the next number. Nothing written.`)
      return 1
    }
    const unrecorded = applied.filter((row) => row.checksum === null && text.has(row.name)).map((row) => row.name).sort()

    if (!apply) {
      console.log(pending.length ? `Pending:\n${pending.map((name) => `  ${name}`).join('\n')}` : 'Pending: none')
      if (exists && !checksums) console.log('Would add the checksum column to admin_migrations.')
      if (unrecorded.length) console.log(`Would store the checksum of: ${unrecorded.join(', ')}`)
      console.log(`Dry run: nothing was written. Add --apply --host ${label} to apply.`)
      return 0
    }

    await client.query(CREATE_LEDGER)
    if (exists && !checksums) {
      await client.query('alter table admin_migrations add column if not exists checksum text')
      console.log('Added the checksum column to admin_migrations.')
    }
    for (const name of unrecorded) {
      await client.query('update admin_migrations set checksum = $2 where name = $1 and checksum is null', [name, checksumOf(text.get(name)!)])
      console.log(`Checksum stored: ${name} (applied before checksums were kept).`)
    }
    if (!pending.length) {
      console.log('Pending: none. Nothing to apply.')
      return 0
    }

    for (const name of pending) {
      const sql = text.get(name)!
      try {
        await client.query('begin')
        // The row first: a second run racing this one waits on it, then fails on the primary key
        await client.query('insert into admin_migrations (name, checksum) values ($1, $2)', [name, checksumOf(sql)])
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
