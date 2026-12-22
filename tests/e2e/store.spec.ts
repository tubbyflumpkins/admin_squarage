import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { E2E_BACKUP_ENV, E2E_NO_PUBLISHABLE_PORT, E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { deleteCollectionsNamed, deleteProductsNamed, e2eDatabase as database } from './database'

// The website's feed and photo route (src/store). The rows are inserted straight into the tests' database, titled
// "E2E store: …", their collection's handle starting "e2e-store-", and deleted after the spec. Every request here
// has no session: the routes are public and answer for themselves. A photo's file is found through the repo
// backup's manifest, so each row borrows an imported photo's pathname (the second server has the backup on).
// Run against the second server (the backup on, its own photo origin), which has no other use here
test.use({ baseURL: `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}` })
const PREFIX = 'E2E store: '
const HANDLE_PREFIX = 'e2e-store-'
async function cleanUp() {
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
}
test.beforeAll(cleanUp)
test.afterAll(cleanUp)

const manifest = JSON.parse(readFileSync('src/catalog/photoBackup.json', 'utf8')) as Record<string, { path: string; bytes: number; width: number; height: number }>
const [pathname, backup] = Object.entries(manifest)[0]

test('the feed holds the product On the website and not the one off it; each photo is answered, or 404, by the same rule', async ({ request }) => {
  const collection = crypto.randomUUID()
  const on = { product: crypto.randomUUID(), variant: crypto.randomUUID(), photo: crypto.randomUUID(), handle: `${HANDLE_PREFIX}on-${crypto.randomUUID().slice(0, 8)}` }
  const off = { product: crypto.randomUUID(), variant: crypto.randomUUID(), photo: crypto.randomUUID(), handle: `${HANDLE_PREFIX}off-${crypto.randomUUID().slice(0, 8)}` }
  await database()`insert into catalog_collections (id, handle, title) values (${collection}, ${`${HANDLE_PREFIX}c-${collection.slice(0, 8)}`}, ${`${PREFIX}collection`})`
  for (const [row, onWebsite] of [[on, true], [off, false]] as const) {
    await database()`insert into catalog_products (id, handle, title, on_website, collection_id) values (${row.product}, ${row.handle}, ${`${PREFIX}${row.handle}`}, ${onWebsite}, ${collection})`
    await database()`insert into catalog_variants (id, product_id, price_cents) values (${row.variant}, ${row.product}, 12300)`
    await database()`insert into catalog_photos (id, product_id, url, pathname, width, height, content_type, bytes, variant_id)
      values (${row.photo}, ${row.product}, 'https://photos.e2e.invalid/x.jpg', ${pathname}, 10, 10, 'image/jpeg', 100, ${row.variant})`
  }

  // the secret: none and a wrong one are 401, whatever else is asked
  expect((await request.get('/api/store/catalog')).status()).toBe(401)
  expect((await request.get('/api/store/catalog', { headers: { Authorization: 'Bearer wrong' } })).status()).toBe(401)
  const answer = await request.get('/api/store/catalog', { headers: { Authorization: `Bearer ${E2E_STORE_API_SECRET}` } })
  expect(answer.status()).toBe(200)
  const feed = (await answer.json()) as { products: Array<{ handle: string; variants: Array<{ priceCents: number }>; images: Array<{ id: string; src: string; width: number; height: number }> }> }
  expect(feed.products.find((p) => p.handle === off.handle)).toBeUndefined()
  const ours = feed.products.find((p) => p.handle === on.handle)!
  expect(ours.variants.map((v) => v.priceCents)).toEqual([12300])
  // the address is built from the id on the fixed origin, and carries the backup copy's own size
  expect(ours.images).toEqual([expect.objectContaining({ id: on.photo, src: `${E2E_BACKUP_ENV.STORE_PHOTO_ORIGIN}/api/store/photo/${on.photo}`, width: backup.width, height: backup.height })])

  // the photo: served to a caller with no session, as an image, with no cookie
  const served = await request.get(`/api/store/photo/${on.photo}`)
  expect(served.status()).toBe(200)
  expect(served.headers()['content-type']).toMatch(/^image\/(jpeg|png)$/)
  expect(served.headers()['cache-control']).toBe('public, max-age=604800')
  expect(served.headers()['set-cookie']).toBeUndefined()
  expect((await served.body()).length).toBe(backup.bytes)

  // a photo of the product that is off the website, an unknown id, and ids that are not ids: 404
  expect((await request.get(`/api/store/photo/${off.photo}`)).status()).toBe(404)
  expect((await request.get(`/api/store/photo/${crypto.randomUUID()}`)).status()).toBe(404)
  for (const bad of ['not-a-photo', '..%2f..%2fetc', `${on.photo}x`]) expect((await request.get(`/api/store/photo/${bad}`)).status(), bad).toBe(404)
})
