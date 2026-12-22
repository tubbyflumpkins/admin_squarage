/**
 * A first shipping set-up on the copy, from what Shopify had: each product's boxes (the piece plus 2 in a side,
 * Shopify's weight) and the local delivery and handling settings, only where nothing is set. A guess the owner
 * refines on each product's Shipping card. The rules are `scripts/fillShipping.ts`.
 *
 * Only ever the copy: the connection is DATABASE_URL of .env.local and nothing from the command, and any database
 * whose label is not the copy's is refused before it is read. A dry run unless `--apply --host <label>`:
 *
 *   npx tsx scripts/fill-shipping.ts
 *   npx tsx scripts/fill-shipping.ts --apply --host <the label the dry run printed>
 *
 * The tests' own database instead (E2E_DATABASE_URL, allowed by E2E_ALLOWED_DB_HOST), to prove the batch:
 *
 *   npx tsx scripts/fill-shipping.ts --e2e [--apply --host <label>]
 *
 * Production gets the set-up the usual way, once the owner has refined it: `scripts/copy-shipping-setup.ts`.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { e2eDatabaseUrl } from './e2eDatabase'
import { runFill } from './fillShipping'
import { fillDatabase } from './fillShippingDatabase'
import { safeErrorLine } from './migrations'

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const given = Boolean(process.env.DATABASE_URL || process.env.E2E_DATABASE_URL)
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const { DATABASE_URL, E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST } = process.env
  const e2e = args.includes('--e2e') && !given ? e2eDatabaseUrl({ E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST, DATABASE_URL }) : undefined
  return runFill(args, { copy: DATABASE_URL, e2e, given }, (line) => console.log(line), fillDatabase)
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'fill-shipping failed'))
    process.exit(1)
  },
)
