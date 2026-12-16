import { buildFeed, type Feed, type FeedRows } from './feed'
import { bearerMatches } from './auth'
import { createRateLimit } from '@/lib/rateLimit'
import type { PhotoBackupManifest } from '@/catalog/photoDisplay'

// GET /api/store/catalog: the answer, branch by branch. Pure of the database and the environment: the route
// hands in a reader and the settings, so a test never needs either.

export type CatalogDeps = {
  /** Reads the rows of the products On the website. Throws on any failure. */
  read: () => Promise<FeedRows>
  secret: string | undefined
  /** From storeOrigin: null when STORE_PHOTO_ORIGIN is unset or not an address. Needed only while the backup is on. */
  origin: string | null
  backup: boolean
  manifest: PhotoBackupManifest
  now: () => Date
  log: (line: string) => void
}

export type CatalogAnswer = { status: number; body: unknown; headers?: Record<string, string> }

/** How long the server keeps an answer. */
export const CACHE_MS = 60_000

/** One instance's cache and rate limit. The route makes one; a test makes its own. */
export function createCatalogHandler() {
  // 120 a minute per address: the site's server asks once a minute or so and caches the answer
  const limit = createRateLimit({ max: 120 })
  // the feed holds photo addresses built on the origin, so the cache is per origin and per backup switch
  const cache = new Map<string, { at: number; feed: Feed }>()

  return async function handle(input: { authorization: string | null; ip: string }, deps: CatalogDeps): Promise<CatalogAnswer> {
    const now = deps.now()
    // A wrong secret is counted too, so guessing is slowed; the check itself never depends on the count
    if (!limit.allow(input.ip, now.getTime())) return { status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } }
    if (!bearerMatches(input.authorization, deps.secret)) return { status: 401, body: { problem: 'unauthorized' } }

    // Admin's own photo addresses need a fixed origin; without one the feed would carry a guess, so it says retry
    if (deps.backup && deps.origin === null) {
      deps.log('Store feed: STORE_PHOTO_ORIGIN is not set, so photo addresses cannot be built')
      return { status: 503, body: { problem: 'retry' } }
    }
    const key = `${deps.origin}|${deps.backup ? 'backup' : 'store'}`
    const held = cache.get(key)
    if (held && now.getTime() - held.at < CACHE_MS) return { status: 200, body: held.feed }
    try {
      const feed = buildFeed(await deps.read(), { origin: deps.origin ?? '', backup: deps.backup, manifest: deps.manifest, now })
      // One entry per origin the variable can name: a few. A cap keeps even a changing value from growing it.
      if (!cache.has(key) && cache.size >= 8) cache.delete(cache.keys().next().value as string)
      cache.set(key, { at: now.getTime(), feed })
      return { status: 200, body: feed }
    } catch {
      // Never the error's message or a row: a query's parameters can sit in it
      deps.log('Store feed: could not read the catalog')
      return { status: 503, body: { problem: 'retry' } }
    }
  }
}
