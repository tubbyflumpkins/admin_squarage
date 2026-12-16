import { AccessError, requireSectionForAction } from '@/auth/access'
import { issueUploadToken, photoStoreConfigured } from '@/catalog/blob'
import { productExists } from '@/catalog/queries'
import { POST } from './route'

// The real AccessError and refusal; the guard, the product read and the store's handler (blob.ts) are stood in
vi.mock('@/auth/access', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/auth/access')>()), requireSectionForAction: vi.fn() }))
vi.mock('@/catalog/queries', () => ({ productExists: vi.fn() }))
vi.mock('@/catalog/blob', () => ({ photoStoreConfigured: vi.fn(), issueUploadToken: vi.fn() }))
vi.mock('@/db', () => ({ db: null }))

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }
const P = '0b6c1a8e-1111-4222-8333-944455556666'

/** The event the SDK's browser upload sends to ask for a token. */
function ask(pathname: string, over: Record<string, unknown> = {}) {
  return { type: 'blob.generate-client-token', payload: { pathname, clientPayload: null, multipart: false }, ...over }
}
function post(body: unknown) {
  return POST(new Request('http://127.0.0.1/api/catalog/upload', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))
}

beforeEach(() => {
  vi.mocked(requireSectionForAction).mockReset().mockResolvedValue(admin)
  vi.mocked(productExists).mockReset().mockImplementation(async (id) => id === P)
  vi.mocked(photoStoreConfigured).mockReset().mockReturnValue(true)
  vi.mocked(issueUploadToken).mockReset().mockResolvedValue({ clientToken: 'client-token' })
})

test("a pathname uploadPath gives for a product there is: the guard first, then the store's token for it, never cached", async () => {
  const response = await post(ask(`catalog/${P}/img_2041.jpg`))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ type: 'blob.generate-client-token', clientToken: 'client-token' })
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual([['products']])
  expect(vi.mocked(productExists).mock.calls).toEqual([[P]])
  const [[request, asked]] = vi.mocked(issueUploadToken).mock.calls
  expect(request).toBeInstanceOf(Request)
  expect(asked).toEqual({ pathname: `catalog/${P}/img_2041.jpg`, clientPayload: null, multipart: false })
})

test('a creator is refused with 403, and nobody signed in with 401, before anything is read or issued', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(403))
  const refused = await post(ask(`catalog/${P}/a.jpg`))
  expect(refused.status).toBe(403)
  expect(await refused.json()).toEqual({ error: 'Not allowed.' })
  vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(401))
  expect((await post(ask(`catalog/${P}/a.jpg`))).status).toBe(401)
  expect(productExists).not.toHaveBeenCalled()
  expect(photoStoreConfigured).not.toHaveBeenCalled()
  expect(issueUploadToken).not.toHaveBeenCalled()
})

test('no store connected: a plain refusal after the guard, never a 500 and never the store\'s own words', async () => {
  vi.mocked(photoStoreConfigured).mockReturnValue(false)
  const response = await post(ask(`catalog/${P}/a.jpg`))
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: 'Photo storage is not connected yet.' })
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(issueUploadToken).not.toHaveBeenCalled()
})

test.each([
  ['another product', `catalog/${'1'.repeat(8)}-1111-4222-8333-944455556666/a.jpg`],
  ['the import\'s folder', 'catalog/shopify/the-chuck/a.jpg'],
  ['outside catalog/', `photos/${P}/a.jpg`],
  ['the root of the store', 'a.jpg'],
  ['a climb out', `catalog/${P}/../other/a.jpg`],
  ['a name not made safe', `catalog/${P}/IMG 2041.JPG`],
  ['a leading dot', `catalog/${P}/.env`],
  ['a folder deeper', `catalog/${P}/x/a.jpg`],
  ['the product folder alone', `catalog/${P}/`],
  ['a dot for the product', 'catalog/../a.jpg'],
  ['a leading slash', `/catalog/${P}/a.jpg`],
])('%s is refused, nothing issued', async (_, pathname) => {
  const response = await post(ask(pathname))
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ error: 'That upload is not allowed.' })
  expect(issueUploadToken).not.toHaveBeenCalled()
})

test('a product that is gone is refused', async () => {
  vi.mocked(productExists).mockResolvedValue(false)
  const response = await post(ask(`catalog/${P}/a.jpg`))
  expect(response.status).toBe(400)
  expect(issueUploadToken).not.toHaveBeenCalled()
})

test("the store's completion callback, any other event, or a body that is not one is refused: the route only hands out tokens", async () => {
  for (const body of [
    { type: 'blob.upload-completed', payload: { blob: { url: 'https://x.public.blob.vercel-storage.com/a.jpg' }, tokenPayload: null } },
    { type: 'blob.generate-presigned-url', payload: { pathname: `catalog/${P}/a.jpg`, clientPayload: null, multipart: false } },
    ask(`catalog/${P}/a.jpg`, { payload: { pathname: `catalog/${P}/a.jpg` } }),
    'not json',
    null,
  ]) {
    const response = await post(body)
    expect(response.status).toBe(400)
  }
  expect(issueUploadToken).not.toHaveBeenCalled()
})

test('a store that fails while issuing: a plain failure, logged without its message', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(issueUploadToken).mockRejectedValue(new Error('Vercel Blob: secret detail'))
  const response = await post(ask(`catalog/${P}/a.jpg`))
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: 'The upload could not start. Try again.' })
  expect(JSON.stringify(log.mock.calls)).not.toContain('secret detail')
  log.mockRestore()
})

test('PHOTO_BACKUP on (the store is blocked): refused with the card\'s words, so a stale page cannot upload; no token issued', async () => {
  vi.stubEnv('PHOTO_BACKUP', 'on')
  try {
    const response = await post(ask(`catalog/${P}/a.jpg`))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Photo uploads are paused until the photo store is back.' })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(issueUploadToken).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})
