import { expect, test } from '@playwright/test'

// Signed out, as the website calls it. No spec sends a valid key, so nothing is written and nothing is sent.
const SUBSCRIBE = '/api/email-capture/public/subscribe'
const ORIGIN = 'http://localhost:3001'

const CORS = {
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, X-API-Key',
  'access-control-max-age': '86400',
}

test('a POST without the key gets the route its own 401, with the CORS headers, not the sign-in refusal', async ({ request }) => {
  const response = await request.post(SUBSCRIBE, { headers: { Origin: ORIGIN }, data: { email: 'nobody@squarage.test', consentMarketing: true } })
  expect(response.status()).toBe(401)
  expect(await response.json()).toEqual({ success: false, message: 'Unauthorized' })
  expect(response.headers()).toMatchObject({ 'content-type': 'application/json', 'access-control-allow-origin': ORIGIN, ...CORS })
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
  expect(await response.text()).toBe('')
})

test('a neighbouring path stays behind sign-in: the middleware answers it', async ({ request }) => {
  for (const path of ['/api/email-capture/admin/list', '/api/email-capture/public/subscribers']) {
    const response = await request.post(path, { data: {} })
    expect(response.status()).toBe(401)
    expect(await response.json()).toEqual({ error: 'Sign in to use this API' })
  }
})
