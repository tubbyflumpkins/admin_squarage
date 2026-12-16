// @vitest-environment node
import { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { REQUEST_PATH_HEADER } from '@/auth/paths'
import { config, middleware } from './middleware'

vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))

const SITE = 'https://admin.example'
const request = (path: string) => new NextRequest(new URL(path, SITE))
const signedIn = () => vi.mocked(getToken).mockResolvedValue({ id: 'u1', role: 'admin' })
const signedOut = () => vi.mocked(getToken).mockResolvedValue(null)
const passes = (res: Response) => expect(res.headers.get('x-middleware-next')).toBe('1')

afterEach(() => vi.mocked(getToken).mockReset())

test('a signed-in visit to /login is let through: the page reads the row and decides', async () => {
  // The token alone cannot say the user still exists; bouncing here looped with the office layout for a removed user
  signedIn()
  passes(await middleware(request('/login')))
  passes(await middleware(request('/login?callbackUrl=%2Forders')))
  passes(await middleware(request('/login?callbackUrl=/.//evil.example')))
})

test('a signed-out visit to /login is let through', async () => {
  signedOut()
  passes(await middleware(request('/login')))
})

test('a signed-out page request goes to /login carrying its path and query', async () => {
  signedOut()
  const res = await middleware(request('/orders?tab=schedule'))
  expect(res.status).toBe(307)
  const to = new URL(res.headers.get('location')!)
  expect(to.origin + to.pathname).toBe(`${SITE}/login`)
  expect(to.searchParams.get('callbackUrl')).toBe('/orders?tab=schedule')
})

test('a signed-out visit to the root goes to /login with no callbackUrl', async () => {
  signedOut()
  expect((await middleware(request('/'))).headers.get('location')).toBe(`${SITE}/login`)
})

test('a signed-out API request gets a 401 it can read', async () => {
  signedOut()
  for (const path of ['/api', '/api/tasks', '/api/authx']) {
    const res = await middleware(request(path))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Sign in to use this API' })
  }
})

test('a token with no id is signed out', async () => {
  vi.mocked(getToken).mockResolvedValue({ role: 'admin' })
  expect((await middleware(request('/orders'))).status).toBe(307)
  expect((await middleware(request('/api/tasks'))).status).toBe(401)
})

test('an unreadable token is signed out', async () => {
  vi.mocked(getToken).mockRejectedValue(new Error('bad token'))
  expect((await middleware(request('/orders'))).status).toBe(307)
})

test('a signed-in request passes', async () => {
  signedIn()
  passes(await middleware(request('/orders')))
  passes(await middleware(request('/api/tasks')))
})

test('public paths pass without reading the token', async () => {
  for (const path of ['/api/auth/session', '/images/logo_main.png', '/fonts/a.woff2', '/favicon.ico']) passes(await middleware(request(path)))
  expect(getToken).not.toHaveBeenCalled()
})

test('a path that only starts like a public file is not public', async () => {
  signedOut()
  for (const path of ['/favicon.ico/orders', '/faviconsettings']) {
    const res = await middleware(request(path))
    expect(res.status).toBe(307)
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login')
  }
})

test('the matcher skips only Next static files and images; isPublicPath decides the rest', () => {
  // Next compiles the matcher with path-to-regexp; as a plain regular expression it reads the same
  const matcher = new RegExp(`^${config.matcher[0]}$`)
  for (const path of ['/', '/orders', '/favicon.ico', '/favicon.ico/orders', '/fonts/a', '/images/a', '/api/tasks', '/login'])
    expect(matcher.test(path)).toBe(true)
  for (const path of ['/_next/static/a.js', '/_next/image']) expect(matcher.test(path)).toBe(false)
})

describe('the path asked for, handed to the page', () => {
  const forwarded = (res: Response) => res.headers.get(`x-middleware-request-${REQUEST_PATH_HEADER}`)

  test('every request let through carries its own path and query, signed in or on a public path', async () => {
    signedIn()
    expect(forwarded(await middleware(request('/orders?tab=schedule')))).toBe('/orders?tab=schedule')
    signedOut()
    expect(forwarded(await middleware(request('/login?callbackUrl=%2Forders')))).toBe('/login?callbackUrl=%2Forders')
  })

  test('a value the browser sent under that name never gets through: the middleware writes its own', async () => {
    signedIn()
    const sent = new NextRequest(new URL('/projects', SITE), { headers: { [REQUEST_PATH_HEADER]: '//evil.example' } })
    const res = await middleware(sent)
    passes(res)
    expect(forwarded(res)).toBe('/projects')
  })
})

const from = (path: string, address: string, method = 'GET', more: Record<string, string> = {}) =>
  new NextRequest(new URL(path, SITE), { method, headers: { 'x-forwarded-for': address, ...more } })

test("a customer's payment link is public: signed out, it passes without reading the token", async () => {
  signedOut()
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA', '192.0.2.1')))
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA/checkout', '192.0.2.1', 'POST')))
  expect(getToken).not.toHaveBeenCalled()
})

test('the pay page: sixty views a minute from one address, then 429 with the words, never stored', async () => {
  signedOut()
  for (let i = 0; i < 60; i++) passes(await middleware(from('/pay/e2eInventedPayTokenAAA', '192.0.2.10')))
  const refused = await middleware(from('/pay/e2eInventedPayTokenBBB', '192.0.2.10'))
  expect(refused.status).toBe(429)
  expect(await refused.text()).toBe('Too many tries. Wait a minute and try again.')
  expect(refused.headers.get('cache-control')).toBe('no-store')
  // Another address is its own count; Pay is counted by its route, not here; other pages are not counted
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA', '192.0.2.11')))
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA/checkout', '192.0.2.10', 'POST')))
  passes(await middleware(from('/login', '192.0.2.10')))
})

test('the pay page: a server action posted to it (the confirming page asking again) is counted as a view, and refused with the same plain words', async () => {
  signedOut()
  const action = { 'next-action': 'inventedActionId' }
  const page = '/pay/e2eInventedPayTokenAAA?note=back'
  // Views and asks share the one count: 20 views, then 40 asks
  for (let i = 0; i < 20; i++) passes(await middleware(from(page, '192.0.2.20')))
  for (let i = 0; i < 40; i++) passes(await middleware(from(page, '192.0.2.20', 'POST', action)))
  const refused = await middleware(from(page, '192.0.2.20', 'POST', action))
  expect(refused.status).toBe(429)
  // Plain text: Next's action call then fails with these words and the page stays as it is
  expect(refused.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(await refused.text()).toBe('Too many tries. Wait a minute and try again.')
  expect((await middleware(from(page, '192.0.2.20'))).status).toBe(429)
  // Pay's own post is not a view (its route counts it), and an action elsewhere is not the pay page's
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA/checkout', '192.0.2.20', 'POST')))
  signedIn()
  passes(await middleware(from('/orders', '192.0.2.20', 'POST', action)))
})

/** A request to the pay page with a body of its own kind, as a caller who means harm would send it. */
const posted = (path: string, address: string, method: string, contentType: string | null, body: string | null) =>
  new NextRequest(new URL(path, SITE), { method, headers: { 'x-forwarded-for': address, ...(contentType ? { 'content-type': contentType } : {}) }, ...(body === null ? {} : { body }) })
const MULTIPART = 'multipart/form-data; boundary=inventedBoundary'
/** A form post naming an action in a field, with no `next-action` header: Next runs the action for it all the same. */
const FORM_ACTION = '--inventedBoundary\r\nContent-Disposition: form-data; name="$ACTION_ID_inventedActionId"\r\n\r\n\r\n--inventedBoundary--\r\n'
/** The 60 the limit allows from `address`, each sent by `one`; then what the 61st is answered. */
async function sixtyThen(address: string, one: () => NextRequest) {
  for (let i = 0; i < 60; i++) passes(await middleware(one()))
  return middleware(from('/pay/e2eInventedPayTokenAAA', address))
}

test.each<[string, string, string | null, string | null]>([
  ['a form post naming an action in a field, with no next-action header', 'POST', MULTIPART, FORM_ACTION],
  ['a post with no body', 'POST', null, null],
  ['a post of JSON', 'POST', 'application/json', '{"token":"e2eInventedPayTokenAAA"}'],
  ['a urlencoded post', 'POST', 'application/x-www-form-urlencoded', 'token=e2eInventedPayTokenAAA'],
  ['a PUT', 'PUT', 'application/json', '{}'],
  ['a DELETE', 'DELETE', null, null],
  ['an OPTIONS', 'OPTIONS', null, null],
])('the pay page: %s is counted as a view (Next draws the page, or runs the action, for it)', async (_, method, contentType, body) => {
  signedOut()
  const address = `192.0.2.${30 + ['POST', 'PUT', 'DELETE', 'OPTIONS'].indexOf(method)}-${contentType ?? 'none'}`
  const refused = await sixtyThen(address, () => posted('/pay/e2eInventedPayTokenAAA?note=back', address, method, contentType, body))
  expect(refused.status).toBe(429)
  // And the 61st of its own kind is refused too, in the plain words
  const again = await middleware(posted('/pay/e2eInventedPayTokenAAA', address, method, contentType, body))
  expect(again.status).toBe(429)
  expect(await again.text()).toBe('Too many tries. Wait a minute and try again.')
})

test('the pay page: a post to the checkout route is never counted here (its route counts it), however many, and never refused here', async () => {
  signedOut()
  const address = '192.0.2.40'
  const pay = () => from('/pay/e2eInventedPayTokenAAA/checkout', address, 'POST')
  // A hundred asks for the form use none of the page's sixty: the sixty views after them all pass
  for (let i = 0; i < 100; i++) passes(await middleware(pay()))
  for (let i = 0; i < 60; i++) passes(await middleware(from('/pay/e2eInventedPayTokenAAA', address)))
  expect((await middleware(from('/pay/e2eInventedPayTokenAAA', address))).status).toBe(429)
  // With the page's count full, the checkout's post still goes on to its route, whatever it carries
  passes(await middleware(pay()))
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA/checkout?x=1', address, 'POST', { 'next-action': 'inventedActionId' })))
})

test('the pay page: only the checkout route itself is let off, a post to anything else that ends the same way is a view', async () => {
  signedOut()
  // A link whose token is the word, a deeper path, the bare prefix, a trailing slash: each is the page (or its 404), drawn by Next
  const others = ['/pay/checkout', '/pay/e2eInventedPayTokenAAA/more/checkout', '/pay', '/pay/', '/pay/e2eInventedPayTokenAAA/checkout/', '/pay//checkout']
  for (const [index, path] of others.entries()) {
    const address = `192.0.2.50-${index}`
    const refused = await sixtyThen(address, () => from(path, address, 'POST'))
    expect([path, refused.status]).toEqual([path, 429])
  }
  // The checkout route by any other method answers 405 from Next, and is a view as it always was
  const address = '192.0.2.60'
  expect((await sixtyThen(address, () => from('/pay/e2eInventedPayTokenAAA/checkout', address))).status).toBe(429)
})

test('nothing outside /pay is counted or changed: a signed-out post is sent to sign in or refused, a public path passes, however many', async () => {
  const address = '192.0.2.70'
  const action = { 'next-action': 'inventedActionId' }
  signedOut()
  for (let i = 0; i < 70; i++) {
    // An office page, with and without an action: to the sign-in page, as a view is
    for (const more of [{}, action]) {
      const res = await middleware(from('/orders', address, 'POST', more))
      expect(res.status).toBe(307)
      expect(new URL(res.headers.get('location')!).pathname).toBe('/login')
    }
    expect((await middleware(from('/api/tasks', address, 'POST', action))).status).toBe(401)
    // Public paths: sign-in, next-auth, the website's subscribe endpoint, Stripe's webhook
    for (const path of ['/login', '/api/auth/callback/credentials', '/api/email-capture/public/subscribe', '/api/stripe/webhook']) passes(await middleware(from(path, address, 'POST')))
    // A path that only starts like the pay page is an office path
    expect((await middleware(from('/payments', address, 'POST'))).status).toBe(307)
    expect((await middleware(from('/paying/e2eInventedPayTokenAAA', address))).status).toBe(307)
  }
  signedIn()
  for (let i = 0; i < 70; i++) passes(await middleware(from('/orders', address, 'POST', action)))
  // None of it was a view of the pay page: that address still has its sixty
  signedOut()
  expect((await sixtyThen(address, () => from('/pay/e2eInventedPayTokenAAA', address))).status).toBe(429)
})
