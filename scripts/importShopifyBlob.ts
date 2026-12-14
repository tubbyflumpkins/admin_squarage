/**
 * The Shopify import's one call to the photo store: `put`, to a fixed pathname with overwrite allowed, so a
 * second run puts the same bytes at the same address. The one place anything overwrites a file in the store
 * (the browser's uploads never do). Nothing here deletes, ever. `scripts/blobImports.ts` allows this file `put`
 * and nothing else.
 */
import { put } from '@vercel/blob'

// A store's read-write token, as Vercel gives it: the same shape src/catalog/blob.ts checks (that file is
// server-only, so a script cannot load it)
const READ_WRITE_TOKEN = /^vercel_blob_rw_[^_\s]+_\S+$/

/** The store's read-write token from the environment's value, or null when the store is not connected. */
export function photoStoreToken(value: string | undefined): string | null {
  const token = value?.trim()
  return token && READ_WRITE_TOKEN.test(token) ? token : null
}

// The import's pathnames and nothing else: catalog/shopify/<handle>/<file>, one folder, no dot folder. The one
// overwrite never reaches a file the browser uploaded
const IMPORT_PATH = /^catalog\/shopify\/(?!\.\.?\/)[^/]+\/(?!\.\.?$)[^/]+$/

/** A year: the files never change under one address but by this import writing the same bytes again. */
const CACHE_SECONDS = 365 * 24 * 60 * 60

/**
 * Puts one photo's bytes at `pathname` in the public store, with the content type its fetch answered, no random
 * suffix and overwrite allowed. Answers the file's address and pathname; throws for a pathname that is not
 * `catalog/shopify/<handle>/<file>`, when the store refuses, or when it answers for another pathname.
 */
export async function putImportPhoto(token: string, pathname: string, body: Uint8Array, contentType: string): Promise<{ url: string; pathname: string }> {
  if (!IMPORT_PATH.test(pathname)) throw new Error(`Refused: ${pathname} is not one of the import's pathnames.`)
  const blob = await put(pathname, Buffer.from(body), {
    access: 'public',
    token,
    contentType,
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: CACHE_SECONDS,
  })
  if (blob.pathname !== pathname) throw new Error(`The store put it at ${blob.pathname}.`)
  return { url: blob.url, pathname: blob.pathname }
}
