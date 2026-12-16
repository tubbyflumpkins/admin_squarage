/**
 * Imports the studio's Shopify catalog, once, into the catalog's tables: its collections, products, variants and
 * photos, each photo copied into the photo store. A dry run unless `--apply`.
 *
 *   npx tsx scripts/import-shopify.ts                           dry run: one line a product, the totals, the bytes
 *   npx tsx scripts/import-shopify.ts --apply --host <label>    write, naming the label the dry run printed
 *   ... --production                                            production: refused unless DATABASE_URL came from the command's environment
 *   ... --link                                                  a preview for the copy: photos stay on Shopify's CDN, no store needed
 *
 * Shopify is read through the Storefront API, read only, with the website's store and token, given in this
 * command's environment from the website's `.env.local` and never printed. The `products` skill has the command
 * and the rules. The run is `scripts/importShopify.ts`; its database calls are `scripts/importShopifyDatabase.ts`;
 * its one call to the store is `scripts/importShopifyBlob.ts`.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from 'dotenv'
import { fetchPhoto, headPhoto, readStorefront, runImport } from './importShopify'
import { importDatabaseDeps } from './importShopifyDatabase'
import { photoStoreToken, putImportPhoto } from './importShopifyBlob'
import { RunnerError, safeErrorLine } from './migrations'

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const fromEnvironment = Boolean(process.env.DATABASE_URL)
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const token = photoStoreToken(process.env.BLOB_READ_WRITE_TOKEN)
  return runImport(process.argv.slice(2), {
    ...importDatabaseDeps(process.env.DATABASE_URL),
    source: fromEnvironment ? 'environment' : '.env.local',
    storeConnected: token !== null,
    readShopify: () => readStorefront(process.env.NEXT_PUBLIC_SHOPIFY_DOMAIN, process.env.NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN),
    headPhoto: (photo) => headPhoto(photo),
    fetchPhoto: (photo) => fetchPhoto(photo),
    upload: (pathname, body, contentType) => {
      if (token === null) throw new RunnerError('The photo store is not connected.')
      return putImportPhoto(token, pathname, body, contentType)
    },
    log: (line) => console.log(line),
  })
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'import-shopify failed'))
    process.exit(1)
  },
)
