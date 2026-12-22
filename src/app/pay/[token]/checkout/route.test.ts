// @vitest-environment node
import { NextRequest } from 'next/server'
import { checkout, liveCheckoutDeps, type CheckoutDeps } from '@/payments/checkout'
import { POST } from './route'

vi.mock('@/payments/checkout', () => ({ checkout: vi.fn(), liveCheckoutDeps: vi.fn((mayMakeSession: () => unknown) => ({ mayMakeSession })) }))

const TOKEN = 'e2eInventedPayTokenAAA'
const SECRET = 'cs_test_e2eInvented_secret_e2eInvented'
let address = 0

/** The page asking for its form, from its own address (each test a fresh one, as the limiter lives as long as the module). */
function ask(token = TOKEN, from = `198.51.100.${++address}`, more: Record<string, string> = {}) {
  const request = new NextRequest(`http://127.0.0.1:3101/pay/${token}/checkout`, { method: 'POST', headers: { 'x-forwarded-for': from, host: '127.0.0.1:3101', ...more } })
  return POST(request, { params: Promise.resolve({ token }) })
}

// In braces: a function handed back from beforeEach is run after the test as its teardown, and mockReset hands back the mock
beforeEach(() => {
  vi.mocked(checkout).mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

test('a session: 200 with its client secret as JSON, stored nowhere, no referrer', async () => {
  vi.mocked(checkout).mockResolvedValue({ clientSecret: SECRET, reused: false })
  const response = await ask()
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ clientSecret: SECRET })
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(vi.mocked(checkout).mock.calls[0][0]).toBe(TOKEN)
})

test('no form: 200 with the words the page shows, the same for any token', async () => {
  vi.mocked(checkout).mockResolvedValueOnce({ problem: 'closed' }).mockResolvedValueOnce({ problem: 'confirming' }).mockResolvedValueOnce({ problem: 'retry' }).mockResolvedValueOnce({ problem: 'closed' })
  expect(await (await ask()).json()).toEqual({ problem: 'This order changed. Reload the page.' })
  expect(await (await ask()).json()).toEqual({ problem: 'Thank you. We are confirming your payment.' })
  expect(await (await ask()).json()).toEqual({ problem: 'That did not work. Reload the page to try again.' })
  const malformed = await ask('not-a-token')
  expect([malformed.status, await malformed.json()]).toEqual([200, { problem: 'This order changed. Reload the page.' }])
})

test('a checkout that throws: try again, logged without the token', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(checkout).mockImplementation(async () => {
    throw new Error(`no database for ${TOKEN}`)
  })
  const response = await ask()
  expect([response.status, await response.json()]).toEqual([200, { problem: 'That did not work. Reload the page to try again.' }])
  expect(logged.mock.calls.flat().join(' ')).not.toContain(TOKEN)
})

test('the sixth ask in a minute from one address is refused with 429 and the words, before any checkout', async () => {
  vi.mocked(checkout).mockResolvedValue({ problem: 'closed' })
  const from = '203.0.113.7'
  for (let i = 0; i < 5; i++) expect((await ask(TOKEN, from)).status).toBe(200)
  const refused = await ask(TOKEN, from)
  expect(refused.status).toBe(429)
  expect(await refused.json()).toEqual({ problem: 'Too many tries. Wait a minute and try again.' })
  expect(refused.headers.get('cache-control')).toBe('no-store')
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(55)
  expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(60)
  expect(checkout).toHaveBeenCalledTimes(5)
})

test('the link limit: the checkout counts a new session through the route\'s limiter; the twenty-first in an hour is 429 in the hour\'s words', async () => {
  // The stand-in checkout asks the limiter exactly when it would make a session, as the real one does
  vi.mocked(checkout).mockImplementation(async (_token, deps: CheckoutDeps) => {
    const refused = deps.mayMakeSession()
    return refused ? { refused } : { clientSecret: SECRET, reused: false }
  })
  const token = 'e2eInventedPayTokenCCC'
  for (let i = 0; i < 20; i++) expect((await ask(token)).status).toBe(200)
  const refused = await ask(token)
  expect(refused.status).toBe(429)
  expect(await refused.json()).toEqual({ problem: 'Too many tries. Try again in an hour.' })
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(3500)
  expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(3600)
  expect((await ask('e2eInventedPayTokenDDD')).status).toBe(200)
  expect(liveCheckoutDeps).toHaveBeenCalled()
})

test('handing back the open session costs the link nothing: thirty reuses, then a new session is still allowed', async () => {
  const token = 'e2eInventedPayTokenEEE'
  vi.mocked(checkout).mockResolvedValue({ clientSecret: SECRET, reused: true })
  for (let i = 0; i < 30; i++) expect((await ask(token)).status).toBe(200)
  vi.mocked(checkout).mockImplementation(async (_token, deps: CheckoutDeps) => {
    const refused = deps.mayMakeSession()
    return refused ? { refused } : { clientSecret: SECRET, reused: false }
  })
  expect((await ask(token)).status).toBe(200)
})

describe('the pay link base set (PAY_LINK_BASE): office orders are paid on the website', () => {
  beforeEach(() => {
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3101')
    vi.stubEnv('PAY_LINK_BASE', 'https://www.example.test')
  })

  test('no session is made here: the page is told to reload, which sends it to the site', async () => {
    vi.mocked(checkout).mockResolvedValue({ clientSecret: SECRET, reused: false })
    const response = await ask()
    expect([response.status, await response.json()]).toEqual([200, { problem: 'This order changed. Reload the page.' }])
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(checkout).not.toHaveBeenCalled()
  })

  test("a request that arrived through the base's own host (a site that forwards /pay/* here) gets its session as before", async () => {
    vi.mocked(checkout).mockResolvedValue({ clientSecret: SECRET, reused: false })
    const response = await ask(TOKEN, undefined, { 'x-forwarded-host': 'www.example.test' })
    expect(await response.json()).toEqual({ clientSecret: SECRET })
    expect(checkout).toHaveBeenCalledTimes(1)
  })

  test('unset again: a session as before', async () => {
    vi.stubEnv('PAY_LINK_BASE', '')
    vi.mocked(checkout).mockResolvedValue({ clientSecret: SECRET, reused: false })
    expect(await (await ask()).json()).toEqual({ clientSecret: SECRET })
  })
})
