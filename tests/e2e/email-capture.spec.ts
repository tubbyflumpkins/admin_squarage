import { expect, test } from '@playwright/test'
import { E2E_ALLOWED_ORIGINS, E2E_CAPTURE_KEY, E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { allowedOrigins } from '../../src/email-capture/cors'

// Signed out, as the website calls it. No test here sends a sign-up that passes its checks (the one test with a valid
// key sends no email address, which is refused before anything is read from the database), so nothing is written and
// nothing is sent.
const SUBSCRIBE = '/api/email-capture/public/subscribe'

// The run's server is told its origins (E2E_ALLOWED_ORIGINS, scripts/e2eEnv.ts), never this machine's own: plain
// web origins that resolve nowhere. The spec asks with the first.
const ALLOWED = allowedOrigins(E2E_ALLOWED_ORIGINS)
const ORIGIN = ALLOWED[0]
const OTHER_ORIGIN = 'https://not-allowed.invalid'

const CORS = {
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, X-API-Key',
  'access-control-max-age': '86400',
}

/** Next adds its own Vary values; Origin must be among them. */
const variesByOrigin = (headers: Record<string, string>) => (headers.vary ?? '').split(',').map((v) => v.trim()).includes('Origin')

test('a POST without the key gets the route its own 401, with the CORS headers, not the sign-in refusal', async ({ request }) => {
  const response = await request.post(SUBSCRIBE, { headers: { Origin: ORIGIN }, data: { email: 'nobody@squarage.test', consentMarketing: true } })
  expect(response.status()).toBe(401)
  expect(await response.json()).toEqual({ success: false, message: 'Unauthorized' })
  expect(response.headers()).toMatchObject({ 'content-type': 'application/json', 'access-control-allow-origin': ORIGIN, ...CORS })
  expect(variesByOrigin(response.headers())).toBe(true)
})

test('a wrong key, or a body that is not JSON or too large, is the same 401', async ({ request }) => {
  for (const data of ['{not json', JSON.stringify({ email: 'nobody@squarage.test', pad: 'x'.repeat(20_000) })]) {
    const response = await request.post(SUBSCRIBE, { headers: { 'X-API-Key': 'not-the-key', 'Content-Type': 'application/json' }, data })
    expect(response.status()).toBe(401)
    expect(await response.json()).toEqual({ success: false, message: 'Unauthorized' })
  }
})

test('the preflight from an allowed origin answers 200 with the CORS headers and no body', async ({ request }) => {
  const response = await request.fetch(SUBSCRIBE, {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-api-key' },
  })
  expect(response.status()).toBe(200)
  expect(response.headers()).toMatchObject({ 'access-control-allow-origin': ORIGIN, ...CORS })
  expect(variesByOrigin(response.headers())).toBe(true)
  expect(await response.text()).toBe('')
})

test('an origin not allowed is not echoed: it gets the first allowed origin', async ({ request }) => {
  const response = await request.fetch(SUBSCRIBE, { method: 'OPTIONS', headers: { Origin: OTHER_ORIGIN } })
  expect(response.status()).toBe(200)
  expect(response.headers()['access-control-allow-origin']).toBe(ALLOWED[0])
})

test('a neighbouring path stays behind sign-in: the middleware answers it', async ({ request }) => {
  for (const path of ['/api/email-capture/admin/list', '/api/email-capture/public/subscribers']) {
    const response = await request.post(path, { data: {} })
    expect(response.status()).toBe(401)
    expect(await response.json()).toEqual({ error: 'Sign in to use this API' })
  }
})

test("the website's relay: with the store's bearer secret the limit counts per visitor (X-Store-Client-IP); without it, per caller, as before", async ({ request }) => {
  // Addresses of the documentation ranges, new each run so no other test's count is met
  const part = () => 1 + Math.floor(Math.random() * 250)
  const siteServer = `198.51.100.${part()}`
  const [visitorA, visitorB] = [`203.0.113.${part()}`, `2001:db8::${part().toString(16)}:${part().toString(16)}`]
  // A valid key and a body with no email: past the key and the limit, refused before any read ("Email is required")
  const ask = async (headers: Record<string, string>) => (await request.post(SUBSCRIBE, { headers: { 'X-API-Key': E2E_CAPTURE_KEY, 'x-forwarded-for': siteServer, ...headers }, data: {} })).status()
  const relayed = (visitor: string) => ({ Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-store-client-ip': visitor })

  // Five a minute for one visitor, the sixth refused; another visitor behind the same server is not held up by it
  for (let i = 0; i < 5; i++) expect(await ask(relayed(visitorA))).toBe(400)
  expect(await ask(relayed(visitorA))).toBe(429)
  expect(await ask(relayed(visitorB))).toBe(400)
  // The website's own address has not been counted at all: its first plain call passes
  expect(await ask({})).toBe(400)

  // Without the bearer, or with a wrong one, the header is not believed: every call counts against the caller, whoever it names
  const caller = `198.51.100.${part()}`
  const plain = async (headers: Record<string, string>) => ask({ 'x-forwarded-for': caller, ...headers })
  expect(await plain({ 'x-store-client-ip': '203.0.113.251' })).toBe(400)
  expect(await plain({ 'x-store-client-ip': '203.0.113.252' })).toBe(400)
  expect(await plain({ Authorization: 'Bearer not-the-secret', 'x-store-client-ip': '203.0.113.253' })).toBe(400)
  expect(await plain({})).toBe(400)
  expect(await plain({ 'x-store-client-ip': '203.0.113.254' })).toBe(400)
  expect(await plain({ 'x-store-client-ip': '203.0.113.250' })).toBe(429)

  // The bearer never stands in for the capture key
  const noKey = await request.post(SUBSCRIBE, { headers: { ...relayed(visitorB), 'x-forwarded-for': siteServer }, data: {} })
  expect(noKey.status()).toBe(401)
})
