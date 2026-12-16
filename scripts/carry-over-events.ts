/**
 * Carries the old admin's calendar events (calendar_events) into events. A dry run unless `--apply`.
 *
 *   npx tsx scripts/carry-over-events.ts                           dry run: every old row's outcome, then the totals
 *   npx tsx scripts/carry-over-events.ts --apply --host <label>    write, naming the label the dry run printed
 *   ... --production                                            production: refused unless DATABASE_URL came from the command's environment
 *
 * The old tables are only read. Running twice adds nothing. The `carry-over` skill has the rules.
 * The run is `scripts/carryOver.ts`; its database calls are `scripts/carryOverDatabase.ts`.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { runCarryOver } from './carryOver'
import { eventDeps } from './carryOverDatabase'
import { safeErrorLine } from './migrations'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const fromEnvironment = Boolean(process.env.DATABASE_URL)
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  return runCarryOver('events', 'carry-over-events.ts', process.argv.slice(2), {
    ...eventDeps(process.env.DATABASE_URL),
    source: fromEnvironment ? 'environment' : '.env.local',
    log: (line) => console.log(line),
  })
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'carry-over-events failed'))
    process.exit(1)
  },
)
