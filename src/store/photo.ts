import { createRateLimit } from '@/lib/rateLimit'
import type { PhotoBackupManifest } from '@/catalog/photoDisplay'
import { backupFileFor, PHOTO_ID } from './photoFile'

// GET /api/store/photo/<id>: the decision, branch by branch. Pure of the database, the disk and the environment:
// the route hands in the lookup and the file reader, so a test needs neither. The one rule of this public route:
// a photo is served only when the lookup finds it, and the lookup finds only a photo of a product On the website.

export type PhotoDeps = {
  /** The photo's import pathname, or null when there is no such photo or its product is not On the website. */
  lookup: (id: string) => Promise<string | null>
  /** The backup file at a site path under public/, or null when it is not there. */
  read: (sitePath: string) => Promise<Uint8Array | null>
  backup: boolean
  manifest: PhotoBackupManifest
  now: () => Date
  log: (line: string) => void
}

export type PhotoAnswer = { status: number; body: Uint8Array | string; headers: Record<string, string> }

/** A week: a photo taken off the website stops being served from caches within days. */
export const PHOTO_CACHE = 'public, max-age=604800'
/**
 * Photos asked for per address in a minute. A page of the site holds at most a few dozen and the 134 of the whole
 * catalog make 134 asks at one size; its optimizer may ask each at three widths (about 400). 1200 is a page load
 * three times over, and a flood of ids from one address is still cut short.
 */
export const PHOTOS_PER_MINUTE = 1200

const gone = (status: number, text: string): PhotoAnswer => ({ status, body: text, headers: { 'Cache-Control': 'no-store' } })

export function createPhotoHandler() {
  const limit = createRateLimit({ max: PHOTOS_PER_MINUTE })
  return async function servePhoto(input: { id: string; ip: string }, deps: PhotoDeps): Promise<PhotoAnswer> {
    // A malformed id reads nothing: no query, no file, and it costs no count
    if (!PHOTO_ID.test(input.id)) return gone(404, 'Not found')
    if (!limit.allow(input.ip, deps.now().getTime())) return { ...gone(429, 'Slow down'), headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' } }
    try {
      const pathname = await deps.lookup(input.id)
      if (pathname === null) return gone(404, 'Not found')
      const file = backupFileFor(pathname, { backup: deps.backup, manifest: deps.manifest })
      if (!file) return gone(404, 'Not found')
      const bytes = await deps.read(file.sitePath)
      if (!bytes) return gone(404, 'Not found')
      // No cookie and nothing from the request: the bytes, their type, and a week's cache
      return {
        status: 200,
        body: bytes,
        headers: {
          'Content-Type': file.contentType,
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': PHOTO_CACHE,
          'X-Content-Type-Options': 'nosniff',
        },
      }
    } catch {
      deps.log('Store photo: could not serve a photo')
      return gone(503, 'Try again')
    }
  }
}
