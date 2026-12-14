/**
 * The repo backup of the imported photos, while the photo store is blocked (2026-12): one light JPEG a photo under
 * public/photo-backup/<the import pathname>.jpg, and src/catalog/photoBackup.json, which PHOTO_BACKUP=on reads.
 * A dry run unless `--apply`. It writes files in this repo only, never a database, never the store.
 *
 *   npx tsx scripts/backup-photos.ts             dry run: the count, the bytes, what would be written
 *   npx tsx scripts/backup-photos.ts --apply     write what is not already there with the same bytes
 *
 * Shopify is read through the import's own reader, with the website's store and Storefront token given in this
 * command's environment from the website's `.env.local` and never printed (the products skill has the command).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBackup } from './backupPhotos'
import { fetchPhoto, readStorefront } from './importShopify'
import { safeErrorLine } from './migrations'

const root = fileURLToPath(new URL('..', import.meta.url))

runBackup(process.argv.slice(2), {
  readShopify: () => readStorefront(process.env.NEXT_PUBLIC_SHOPIFY_DOMAIN, process.env.NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN),
  fetchPhoto: (photo) => fetchPhoto(photo),
  readFile: async (path) => {
    try {
      return new Uint8Array(await readFile(join(root, path)))
    } catch {
      return null
    }
  },
  writeFile: async (path, body) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), body)
  },
  log: (line) => console.log(line),
}).then(
  (code) => process.exit(code),
  (error) => {
    console.error(safeErrorLine(error, 'backup-photos failed'))
    process.exit(1)
  },
)
