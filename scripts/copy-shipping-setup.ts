/**
 * Carries the shipping set-up from the copy to production: each product's and variant's shipping, the photos'
 * option values, and the local delivery and handling settings (never the ship-from: an address the owner types).
 * A dry run unless `--apply`. The rules are `scripts/copyShippingSetup.ts`; the `carry-over` skill is the standard.
 *
 * Production: both connections come from this command's environment, each from `npx neonctl@9.15.5
 * connection-string` in a command substitution, never typed, echoed or exported. No file is read.
 *
 *   SOURCE_DATABASE_URL="$(… <the copy's branch> --pooled)" DATABASE_URL="$(… <production branch> --pooled)" \
 *     npx tsx scripts/copy-shipping-setup.ts --production
 *   … --production --apply --host <the target's label>
 *
 * The tests' run: the copy (DATABASE_URL in .env.local, only read) into the tests' own database (E2E_DATABASE_URL,
 * allowed by E2E_ALLOWED_DB_HOST), both from .env.local and nothing from the command:
 *
 *   npx tsx scripts/copy-shipping-setup.ts --e2e
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { COPIED_SETTINGS, LEFT_SETTINGS, runShippingCopy, type SetupDatabase, type SetupRows, type Statement } from './copyShippingSetup'
import { e2eDatabaseUrl } from './e2eDatabase'
import { RunnerError, safeErrorLine } from './migrations'

const KEYS: string[] = [...COPIED_SETTINGS, ...LEFT_SETTINGS]

function readOnly(url: string): SetupDatabase {
  const sql = neon(url)
  return {
    async read(): Promise<SetupRows> {
      const [products, variants, photos, settings] = await Promise.all([
        sql`select id, handle, shipping from catalog_products order by handle, id`,
        sql`select id, product_id, option_values, shipping from catalog_variants order by product_id, position, id`,
        sql`select id, product_id, option_values from catalog_photos order by product_id, position, id`,
        sql`select key, value from settings where key = any(${KEYS}::text[])`,
      ])
      return {
        products: products.map((p) => ({ id: String(p.id), handle: String(p.handle), shipping: p.shipping ?? null })),
        variants: variants.map((v) => ({ id: String(v.id), productId: String(v.product_id), optionValues: v.option_values as string[], shipping: v.shipping ?? null })),
        photos: photos.map((p) => ({ id: String(p.id), productId: String(p.product_id), optionValues: p.option_values as string[] })),
        settings: Object.fromEntries(settings.map((s) => [String(s.key), String(s.value)])),
      }
    },
  }
}

/** Every statement in one non-interactive transaction over HTTP: all land, or none. Answers the rows each touched. */
async function write(url: string, statements: Statement[]): Promise<number[]> {
  const sql = neon(url)
  const results = await sql.transaction(statements.map((s) => sql.query(s.text, s.params)))
  return results.map((r) => (Array.isArray(r) ? r.length : 0))
}

function connections(args: readonly string[]): { source?: string; target?: string } {
  if (!args.includes('--e2e')) return { source: process.env.SOURCE_DATABASE_URL, target: process.env.DATABASE_URL }
  // Both from .env.local: anything given in the command would be taken over it (dotenv never overrides), so refuse it
  if (process.env.SOURCE_DATABASE_URL || process.env.DATABASE_URL || process.env.E2E_DATABASE_URL) {
    throw new RunnerError('--e2e reads both connections from .env.local: give none in the command. Nothing read.')
  }
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const { E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST, DATABASE_URL } = process.env
  return { source: DATABASE_URL, target: e2eDatabaseUrl({ E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST, DATABASE_URL }) }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  return runShippingCopy(args, connections(args), (line) => console.log(line), (env) => ({
    source: readOnly(env.source),
    target: readOnly(env.target),
    write: (statements) => write(env.target, statements),
  }))
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'copy-shipping-setup failed'))
    process.exit(1)
  },
)
