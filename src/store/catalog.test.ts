import { createCatalogHandler, CACHE_MS, type CatalogDeps } from './catalog'
import { bearerMatches } from './auth'
import { storeOrigin } from './origin'
import { backupFileFor, PHOTO_ID } from './photoFile'
import type { FeedRows } from './feed'

const T = new Date('2026-11-01T00:00:00Z')
const rows: FeedRows = {
  collections: [],
  products: [{ id: 'p1', handle: 'h', title: 'T', description: '', productType: '', tags: [], sizeText: '', optionNames: [], collectionId: null, createdAt: T, updatedAt: T }],
  variants: [{ id: 'v1', productId: 'p1', optionValues: [], priceCents: 1, forSale: true }],
  photos: [],
}

function deps(over: Partial<CatalogDeps> = {}): CatalogDeps & { reads: number; logs: string[] } {
  const state = { reads: 0, logs: [] as string[] }
  return Object.assign(state, {
    read: async () => { state.reads++; return rows },
    secret: 'right-secret',
    origin: 'https://admin.test',
    backup: false,
    manifest: {},
    now: () => new Date('2026-12-16T10:00:00Z'),
    log: (line: string) => { state.logs.push(line) },
    ...over,
  })
}
const bearer = (s: string) => `Bearer ${s}`

test('no header and a wrong secret are 401; the right one is 200 with the feed', async () => {
  const handle = createCatalogHandler()
  const d = deps()
  expect((await handle({ authorization: null, ip: 'a' }, d)).status).toBe(401)
  expect((await handle({ authorization: bearer('wrong'), ip: 'a' }, d)).status).toBe(401)
  expect((await handle({ authorization: 'right-secret', ip: 'a' }, d)).status).toBe(401)
  expect(d.reads).toBe(0)
  const ok = await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)
  expect(ok.status).toBe(200)
  expect((ok.body as { products: unknown[] }).products).toHaveLength(1)
})

test('with the secret unset or empty, everyone is 401, even one who sends an empty bearer', async () => {
  for (const secret of [undefined, '']) {
    const handle = createCatalogHandler()
    for (const authorization of [null, 'Bearer ', 'Bearer', bearer('x'), bearer('undefined')]) {
      expect((await handle({ authorization, ip: 'a' }, deps({ secret }))).status).toBe(401)
    }
  }
})

test('the answer is kept 60 seconds, then read again', async () => {
  const handle = createCatalogHandler()
  let at = Date.parse('2026-12-16T10:00:00Z')
  const d = deps({ now: () => new Date(at) })
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)
  at += CACHE_MS - 1
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)
  expect(d.reads).toBe(1)
  at += 2
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)
  expect(d.reads).toBe(2)
})

test('a failed read is 503 retry, logged once as a fixed line with no row data or error text', async () => {
  const handle = createCatalogHandler()
  const d = deps({ read: async () => { throw new Error('select * from x where email = secret@example.com') } })
  const answer = await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)
  expect(answer).toEqual({ status: 503, body: { problem: 'retry' } })
  expect(d.logs).toEqual(['Store feed: could not read the catalog'])
})

test('a failure is not kept: the next ask reads again and a good answer replaces nothing bad', async () => {
  const handle = createCatalogHandler()
  let fail = true
  const d = deps({ read: async () => { if (fail) throw new Error('x'); return rows } })
  expect((await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)).status).toBe(503)
  fail = false
  expect((await handle({ authorization: bearer('right-secret'), ip: 'a' }, d)).status).toBe(200)
})

test('the cache is per origin', async () => {
  const handle = createCatalogHandler()
  const a = deps({ origin: 'https://one.test' })
  const b = deps({ origin: 'https://two.test' })
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, a)
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, b)
  expect(a.reads + b.reads).toBe(2)
})

test('an address over 120 a minute is 429, and wrong guesses count too', async () => {
  const handle = createCatalogHandler()
  const d = deps()
  let last = 0
  for (let i = 0; i < 121; i++) last = (await handle({ authorization: bearer('nope'), ip: 'z' }, d)).status
  expect(last).toBe(429)
  expect((await handle({ authorization: bearer('right-secret'), ip: 'other' }, d)).status).toBe(200)
})

test('bearerMatches wants the exact scheme and secret', () => {
  expect(bearerMatches('Bearer abc', 'abc')).toBe(true)
  expect(bearerMatches('bearer abc', 'abc')).toBe(false)
  expect(bearerMatches('Bearer abcd', 'abc')).toBe(false)
  expect(bearerMatches('Bearer abc', '')).toBe(false)
  expect(bearerMatches('Bearer abc', undefined)).toBe(false)
  expect(bearerMatches('Bearer   ', '   ')).toBe(false)
  expect(bearerMatches('Bearer  ', ' \n')).toBe(false)
  expect(bearerMatches('Bearer abc', 'abc\n')).toBe(true)
  expect(bearerMatches(null, 'abc')).toBe(false)
})

test('the photo origin is STORE_PHOTO_ORIGIN as an origin, and nothing else: never a guess', () => {
  expect(storeOrigin('https://img.test/')).toBe('https://img.test')
  expect(storeOrigin('https://img.test/path?q=1')).toBe('https://img.test')
  expect(storeOrigin('http://127.0.0.1:3100')).toBe('http://127.0.0.1:3100')
  for (const bad of [undefined, '', '  ', 'not an address', 'javascript:alert(1)', 'https://user:pw@img.test']) expect(storeOrigin(bad), String(bad)).toBeNull()
})

test('with the backup on and no photo origin the feed is 503 retry, logged once naming the variable, and nothing is read', async () => {
  const d = deps({ backup: true, origin: null })
  const answer = await createCatalogHandler()({ authorization: bearer('right-secret'), ip: 'a' }, d)
  expect(answer).toEqual({ status: 503, body: { problem: 'retry' } })
  expect(d.logs).toEqual(['Store feed: STORE_PHOTO_ORIGIN is not set, so photo addresses cannot be built'])
  expect(d.reads).toBe(0)
})

test('with the backup off the origin is not needed: photos are the stored addresses', async () => {
  expect((await createCatalogHandler()({ authorization: bearer('right-secret'), ip: 'a' }, deps({ backup: false, origin: null }))).status).toBe(200)
})

test('a caller without the secret never learns the origin is missing: 401 first', async () => {
  const d = deps({ backup: true, origin: null })
  expect((await createCatalogHandler()({ authorization: null, ip: 'a' }, d)).status).toBe(401)
  expect(d.logs).toEqual([])
})

test('a backup file is found only with the backup on and the manifest holding the pathname itself', () => {
  const manifest = { 'a/b.png': { path: '/photo-backup/a/b.png.jpg', width: 1, height: 1, bytes: 1 }, 'c.png': { path: '/photo-backup/c.png.png', width: 1, height: 1, bytes: 1 } }
  expect(backupFileFor('a/b.png', { backup: true, manifest })).toEqual({ sitePath: '/photo-backup/a/b.png.jpg', contentType: 'image/jpeg' })
  expect(backupFileFor('c.png', { backup: true, manifest })?.contentType).toBe('image/png')
  expect(backupFileFor('a/b.png', { backup: false, manifest })).toBeNull()
  expect(backupFileFor('toString', { backup: true, manifest })).toBeNull()
  expect(backupFileFor('nope', { backup: true, manifest })).toBeNull()
  expect(backupFileFor('x', { backup: true, manifest: { x: { path: '/photo-backup/../../.env.local', width: 1, height: 1, bytes: 1 } } })).toBeNull()
})

test('a photo id is plain characters only', () => {
  expect(PHOTO_ID.test('cb02c751-94da-4af9-a724-2cae695749bf')).toBe(true)
  for (const bad of ['', '../x', 'a/b', 'a.b', '%2e', 'a b', 'x'.repeat(256), 'cb02c751-94da-4af9-a724-2cae695749bf\n', 'not-a-photo']) expect(PHOTO_ID.test(bad), bad).toBe(false)
})

test('the cache keeps at most eight origins', async () => {
  const handle = createCatalogHandler()
  const first = deps({ origin: 'https://o0.test' })
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, first)
  for (let i = 1; i <= 8; i++) await handle({ authorization: bearer('right-secret'), ip: 'a' }, deps({ origin: `https://o${i}.test` }))
  // the first origin was pushed out, so it reads again
  await handle({ authorization: bearer('right-secret'), ip: 'a' }, first)
  expect(first.reads).toBe(2)
})
