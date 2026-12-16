/**
 * Carries the old sales tracker's rows (sales, sale_subtasks) into orders, each with its project, lines and
 * tasks. A dry run unless `--apply`.
 *
 *   npx tsx scripts/carry-over-sales.ts                           dry run: every order-to-be's line, then the totals
 *   npx tsx scripts/carry-over-sales.ts --apply --host <label>    write, naming the label the dry run printed
 *   ... --owner "<first name>"                                  who build tasks go to, by first name only; needed only while Settings names nobody
 *   ... --production                                            production: refused unless DATABASE_URL came from the command's environment
 *
 * The old tables are only read. Running twice adds nothing. No line names a customer. The `carry-over` skill
 * has the rules. The run is `scripts/carryOver.ts`; its database calls are `scripts/carryOverDatabase.ts`.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { runCarryOver } from './carryOver'
import { saleDeps } from './carryOverDatabase'
import { safeErrorLine } from './migrations'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const fromEnvironment = Boolean(process.env.DATABASE_URL)
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  return runCarryOver('sales', 'carry-over-sales.ts', process.argv.slice(2), {
    ...saleDeps(process.env.DATABASE_URL),
    source: fromEnvironment ? 'environment' : '.env.local',
    log: (line) => console.log(line),
  })
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'carry-over-sales failed'))
    process.exit(1)
  },
)
