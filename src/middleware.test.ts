// @vitest-environment node
import { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { config, middleware } from './middleware'

vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))

const SITE = 'https://admin.example'
const request = (path: string) => new NextRequest(new URL(path, SITE))
const signedIn = () => vi.mocked(getToken).mockResolvedValue({ id: 'u1', role: 'admin' })
const signedOut = () => vi.mocked(getToken).mockResolvedValue(null)
const passes = (res: Response) => expect(res.headers.get('x-middleware-next')).toBe('1')

afterEach(() => vi.mocked(getToken).mockReset())

test('a signed-in visit to /login with a dot-segment callback stays on the site', async () => {
  signedIn()
  const res = await middleware(request('/login?callbackUrl=/.//evil.example'))
  expect(res.status).toBe(307)
  expect(res.headers.get('location')).toBe(`${SITE}/`)
})

test('a signed-in visit to /login goes on to the page asked for, or home', async () => {
  signedIn()
  expect((await middleware(request('/login?callbackUrl=%2Forders%3Ftab%3Dx'))).headers.get('location')).toBe(`${SITE}/orders?tab=x`)
  expect((await middleware(request('/login'))).headers.get('location')).toBe(`${SITE}/`)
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
