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
  // A post that is no action is not a view (Pay has its own count), and an action elsewhere is not the pay page's
  passes(await middleware(from('/pay/e2eInventedPayTokenAAA/checkout', '192.0.2.20', 'POST')))
  signedIn()
  passes(await middleware(from('/orders', '192.0.2.20', 'POST', action)))
})
