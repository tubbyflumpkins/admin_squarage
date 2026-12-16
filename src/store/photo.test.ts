import { createPhotoHandler, PHOTO_CACHE, PHOTOS_PER_MINUTE, type PhotoDeps } from './photo'

const ID = 'cb02c751-94da-4af9-a724-2cae695749bf'
const manifest = {
  'catalog/shopify/a/1-one.png': { path: '/photo-backup/catalog/shopify/a/1-one.png.jpg', width: 1, height: 1, bytes: 3 },
  'catalog/shopify/a/2-two.png': { path: '/photo-backup/catalog/shopify/a/2-two.png.png', width: 1, height: 1, bytes: 3 },
}

// A stand-in for the lookup: it knows only photos of products On the website, as the real one does
function deps(over: Partial<PhotoDeps> = {}) {
  const seen = { lookups: [] as string[], reads: [] as string[], logs: [] as string[] }
  const d: PhotoDeps = {
    lookup: async (id) => { seen.lookups.push(id); return id === ID ? 'catalog/shopify/a/1-one.png' : null },
    read: async (path) => { seen.reads.push(path); return new Uint8Array([1, 2, 3]) },
    backup: true,
    manifest,
    now: () => new Date('2026-12-16T10:00:00Z'),
    log: (line) => { seen.logs.push(line) },
    ...over,
  }
  return { d, seen }
}

test('a photo of a product On the website is served with its type, a week of cache, nosniff and no cookie', async () => {
  const { d, seen } = deps()
  const answer = await createPhotoHandler()({ id: ID, ip: 'a' }, d)
  expect(answer.status).toBe(200)
  expect(answer.body).toEqual(new Uint8Array([1, 2, 3]))
  expect(answer.headers).toEqual({ 'Content-Type': 'image/jpeg', 'Content-Length': '3', 'Cache-Control': PHOTO_CACHE, 'X-Content-Type-Options': 'nosniff' })
  expect(PHOTO_CACHE).toBe('public, max-age=604800')
  expect(Object.keys(answer.headers).map((k) => k.toLowerCase())).not.toContain('set-cookie')
  expect(seen.reads).toEqual(['/photo-backup/catalog/shopify/a/1-one.png.jpg'])
})

test('a png backup is served as a png', async () => {
  const { d } = deps({ lookup: async () => 'catalog/shopify/a/2-two.png' })
  expect((await createPhotoHandler()({ id: ID, ip: 'a' }, d)).headers['Content-Type']).toBe('image/png')
})

test('a photo the lookup does not find (off the website, or no such photo) is 404, and no file is read', async () => {
  const { d, seen } = deps()
  const answer = await createPhotoHandler()({ id: '00000000-0000-0000-0000-000000000000', ip: 'a' }, d)
  expect(answer.status).toBe(404)
  expect(answer.headers['Cache-Control']).toBe('no-store')
  expect(seen.reads).toEqual([])
})

test('a malformed id is 404 before any lookup or read', async () => {
  const { d, seen } = deps()
  const handle = createPhotoHandler()
  for (const id of ['', '../x', 'a.b', 'not-a-photo', `${ID}x`, 'x'.repeat(300), `${ID}\n`]) expect((await handle({ id, ip: 'a' }, d)).status, id).toBe(404)
  expect(seen.lookups).toEqual([])
  expect(seen.reads).toEqual([])
})

test('a file that is missing is 404; a failing lookup is 503 with one fixed log line', async () => {
  expect((await createPhotoHandler()({ id: ID, ip: 'a' }, deps({ read: async () => null }).d)).status).toBe(404)
  const { d, seen } = deps({ lookup: async () => { throw new Error('select * from x where secret = 1') } })
  const answer = await createPhotoHandler()({ id: ID, ip: 'a' }, d)
  expect(answer.status).toBe(503)
  expect(answer.body).toBe('Try again')
  expect(seen.logs).toEqual(['Store photo: could not serve a photo'])
})

test('with the backup off, or a photo the manifest lacks, nothing is served from here', async () => {
  const off = deps({ backup: false })
  expect((await createPhotoHandler()({ id: ID, ip: 'a' }, off.d)).status).toBe(404)
  expect(off.seen.reads).toEqual([])
  expect((await createPhotoHandler()({ id: ID, ip: 'a' }, deps({ lookup: async () => 'catalog/uploaded.jpg' }).d)).status).toBe(404)
})

test('past the minute\'s allowance an address is 429; another address is not', async () => {
  const handle = createPhotoHandler()
  const { d } = deps()
  let last = 0
  for (let i = 0; i <= PHOTOS_PER_MINUTE; i++) last = (await handle({ id: ID, ip: 'z' }, d)).status
  expect(last).toBe(429)
  expect((await handle({ id: ID, ip: 'other' }, d)).status).toBe(200)
})
