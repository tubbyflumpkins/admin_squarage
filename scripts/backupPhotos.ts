import { backupSitePath, BACKUP_FOLDER, isBackupPath, type PhotoBackupManifest } from '../src/catalog/photoDisplay'
import { onPhotoHost, SHOPIFY_PHOTO_HOST, type NewImportPhoto } from '../src/catalog/shopifyImport'
import { megabytes, number, planImport, some, type Existing, type StorefrontCatalog } from './importShopify'
import { RunnerError, safeErrorLine } from './migrations'

// The repo backup of the imported photos, while the photo store is blocked (2026-12): one light JPEG a photo,
// committed under public/photo-backup/, and the manifest PHOTO_BACKUP reads (src/catalog/photoDisplay.ts). It
// reads Shopify with the import's own reader, plan and guarded fetch, and writes files in this repo only: never a
// database, never the store. Each photo is the import's own (its pathname, `importPath`), fetched from link mode's
// light address (`linkAddress`: width 1600) asked for as a JPEG. Read 2026-12-14: so asked, the CDN answers 129
// of the 134 as JPEG and keeps 5 as PNG (3 renders, 2 drawings), 20.0 MB in all; `format=jpg` does not help (it
// answered 78 with their full-size PNG, 123 MB). A PNG answer is backed up as the PNG it is, named `.png`.

/** The most the backup may take in the repo; link mode's dry run saw 20 MB for the 134 photos. */
export const BACKUP_LIMIT_BYTES = 40 * 1000 * 1000

/** Where the manifest goes, relative to the repo. */
export const MANIFEST_FILE = 'src/catalog/photoBackup.json'

export type BackupDeps = {
  readShopify: () => Promise<StorefrontCatalog>
  /** The import's guarded fetch (`fetchPhoto`): https on the CDN, no redirect, 30 seconds, capped. */
  fetchPhoto: (photo: NewImportPhoto) => Promise<{ contentType: string; body: Uint8Array }>
  /** A file's bytes, by its path relative to the repo, or null when there is none. */
  readFile: (path: string) => Promise<Uint8Array | null>
  writeFile: (path: string, body: Uint8Array) => Promise<void>
  log: (line: string) => void
}

/** The photo as the backup asks for it: link mode's light address (width 1600, no format), as a JPEG. Only https on Shopify's CDN. */
export function backupPhoto(photo: NewImportPhoto): NewImportPhoto {
  let url: URL
  try {
    url = new URL(photo.link)
  } catch {
    throw new RunnerError(`${photo.fileName} is not at an https address on the photos' host`)
  }
  if (!onPhotoHost(url, SHOPIFY_PHOTO_HOST)) throw new RunnerError(`${photo.fileName} is not at an https address on the photos' host`)
  return { ...photo, source: photo.link, format: 'JPG' }
}

/** A JPEG's width and height, from its first frame header (SOF0 to SOF15 but DHT, JPG and DAC), or null. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let at = 2
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return null
    const length = (bytes[at + 2] << 8) | bytes[at + 3]
    if (length < 2) return null
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 8 >= bytes.length) return null
      const height = (bytes[at + 5] << 8) | bytes[at + 6]
      const width = (bytes[at + 7] << 8) | bytes[at + 8]
      return width > 0 && height > 0 ? { width, height } : null
    }
    at += 2 + length
  }
  return null
}

/** A PNG's width and height, from its IHDR chunk, or null. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || signature.some((byte, i) => bytes[i] !== byte)) return null
  if (String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  return width > 0 && height > 0 ? { width, height } : null
}

/**
 * A photo's backup: its site path and its file under `public/`. Refused unless the path is one `displayAddress`
 * would show (`isBackupPath`, the one rule), so an odd handle or name from upstream fails the run, never writes.
 */
export function backupFile(pathname: string, type: 'jpg' | 'png'): { path: string; file: string } {
  const path = backupSitePath(pathname, type)
  if (!isBackupPath(path)) throw new RunnerError(`${pathname || 'a photo with no pathname'} would not be a backup's path`)
  return { path, file: `public${path}` }
}

/** What the backup keeps of an answer: its type's extension and its picture's size, or why not. */
function readAnswer(answer: { contentType: string; body: Uint8Array }): { type: 'jpg' | 'png'; width: number; height: number } {
  const type = answer.contentType === 'image/jpeg' ? 'jpg' : answer.contentType === 'image/png' ? 'png' : null
  if (type === null) throw new RunnerError(`the CDN answered ${answer.contentType}, not a JPEG or PNG`)
  const size = type === 'jpg' ? jpegSize(answer.body) : pngSize(answer.body)
  if (!size) throw new RunnerError(`the CDN answered something that is not a readable ${type === 'jpg' ? 'JPEG' : 'PNG'}`)
  return { type, ...size }
}

const NOTHING_HERE: Existing = { products: [], collectionHandles: new Set(), photoIds: new Set(), linkedProducts: 0 }

const sameBytes = (a: Uint8Array | null, b: Uint8Array) => a !== null && a.length === b.length && a.every((byte, i) => byte === b[i])

/**
 * Dry run unless `--apply`. Every photo of the catalog is fetched (the size is the answer's), then the first line
 * says what it is: `Dry run` or `Writing`, the count, the bytes. Over BACKUP_LIMIT_BYTES, or any photo not a
 * readable JPEG, stops the run before anything is written. A file already there with the same bytes is not
 * written again, nor the manifest.
 */
export async function runBackup(args: readonly string[], deps: BackupDeps): Promise<number> {
  if (args.some((arg) => arg !== '--apply')) throw new RunnerError('Usage: npx tsx scripts/backup-photos.ts [--apply]')
  const apply = args.includes('--apply')
  const plan = planImport(await deps.readShopify(), NOTHING_HERE, { link: true })
  const rows = plan.lines.flatMap((line) => (line.row ? [line.row] : []))

  const backups: { file: string; path: string; pathname: string; body: Uint8Array; width: number; height: number }[] = []
  let failure: string | null = null
  for (const row of rows) {
    for (const photo of row.photos) {
      try {
        const answer = await deps.fetchPhoto(backupPhoto(photo))
        const { type, width, height } = readAnswer(answer)
        const { path, file } = backupFile(photo.pathname, type)
        backups.push({ file, path, pathname: photo.pathname, body: answer.body, width, height })
      } catch (error) {
        failure = `${photo.fileName} of ${row.product.handle} could not be backed up: ${safeErrorLine(error, 'the CDN did not answer')}.`
        break
      }
    }
    if (failure) break
  }
  if (failure) {
    deps.log(failure)
    deps.log('Nothing was written.')
    return 1
  }

  const bytes = backups.reduce((n, b) => n + b.body.length, 0)
  deps.log(`${apply ? 'Writing' : 'Dry run'}: ${some(backups.length, 'photo')}, ${number(bytes)} bytes (${megabytes(bytes)}).`)
  if (bytes > BACKUP_LIMIT_BYTES) {
    deps.log(`That is over the ${BACKUP_LIMIT_BYTES / 1_000_000} MB the backup may take. Nothing was written.`)
    return 1
  }

  const manifest: PhotoBackupManifest = {}
  for (const b of [...backups].sort((x, y) => (x.pathname < y.pathname ? -1 : 1))) {
    manifest[b.pathname] = { path: b.path, width: b.width, height: b.height, bytes: b.body.length }
  }
  const manifestBody = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`)
  const changed = []
  for (const b of backups) if (!sameBytes(await deps.readFile(b.file), b.body)) changed.push(b)
  const manifestChanged = !sameBytes(await deps.readFile(MANIFEST_FILE), manifestBody)
  if (changed.length === 0 && !manifestChanged) {
    deps.log(`Nothing to write: every photo and the manifest are already there.`)
    return 0
  }
  const what = `${some(changed.length, 'photo')}${manifestChanged ? ' and the manifest' : ''}`
  if (!apply) {
    deps.log(`To write: ${what}. Under public/${BACKUP_FOLDER}/ and ${MANIFEST_FILE}. Add --apply to write.`)
    return 0
  }
  for (const b of changed) await deps.writeFile(b.file, b.body)
  if (manifestChanged) await deps.writeFile(MANIFEST_FILE, manifestBody)
  deps.log(`Wrote ${what}.`)
  return 0
}
