import { photoStoreToken, putImportPhoto } from './importShopifyBlob'

// The SDK stood in: no test calls the photo store. Held here rather than imported, so this file never imports the SDK
const put = vi.hoisted(() => vi.fn())
vi.mock('@vercel/blob', () => ({ put }))
type PutResult = { url: string; pathname: string }

test('the store is connected only by a read-write token of its shape', () => {
  expect(photoStoreToken('vercel_blob_rw_store1_secret')).toBe('vercel_blob_rw_store1_secret')
  expect(photoStoreToken('  vercel_blob_rw_store1_secret\n')).toBe('vercel_blob_rw_store1_secret')
  for (const value of [undefined, '', 'secret', 'vercel_blob_rw_', 'vercel_blob_ro_store1_secret']) expect(photoStoreToken(value)).toBeNull()
})

test('a photo is put public at its fixed pathname, with our token, its fetched type, no suffix, overwrite allowed and a long cache', async () => {
  put.mockResolvedValue({ url: 'https://store.example/catalog/shopify/a/1-a.png', pathname: 'catalog/shopify/a/1-a.png' } satisfies PutResult)
  const body = new Uint8Array([1, 2, 3])
  expect(await putImportPhoto('vercel_blob_rw_store1_secret', 'catalog/shopify/a/1-a.png', body, 'image/png')).toEqual({
    url: 'https://store.example/catalog/shopify/a/1-a.png',
    pathname: 'catalog/shopify/a/1-a.png',
  })
  const [pathname, sent, options] = put.mock.calls[0]
  expect(pathname).toBe('catalog/shopify/a/1-a.png')
  expect([...(sent as Buffer)]).toEqual([1, 2, 3])
  expect(options).toEqual({
    access: 'public',
    token: 'vercel_blob_rw_store1_secret',
    contentType: 'image/png',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 31_536_000,
  })
})

test('a store answering for another pathname is a failure', async () => {
  put.mockResolvedValue({ url: 'https://store.example/x', pathname: 'catalog/shopify/a/1-a-Xyz.png' } satisfies PutResult)
  await expect(putImportPhoto('vercel_blob_rw_store1_secret', 'catalog/shopify/a/1-a.png', new Uint8Array([1]), 'image/png')).rejects.toThrow('The store put it at catalog/shopify/a/1-a-Xyz.png.')
})

test.each([
  ['outside the import', 'catalog/abc/a.png'],
  ['the top of the store', 'a.png'],
  ['no product folder', 'catalog/shopify/a.png'],
  ['a folder deeper', 'catalog/shopify/a/b/1-a.png'],
  ['a climb out', 'catalog/shopify/../1-a.png'],
  ['a dot folder', 'catalog/shopify/./1-a.png'],
  ['a dot file', 'catalog/shopify/a/..'],
  ['a leading slash', '/catalog/shopify/a/1-a.png'],
])('the one overwrite is refused at any other pathname: %s', async (_, pathname) => {
  put.mockClear()
  await expect(putImportPhoto('vercel_blob_rw_store1_secret', pathname, new Uint8Array([1]), 'image/png')).rejects.toThrow(`Refused: ${pathname} is not one of the import's pathnames.`)
  expect(put).not.toHaveBeenCalled()
})
