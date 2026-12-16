/**
 * Fills catalog_photos.option_values: the option values each photo shows, from its imported file name and its
 * linked variant, by the website's own rules (src/catalog/photoOptionValues.ts). A dry run unless `--apply`.
 *
 *   npx tsx scripts/backfill-photo-options.ts                          dry run: per product, then the totals
 *   npx tsx scripts/backfill-photo-options.ts --apply --host <label>   write, naming the label the dry run printed
 *   ... --production                                                   production: refused unless DATABASE_URL came from the command's environment
 *
 * Prints the database's host label, counts and product handles, and the option values with no photo: never a
 * customer's anything. A photo that already holds values is left as it is, so running twice changes nothing the
 * second time. The writes are one transaction, and only option_values of photos.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { planBackfill, productionCheck, summaryLines, type BackfillRows } from './backfillPhotoOptions'
import { RunnerError, databaseLabel, requireHostForApply, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const source = process.env.DATABASE_URL ? 'environment' : '.env.local'
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  const caution = productionCheck(args, source)
  const label = databaseLabel(process.env.DATABASE_URL)
  console.log(`Database: ${label}. ${args.includes('--apply') ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  if (caution) console.log(caution)
  requireHostForApply(args, label)
  const sql = neon(process.env.DATABASE_URL as string)
  const [products, variants, photos] = await Promise.all([
    sql`select id, handle, option_names from catalog_products order by position, title, id`,
    sql`select id, product_id, option_values, position from catalog_variants`,
    sql`select id, product_id, pathname, is_dimensions, variant_id, option_values from catalog_photos order by position, id`,
  ])
  const rows: BackfillRows = {
    products: products.map((p) => ({ id: String(p.id), handle: String(p.handle), optionNames: p.option_names as string[] })),
    variants: variants.map((v) => ({ id: String(v.id), productId: String(v.product_id), optionValues: v.option_values as string[], position: Number(v.position) })),
    photos: photos.map((p) => ({
      id: String(p.id), productId: String(p.product_id), pathname: String(p.pathname), isDimensions: p.is_dimensions === true,
      variantId: p.variant_id === null ? null : String(p.variant_id), optionValues: p.option_values as string[],
    })),
  }
  const plan = planBackfill(rows)
  for (const line of summaryLines(plan)) console.log(line)
  if (!args.includes('--apply')) {
    console.log(`Dry run: nothing was written. Add --apply --host ${label} to write.`)
    return 0
  }
  if (plan.updates.length === 0) {
    console.log('Nothing to write.')
    return 0
  }
  await sql.transaction(plan.updates.map((u) => sql`update catalog_photos set option_values = ${JSON.stringify(u.optionValues)}::jsonb, updated_at = now() where id = ${u.id} and option_values = '[]'::jsonb`))
  console.log(`Wrote ${plan.updates.length} photos.`)
  return 0
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof RunnerError) console.error(error.message)
    else console.error(safeErrorLine(error, 'backfill-photo-options failed'))
    process.exit(1)
  },
)
