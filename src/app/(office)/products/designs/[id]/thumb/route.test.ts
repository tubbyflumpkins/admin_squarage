import { AccessError, requireSectionForAction } from '@/auth/access'
import { getSavedDesignThumb } from '@/catalog/queries'
import { GET } from './route'

// The real AccessError and refusal; only the guard itself and the read are stood in
vi.mock('@/auth/access', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/auth/access')>()), requireSectionForAction: vi.fn() }))
vi.mock('@/catalog/queries', () => ({ getSavedDesignThumb: vi.fn() }))
vi.mock('@/db', () => ({ db: null }))

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }
const SVG = '<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" stroke="#2C2C2C"/></svg>'

function get(id: string) {
  return GET(new Request(`http://127.0.0.1/products/designs/${id}/thumb`), { params: Promise.resolve({ id }) })
}

beforeEach(() => {
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
  vi.mocked(getSavedDesignThumb).mockReset()
})

test("a saved design's drawing as an SVG image that can run nothing, kept privately for an hour", async () => {
  vi.mocked(getSavedDesignThumb).mockResolvedValue(SVG)
  const response = await get('design-1765000000000')
  expect(response.status).toBe(200)
  expect(await response.text()).toBe(SVG)
  expect(response.headers.get('content-type')).toBe('image/svg+xml')
  expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
  expect(vi.mocked(requireSectionForAction).mock.calls).toEqual([['products']])
  expect(vi.mocked(getSavedDesignThumb).mock.calls).toEqual([['design-1765000000000']])
})

test('an unknown, deleted or drawing-less design is 404 (the read answers null), with nothing cached', async () => {
  vi.mocked(getSavedDesignThumb).mockResolvedValue(null)
  const response = await get('design-gone')
  expect(response.status).toBe(404)
  expect(response.headers.get('content-type')).not.toBe('image/svg+xml')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('cache-control')).toBe('no-store')
})

test('an id longer than the column is 404 without a read', async () => {
  const response = await get(`design-${'1'.repeat(300)}`)
  expect(response.status).toBe(404)
  expect(getSavedDesignThumb).not.toHaveBeenCalled()
})

test('a creator is refused with 403, and nobody signed in with 401, before anything is read', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(403))
  const refused = await get('design-1')
  expect(refused.status).toBe(403)
  expect(await refused.json()).toEqual({ error: 'Not allowed.' })
  vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(401))
  expect((await get('design-1')).status).toBe(401)
  expect(getSavedDesignThumb).not.toHaveBeenCalled()
})
