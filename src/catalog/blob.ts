import 'server-only'
import { BlobError, BlobNotFoundError, head } from '@vercel/blob'
import { handleUpload } from '@vercel/blob/client'
import { MAX_PHOTO_BYTES, PHOTO_TYPES } from './rules'

// The photo store: one public Vercel Blob store. The server's side of it lives here and only here: whether the
// store is connected, the client token the browser uploads with, and what the store says an address holds.
// The browser's upload call is in upload.ts. Nothing deletes a file from the store, ever: removing a photo or a
// product removes rows. (`handleUpload` is exported from the SDK's `client` entry, but it runs on the server.)

export { MAX_PHOTO_BYTES, PHOTO_TYPES }

// A store's read-write token, as Vercel gives it: `vercel_blob_rw_<store id>_<secret>`
const READ_WRITE_TOKEN = /^vercel_blob_rw_[^_\s]+_\S+$/

/** The store's read-write token, or null when the store is not connected here. */
function readWriteToken(): string | null {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim()
  return token && READ_WRITE_TOKEN.test(token) ? token : null
}

/**
 * Whether the photo store is connected: its read-write token is set. The client-upload handler signs the
 * browser's token with that token alone (no other credential the SDK knows will do), so without it nothing can
 * be uploaded, and the Photos card says so.
 */
export function photoStoreConfigured(): boolean {
  return readWriteToken() !== null
}

export type StoredPhoto = { url: string; pathname: string; contentType: string; bytes: number }

/**
 * What our store holds at this address: its pathname, type and size. Null when the store is not connected, the
 * address is not an https one, the store (asked with our token, so only our store answers) calls it malformed (any
 * host but its own), does not know it or answers for another address, or the file is not JPEG, PNG or WebP. Any
 * other failure of the store is thrown.
 */
export async function storedPhoto(url: string): Promise<StoredPhoto | null> {
  const token = readWriteToken()
  if (token === null || !isHttps(url)) return null
  let found: Awaited<ReturnType<typeof head>>
  try {
    found = await head(url, { token })
  } catch (error) {
    if (error instanceof BlobNotFoundError || notOurAddress(error)) return null
    throw error
  }
  if (found.url !== url || !(PHOTO_TYPES as readonly string[]).includes(found.contentType)) return null
  return { url: found.url, pathname: found.pathname, contentType: found.contentType, bytes: found.size }
}

// What the store answers for an address on any host but its own (another Blob store's too): its `bad_request`, which
// the SDK (2.9.0) turns into a plain BlobError with the store's words and keeps no code. So the handle is that exact
// class, not a subclass (each of those is another answer: unknown, suspended, rate limited…), and those exact words.
const MALFORMED = 'Vercel Blob: Url is malformed'
function notOurAddress(error: unknown): boolean {
  return error instanceof BlobError && Object.getPrototypeOf(error) === BlobError.prototype && error.message === MALFORMED
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

/** How long a client token is good for, from the moment it is issued. */
const UPLOAD_TOKEN_MS = 15 * 60 * 1000

/** What the browser's upload call sends to ask for a token (the SDK's own event), checked by the route first. */
export type UploadAsk = { pathname: string; clientPayload: string | null; multipart: boolean }

/**
 * A client token for one upload, to the pathname the route checked: JPEG, PNG or WebP, at most 25 MB, a random
 * suffix added by the store, never over a file already there, good for 15 minutes. No completion callback: it could not reach a
 * developer's machine, and the middleware refuses a request with no session; the browser records the photo
 * itself once the upload is done. Throws when the store is not connected (the route says so before asking).
 */
export async function issueUploadToken(request: Request, ask: UploadAsk): Promise<{ clientToken: string }> {
  const token = readWriteToken()
  if (token === null) throw new Error('The photo store is not connected.')
  const answer = await handleUpload({
    token,
    request,
    body: { type: 'blob.generate-client-token', payload: ask },
    onBeforeGenerateToken: async () => ({
      allowedContentTypes: [...PHOTO_TYPES],
      maximumSizeInBytes: MAX_PHOTO_BYTES,
      addRandomSuffix: true,
      allowOverwrite: false,
      // The SDK's default is an hour; 15 minutes covers a 25 MB file on a slow connection and a retry, and a token that leaks is good for little longer
      validUntil: Date.now() + UPLOAD_TOKEN_MS,
    }),
  })
  if (answer.type !== 'blob.generate-client-token') throw new Error('The photo store answered something else.')
  return { clientToken: answer.clientToken }
}
