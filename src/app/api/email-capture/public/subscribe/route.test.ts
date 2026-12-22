// @vitest-environment node
import { NextRequest } from 'next/server'
import type { SubscribeInput } from '@/email-capture/subscribe'

// The route alone: which address it hands the handler. The handler (the key, the limit, the row) is
// src/email-capture/subscribe.test.ts; here it is stood in, so nothing is read, written or sent.

const seen: SubscribeInput[] = []
vi.mock('@/email-capture/subscribe', () => ({
  handleSubscribe: vi.fn(async (input: SubscribeInput) => {
    seen.push(input)
    return { status: 200, body: { success: true } }
  }),
}))
vi.mock('@/email-capture/discount', () => ({ discountDeps: () => ({ createDiscountCode: vi.fn() }) }))
vi.mock('@/email-capture/welcomeEmail', () => ({ sendWelcomeEmail: vi.fn() }))

const SECRET = 'unit-invented-store-secret'
const CAPTURE_KEY = 'unit-invented-capture-key'
const SITE_SERVER = '198.51.100.20'
const VISITOR = '203.0.113.7'

const post = async (headers: Record<string, string>) => {
  const { POST } = await import('./route')
  seen.length = 0
  const response = await POST(new NextRequest('http://127.0.0.1/api/email-capture/public/subscribe', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': SITE_SERVER, 'x-api-key': CAPTURE_KEY, ...headers }, body: '{}' }))
  expect(response.status).toBe(200)
  return seen[0]
}

beforeEach(() => vi.stubEnv('STORE_API_SECRET', SECRET))
afterEach(() => vi.unstubAllEnvs())

test("the website's relay (the store's bearer and the visitor's address): the handler is given the visitor's address, and the capture key as sent", async () => {
  const input = await post({ authorization: `Bearer ${SECRET}`, 'x-store-client-ip': VISITOR, 'user-agent': 'Invented Browser' })
  expect(input).toMatchObject({ ip: VISITOR, apiKey: CAPTURE_KEY, userAgent: 'Invented Browser' })
})

test("the browser's own call, as the Shopify-mode site makes it (no bearer): the caller's address, exactly as before, whatever else it sends", async () => {
  expect(await post({})).toMatchObject({ ip: SITE_SERVER, apiKey: CAPTURE_KEY })
  expect(await post({ 'x-store-client-ip': VISITOR })).toMatchObject({ ip: SITE_SERVER })
  expect(await post({ authorization: 'Bearer not-the-secret', 'x-store-client-ip': VISITOR })).toMatchObject({ ip: SITE_SERVER })
})

test('with no store secret set on this server the header is never believed', async () => {
  vi.stubEnv('STORE_API_SECRET', '')
  expect(await post({ authorization: `Bearer ${SECRET}`, 'x-store-client-ip': VISITOR })).toMatchObject({ ip: SITE_SERVER })
  expect(await post({ authorization: 'Bearer ', 'x-store-client-ip': VISITOR })).toMatchObject({ ip: SITE_SERVER })
})

test('the bearer never stands in for the capture key: the handler still gets the key as sent, and refuses a call without it', async () => {
  const { POST } = await import('./route')
  seen.length = 0
  await POST(new NextRequest('http://127.0.0.1/api/email-capture/public/subscribe', { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'x-store-client-ip': VISITOR }, body: '{}' }))
  expect(seen[0].apiKey).toBeNull()
})
