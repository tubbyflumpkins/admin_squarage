// The SDK is stood in: these tests never reach the store. `head` answers what a test queues; `handleUpload`
// hands back the options it was given, so a test reads what the token would allow.
const sdk = vi.hoisted(() => {
  // As the SDK has them: every error of the store is a BlobError, its message prefixed; a not-found is a subclass
  class BlobError extends Error {
    constructor(message: string) {
      super(`Vercel Blob: ${message}`)
    }
  }
  class BlobNotFoundError extends BlobError {
    constructor() {
      super('The requested blob does not exist')
    }
  }
  class BlobUnknownError extends BlobError {
    constructor() {
      super('Unknown error, please visit https://vercel.com/help.')
    }
  }
  return { BlobError, BlobNotFoundError, BlobUnknownError, head: vi.fn(), handleUpload: vi.fn() }
})
vi.mock('@vercel/blob', () => ({ head: sdk.head, BlobError: sdk.BlobError, BlobNotFoundError: sdk.BlobNotFoundError }))
vi.mock('@vercel/blob/client', () => ({ handleUpload: sdk.handleUpload }))

import { MAX_PHOTO_BYTES, PHOTO_TYPES, issueUploadToken, photoStoreConfigured, storedPhoto } from './blob'

// Shaped as the store's read-write tokens are (the store's id is the fourth part); invented, never a real one
// Built from its prefix and the rest, so the secret scan (scripts/secretScan.ts) finds no token in this file
const TOKEN = 'vercel_blob_rw_' + 'TestStore123_invented0secret'
const URL_IN_STORE = 'https://teststore123.public.blob.vercel-storage.com/catalog/p1/desk-Ab12Cd.jpg'

function stored(over: Record<string, unknown> = {}) {
  return {
    url: URL_IN_STORE,
    downloadUrl: `${URL_IN_STORE}?download=1`,
    pathname: 'catalog/p1/desk-Ab12Cd.jpg',
    size: 1_234_567,
    contentType: 'image/jpeg',
    contentDisposition: 'inline',
    cacheControl: 'public, max-age=2592000',
    uploadedAt: new Date(),
    etag: '"e1"',
    ...over,
  }
}

beforeEach(() => {
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', TOKEN)
  sdk.head.mockReset()
  sdk.handleUpload.mockReset()
})
afterEach(() => vi.unstubAllEnvs())

test('PHOTO_TYPES and MAX_PHOTO_BYTES are the rules', () => {
  expect(PHOTO_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp'])
  expect(MAX_PHOTO_BYTES).toBe(25 * 1024 * 1024)
})

describe('photoStoreConfigured', () => {
  test("configured: the store's read-write token is set", () => {
    expect(photoStoreConfigured()).toBe(true)
  })

  test('not configured: no token, a blank one, or one with no store in it (the client-upload handler takes nothing else)', () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', undefined)
    expect(photoStoreConfigured()).toBe(false)
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '  ')
    expect(photoStoreConfigured()).toBe(false)
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'vercel_blob_rw__x')
    expect(photoStoreConfigured()).toBe(false)
    // OIDC reaches the store for a read, but the client token is signed with the read-write token alone
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', undefined)
    vi.stubEnv('VERCEL_OIDC_TOKEN', 'an-oidc-token')
    vi.stubEnv('BLOB_STORE_ID', 'store_TestStore123')
    expect(photoStoreConfigured()).toBe(false)
  })
})

describe('storedPhoto', () => {
  test('a file in our store: asked with our token, its address, pathname, type and size', async () => {
    sdk.head.mockResolvedValue(stored())
    expect(await storedPhoto(URL_IN_STORE)).toEqual({ url: URL_IN_STORE, pathname: 'catalog/p1/desk-Ab12Cd.jpg', contentType: 'image/jpeg', bytes: 1_234_567 })
    expect(sdk.head.mock.calls).toEqual([[URL_IN_STORE, { token: TOKEN }]])
  })

  test('an address the store does not know is null; any other failure of the store is thrown on', async () => {
    sdk.head.mockRejectedValue(new sdk.BlobNotFoundError())
    expect(await storedPhoto(URL_IN_STORE)).toBeNull()
    sdk.head.mockRejectedValue(new Error('service unavailable'))
    await expect(storedPhoto(URL_IN_STORE)).rejects.toThrow('service unavailable')
  })

  test("an address the store calls malformed (any host but ours, another Blob store's too) is null: not ours", async () => {
    sdk.head.mockRejectedValue(new sdk.BlobError('Url is malformed'))
    expect(await storedPhoto('https://example.com/catalog/p1/desk.jpg')).toBeNull()
  })

  test("any other store error is thrown on, even one whose words are the same but not the SDK's own malformed answer", async () => {
    sdk.head.mockRejectedValue(new sdk.BlobError('Bad request'))
    await expect(storedPhoto(URL_IN_STORE)).rejects.toThrow('Bad request')
    // A subclass is another answer of the store (unknown, suspended, …), whatever it says
    const unknown = new sdk.BlobUnknownError()
    Object.defineProperty(unknown, 'message', { value: 'Vercel Blob: Url is malformed' })
    sdk.head.mockRejectedValue(unknown)
    await expect(storedPhoto(URL_IN_STORE)).rejects.toBe(unknown)
    sdk.head.mockRejectedValue(new Error('Vercel Blob: Url is malformed'))
    await expect(storedPhoto(URL_IN_STORE)).rejects.toThrow('Url is malformed')
  })

  test('the store answering for another address is null: the address must be the one asked about', async () => {
    sdk.head.mockResolvedValue(stored({ url: 'https://teststore123.public.blob.vercel-storage.com/catalog/p1/other.jpg' }))
    expect(await storedPhoto(URL_IN_STORE)).toBeNull()
  })

  test('a file that is not JPEG, PNG or WebP is null', async () => {
    sdk.head.mockResolvedValue(stored({ contentType: 'image/svg+xml' }))
    expect(await storedPhoto(URL_IN_STORE)).toBeNull()
  })

  test('anything but an https address is null without asking: a bare pathname, http, javascript', async () => {
    for (const url of ['catalog/p1/desk-Ab12Cd.jpg', '/catalog/p1/desk.jpg', 'http://teststore123.public.blob.vercel-storage.com/x.jpg', 'javascript:alert(1)', 'not a url']) {
      expect(await storedPhoto(url)).toBeNull()
    }
    expect(sdk.head).not.toHaveBeenCalled()
  })

  test('with no store configured it is null without asking', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', undefined)
    expect(await storedPhoto(URL_IN_STORE)).toBeNull()
    expect(sdk.head).not.toHaveBeenCalled()
  })
})

describe('issueUploadToken', () => {
  const payload = { pathname: 'catalog/p1/desk.jpg', clientPayload: null, multipart: false }
  const request = new Request('http://127.0.0.1/api/catalog/upload', { method: 'POST' })

  test('a client token for that pathname only: our token, JPEG, PNG or WebP, at most 25 MB, a random suffix, never an overwrite, no callback, good for 15 minutes', async () => {
    const issued = new Date('2026-12-14T10:00:00Z')
    vi.useFakeTimers({ now: issued })
    try {
      sdk.handleUpload.mockResolvedValue({ type: 'blob.generate-client-token', clientToken: 'client-token' })
      expect(await issueUploadToken(request, payload)).toEqual({ clientToken: 'client-token' })
      const [[options]] = sdk.handleUpload.mock.calls
      expect(options.token).toBe(TOKEN)
      expect(options.request).toBe(request)
      expect(options.body).toEqual({ type: 'blob.generate-client-token', payload })
      expect(options.onUploadCompleted).toBeUndefined()
      expect(await options.onBeforeGenerateToken(payload.pathname, null, false)).toEqual({
        allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp'],
        maximumSizeInBytes: 25 * 1024 * 1024,
        addRandomSuffix: true,
        allowOverwrite: false,
        // The SDK's default is an hour; one file, a slow connection's 25 MB and a retry fit in 15 minutes
        validUntil: issued.getTime() + 15 * 60 * 1000,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  test('with no store configured it throws before calling the handler', async () => {
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', undefined)
    await expect(issueUploadToken(request, payload)).rejects.toThrow()
    expect(sdk.handleUpload).not.toHaveBeenCalled()
  })
})
