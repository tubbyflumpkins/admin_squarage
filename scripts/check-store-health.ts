/**
 * A read-only look at money with no order and mail never sent (scripts/storeHealth.ts says what is asked and
 * why). Database reads only: no call to Stripe, nothing written. Prints the database's label, counts, ids and
 * order numbers: never a name, an email or an address.
 *
 *   npx tsx scripts/check-store-health.ts                 the copy (.env.local)
 *   DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" \
 *     npx tsx scripts/check-store-health.ts --production  production: refused unless DATABASE_URL came from the command's environment
 *   npx tsx scripts/check-store-health.ts --e2e           the tests' own database (E2E_DATABASE_URL)
 *
 * Exit code: 0 nothing needs a look, 2 something does, 1 the database could not be read.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { productionCheck } from './backfillPhotoOptions'
import { RunnerError, databaseLabel, safeErrorLine } from './migrations'
import { HEALTH_QUERIES, healthLines, healthNeedsLook, type HealthRows } from './storeHealth'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const source = process.env.DATABASE_URL ? 'environment' : '.env.local'
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  if (args.some((a) => a !== '--production' && a !== '--e2e')) throw new RunnerError('Usage: npx tsx scripts/check-store-health.ts [--production | --e2e]')
  const e2e = args.includes('--e2e')
  if (e2e && args.includes('--production')) throw new RunnerError('--e2e and --production together. Nothing read. Pick one.')
  const variable = e2e ? 'E2E_DATABASE_URL' : 'DATABASE_URL'
  const caution = e2e ? null : productionCheck(args, source)
  const label = databaseLabel(process.env[variable], variable)
  console.log(`Database: ${label}. Read only, nothing will be written.`)
  if (caution) console.log(caution)
  const sql = neon(process.env[variable] as string)
  let rows: HealthRows
  try {
    const [stranded, silent, unmatched, noConfirmation, failedConfirmation, stuck] = await Promise.all([
      sql.query(HEALTH_QUERIES.stranded),
      sql.query(HEALTH_QUERIES.silent),
      sql.query(HEALTH_QUERIES.unmatched),
      sql.query(HEALTH_QUERIES.noConfirmation),
      sql.query(HEALTH_QUERIES.failedConfirmation),
      sql.query(HEALTH_QUERIES.stuck),
    ])
    rows = {
      stranded: stranded.map((r) => ({ checkoutId: String(r.id) })),
      silent: silent.map((r) => ({ checkoutId: String(r.id) })),
      unmatched: unmatched.map((r) => ({ sessionId: String(r.object_id), outcome: String(r.outcome) })),
      noConfirmation: noConfirmation.map((r) => ({ number: Number(r.number) })),
      failedConfirmation: failedConfirmation.map((r) => ({ number: Number(r.number), onPurpose: r.on_purpose === true })),
      stuck: stuck.map((r) => ({ number: Number(r.number), kind: String(r.kind), emailId: String(r.id), held: r.held === true, hours: Number(r.hours) })),
    }
  } catch (error) {
    console.log(safeErrorLine(error, 'The database could not be read'))
    return 1
  }
  for (const line of healthLines(rows)) console.log(line)
  return healthNeedsLook(rows) ? 2 : 0
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'check-store-health failed'))
    process.exit(1)
  },
)
