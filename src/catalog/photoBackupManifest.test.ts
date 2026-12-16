import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import committed from './photoBackup.json'
import { displayAddress, type PhotoBackupManifest } from './photoDisplay'

// The committed manifest, as PHOTO_BACKUP=on reads it: an entry displayAddress would not show would fall back to
// the stored address in silence, which is the blocked store's
const manifest = committed as PhotoBackupManifest
const entries = Object.entries(manifest)

test('the committed manifest has an entry for each imported photo, keyed by its import pathname', () => {
  expect(entries.length).toBe(134)
  for (const [pathname] of entries) expect(pathname).toMatch(/^catalog\/shopify\/[a-z0-9-]+\/\d+-[a-z0-9._-]+\.(?:png|jpe?g)$/)
})

test('every committed entry is shown with the backup on: displayAddress gives its path, never the stored address', () => {
  const stored = 'https://store.invalid/stored'
  const refused = entries.filter(([pathname, entry]) => displayAddress({ url: stored, pathname }, { backup: true }, manifest) !== entry.path)
  expect(refused.map(([pathname]) => pathname)).toEqual([])
})

test('every committed entry names a file in public/ of its size', () => {
  const missing = entries.filter(([, entry]) => {
    const file = join(process.cwd(), 'public', entry.path)
    return !existsSync(file) || statSync(file).size !== entry.bytes
  })
  expect(missing.map(([pathname]) => pathname)).toEqual([])
})
