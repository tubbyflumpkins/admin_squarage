// @vitest-environment node
import { NextRequest } from 'next/server'
import { checkout } from '@/payments/checkout'
import { POST } from './route'

vi.mock('@/payments/checkout', () => ({ checkout: vi.fn(), liveCheckoutDeps: vi.fn(() => ({})) }))

const TOKEN = 'e2eInventedPayTokenAAA'
let address = 0

/** A Pay press from its own address (each test a fresh one, as the limiter lives as long as the module). */
function press(token = TOKEN, from = `198.51.100.${++address}`) {
  const request = new NextRequest(`http://127.0.0.1:3101/pay/${token}/checkout`, { method: 'POST', headers: { 'x-forwarded-for': from } })
  return POST(request, { params: Promise.resolve({ token }) })
}

// In braces: a function handed back from beforeEach is run after the test as its teardown, and mockReset hands back the mock
beforeEach(() => {
  vi.mocked(checkout).mockReset()
})
afterEach(() => vi.restoreAllMocks())

test("a kept session: 303 on to Stripe's Checkout, stored nowhere, no referrer", async () => {
  vi.mocked(checkout).mockResolvedValue({ stripe: 'https://checkout.stripe.com/c/pay/cs_test_e2eInvented' })
  const response = await press()
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_e2eInvented')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(vi.mocked(checkout).mock.calls[0][0]).toBe(TOKEN)
})

test('anything else: 303 back to the link\'s page, with its note or none, the same for any token', async () => {
  vi.mocked(checkout).mockResolvedValueOnce({ page: null }).mockResolvedValueOnce({ page: 'retry' }).mockResolvedValueOnce({ page: 'back' }).mockResolvedValueOnce({ page: null })
  expect((await press()).headers.get('location')).toBe(`/pay/${TOKEN}`)
  expect((await press()).headers.get('location')).toBe(`/pay/${TOKEN}?note=retry`)
  expect((await press()).headers.get('location')).toBe(`/pay/${TOKEN}?note=back`)
  const malformed = await press('not-a-token')
  expect([malformed.status, malformed.headers.get('location')]).toEqual([303, '/pay/not-a-token'])
})

test('a checkout that throws: back to the page to try again, logged without the token', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(checkout).mockImplementation(async () => {
    throw new Error(`no database for ${TOKEN}`)
  })
  const response = await press()
  expect([response.status, response.headers.get('location')]).toEqual([303, `/pay/${TOKEN}?note=retry`])
  expect(logged.mock.calls.flat().join(' ')).not.toContain(TOKEN)
})

test('the sixth Pay in a minute from one address is refused with 429 and the words, before any checkout', async () => {
  vi.mocked(checkout).mockResolvedValue({ page: null })
  const from = '203.0.113.7'
  for (let i = 0; i < 5; i++) expect((await press(TOKEN, from)).status).toBe(303)
  const refused = await press(TOKEN, from)
  expect(refused.status).toBe(429)
  expect(await refused.text()).toBe('Too many tries. Wait a minute and try again.')
  expect(refused.headers.get('cache-control')).toBe('no-store')
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(55)
  expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(60)
  expect(checkout).toHaveBeenCalledTimes(5)
})

test('the twenty-first Pay in an hour on one link is refused, whatever the address, in the hour\'s words', async () => {
  vi.mocked(checkout).mockResolvedValue({ page: null })
  const token = 'e2eInventedPayTokenCCC'
  for (let i = 0; i < 20; i++) expect((await press(token)).status).toBe(303)
  const refused = await press(token)
  expect(refused.status).toBe(429)
  expect(await refused.text()).toBe('Too many tries. Try again in an hour.')
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(3500)
  expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(3600)
  expect((await press('e2eInventedPayTokenDDD')).status).toBe(303)
})
