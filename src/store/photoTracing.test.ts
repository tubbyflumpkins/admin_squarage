import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import nextConfig from '../../next.config'
import manifest from '@/catalog/photoBackup.json'

// The store's photo route reads public/photo-backup/ from the function's own disk at request time. On Vercel a file
// is there only when the build traced it into the function, so next.config.ts names the folder for that route, and
// this test checks it the way Next's build does (collect-build-traces.js: each key a picomatch glob, dot and
// contains, against the route's normalized app path; each value a glob from the project root).
const require = createRequire(import.meta.url)
const picomatch = require('next/dist/compiled/picomatch') as (glob: string | string[], options?: object) => (path: string) => boolean
const { normalizeAppPath } = require('next/dist/shared/lib/router/utils/app-paths') as { normalizeAppPath: (route: string) => string }

const ROUTE_ENTRY = '/app/api/store/photo/[id]/route'
const root = join(__dirname, '..', '..')

function includesFor(route: string): string[] {
  const includes = nextConfig.outputFileTracingIncludes ?? {}
  return Object.keys(includes).filter((key) => picomatch(key, { dot: true, contains: true })(route)).flatMap((key) => includes[key])
}

describe('the store photo route carries the photo backup on Vercel', () => {
  const route = normalizeAppPath(ROUTE_ENTRY.replace(/^\/app/, ''))

  it('the route file is where the entry says', () => {
    expect(existsSync(join(root, 'src', ROUTE_ENTRY, '..', 'route.ts'))).toBe(true)
    expect(route).toBe('/api/store/photo/[id]')
  })

  it('names a glob for the route that holds every file in the manifest', () => {
    const globs = includesFor(route).map((glob) => glob.replace(/^\.\//, ''))
    expect(globs.length).toBeGreaterThan(0)
    const isIncluded = picomatch(globs, { dot: true })
    const files = Object.values(manifest).map((entry) => `public${entry.path}`)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      expect(existsSync(join(root, file)), file).toBe(true)
      expect(isIncluded(file), file).toBe(true)
    }
  })

  it('gives the backup to no other route', () => {
    expect(includesFor('/api/store/catalog')).toEqual([])
    expect(includesFor('/products/[id]')).toEqual([])
  })
})
