import { expect, test } from '@playwright/test'
import { allowedOrigins } from '../../src/email-capture/cors'

// Signed out, as the website calls it. No spec sends a valid key, so nothing is written and nothing is sent.
const SUBSCRIBE = '/api/email-capture/public/subscribe'

// The server runs with this process's environment (.env.local, loaded by playwright.config.ts), so the origins
// are whatever ALLOWED_ORIGINS says there, or the old defaults when it is unset. The spec uses the first entry
// that is a plain web origin, and skips the CORS checks, saying so, when there is none.
const ALLOWED = allowedOrigins(process.env.ALLOWED_ORIGINS)
const ORIGIN = ALLOWED.find((entry) => /^https?:\/\/[^*/]+$/.test(entry))
const NO_ORIGIN = 'ALLOWED_ORIGINS holds no plain http(s) origin to test the CORS answer with'
const OTHER_ORIGIN = 'https://not-allowed.invalid'

const CORS = {
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, X-API-Key',
  'access-control-max-age': '86400',
}

/** Next adds its own Vary values; Origin must be among them. */
const variesByOrigin = (headers: Record<string, string>) => (headers.vary ?? '').split(',').map((v) => v.trim()).includes('Origin')

test('a POST without the key gets the route its own 401, with the CORS headers, not the sign-in refusal', async ({ request }) => {
  test.skip(!ORIGIN, NO_ORIGIN)
  const response = await request.post(SUBSCRIBE, { headers: { Origin: ORIGIN! }, data: { email: 'nobody@squarage.test', consentMarketing: true } })
  expect(response.status()).toBe(401)
  expect(await response.json()).toEqual({ success: false, message: 'Unauthorized' })
  expect(response.headers()).toMatchObject({ 'content-type': 'application/json', 'access-control-allow-origin': ORIGIN!, ...CORS })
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
  test.skip(!ORIGIN, NO_ORIGIN)
  const response = await request.fetch(SUBSCRIBE, {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN!, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-api-key' },
  })
  expect(response.status()).toBe(200)
  expect(response.headers()).toMatchObject({ 'access-control-allow-origin': ORIGIN!, ...CORS })
  expect(variesByOrigin(response.headers())).toBe(true)
  expect(await response.text()).toBe('')
})

test('an origin not allowed is not echoed: it gets the first allowed origin', async ({ request }) => {
  test.skip(ALLOWED.includes('*') || ALLOWED.includes(OTHER_ORIGIN), 'ALLOWED_ORIGINS allows every origin here')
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
