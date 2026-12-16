import { isPublicPath, loginPathFor, loginUrlFor, safeCallbackUrl } from './paths'

test.each([
  ['/orders', '/orders'],
  ['/orders?tab=schedule', '/orders?tab=schedule'],
  [null, '/'],
  [undefined, '/'],
  ['', '/'],
  ['https://evil.example/x', '/'],
  ['//evil.example', '/'],
  ['/\\evil.example', '/'],
  ['orders', '/'],
  ['/login', '/'],
  // beyond the brief: backslashes anywhere, control characters, other origins, the login page
  ['/orders\\..\\x', '/'],
  ['\\\\evil.example', '/'],
  ['/\tevil.example', '/'],
  ['/\t/evil.example', '/'],
  ['/orders\n', '/'],
  ['/\u0000x', '/'],
  ['/\u007fx', '/'],
  ['javascript:alert(1)', '/'],
  ['/login?callbackUrl=/orders', '/'],
  ['/login/x', '/'],
  ['/login#x', '/'],
  ['/loginx', '/loginx'],
  ['/orders#top', '/orders#top'],
  ['/projects/42?view=list', '/projects/42?view=list'],
  // dot segments that resolve to a scheme-relative address
  ['/.//evil.example', '/'],
  ['/..//evil.example', '/'],
  ['/%2e//evil.example', '/'],
  ['/%2E%2E//evil.example', '/'],
  ['/orders/..//evil.example', '/'],
  ['/././/evil.example', '/'],
  ['/.///evil.example', '/'],
  // the login page however it is spelled
  ['/orders/../login', '/'],
  ['/%6Cogin', '/'],
  ['/LOGIN', '/'],
  ['/login/', '/'],
  ['/Login?x=1', '/'],
])('safeCallbackUrl(%j) = %s', (raw, out) => expect(safeCallbackUrl(raw)).toBe(out))

test('an address too long to be a page anyone was sent to is refused', () => {
  expect(safeCallbackUrl(`/${'a'.repeat(5000)}`)).toBe('/')
  expect(safeCallbackUrl(`/${'a'.repeat(1999)}`)).toBe(`/${'a'.repeat(1999)}`)
})

test('encoded slashes and backslashes never come back as another origin', () => {
  for (const raw of ['/%5Cevil.example', '/%2F%2Fevil.example', '/%2f%2fevil.example', '/%5C%5Cevil.example']) {
    const out = safeCallbackUrl(raw)
    expect(out.startsWith('/')).toBe(true)
    expect(out.startsWith('//')).toBe(false)
    expect(out).not.toContain('\\')
    expect(new URL(out, 'https://admin.example').origin).toBe('https://admin.example')
  }
})

test('public paths', () => {
  ;['/login', '/api/auth/session', '/_next/static/a.js', '/fonts/a.woff2', '/images/logo_main.png', '/favicon.ico'].forEach((p) =>
    expect(isPublicPath(p)).toBe(true),
  )
  ;['/', '/orders', '/api/tasks', '/loginx', '/kit'].forEach((p) => expect(isPublicPath(p)).toBe(false))
})

test('/favicon is public only as a file name: followed by a dot or a dash', () => {
  ;['/favicon.ico', '/favicon.png', '/favicon-32.png'].forEach((p) => expect(isPublicPath(p)).toBe(true))
  ;['/favicon', '/faviconsettings', '/favicon.ico/orders', '/favicon-x/orders'].forEach((p) => expect(isPublicPath(p)).toBe(false))
})

test('a public prefix counts only as a whole path segment', () => {
  ;['/login/', '/api/auth', '/_next', '/fonts', '/images', '/favicon.png'].forEach((p) => expect(isPublicPath(p)).toBe(true))
  ;['/api/authx', '/api/auth-bypass', '/_nextx', '/fontsx/a', '/images2/a', '/imagesx', '/api', '/favicon/../orders'].forEach((p) =>
    expect(isPublicPath(p)).toBe(false),
  )
})

test('the email capture endpoint is public by whole segments; its neighbours are not', () => {
  ;['/api/email-capture/public/subscribe'].forEach((p) => expect(isPublicPath(p)).toBe(true))
  ;[
    '/api/email-capture/admin/list',
    '/api/email-capture/public',
    '/api/email-capture/public/subscribers',
    '/api/email-capture/public/subscribe-all',
    '/api/email-capture',
  ].forEach((p) => expect(isPublicPath(p)).toBe(false))
})

test("the customer's pay page and Stripe's webhook are public by whole segments; their neighbours are not", () => {
  ;['/pay', '/pay/AbCdEfGhIjKlMnOpQrStUv', '/pay/AbCdEfGhIjKlMnOpQrStUv/checkout', '/api/stripe/webhook'].forEach((p) => expect(isPublicPath(p), p).toBe(true))
  ;['/payx', '/pay-out', '/payments', '/paylink', '/api/stripe', '/api/stripe/webhooks', '/api/stripe/webhookx', '/api/stripe/other', '/api/stripex/webhook'].forEach((p) =>
    expect(isPublicPath(p), p).toBe(false),
  )
})

test("neither stage 5 prefix reaches an office page through '.' or '..', plain or encoded", () => {
  ;[
    '/pay/../orders',
    '/pay/x/../../orders',
    '/pay/%2e%2e/orders',
    '/pay/%2E%2E/settings',
    '/pay/./../kit',
    '/pay/..',
    '/api/stripe/webhook/../../orders',
    '/api/stripe/webhook/%2e%2e/%2e%2e/tasks',
    '/api/stripe/webhook/.',
  ].forEach((p) => expect(isPublicPath(p), p).toBe(false))
})

test("no public prefix reaches a neighbour through a '.' or '..' segment, plain or encoded", () => {
  ;[
    '/api/email-capture/public/subscribe/../../admin/list',
    '/api/email-capture/public/subscribe/%2e%2e/%2E%2E/admin/list',
    '/api/auth/../tasks',
    '/images/./../orders',
    '/login/..',
  ].forEach((p) => expect(isPublicPath(p)).toBe(false))
  ;['/images/logo.main.png', '/_next/static/chunks/a..b.js', '/fonts/.hidden'].forEach((p) => expect(isPublicPath(p)).toBe(true))
})

test('the login URL carries the page asked for, path and query, but not the root', () => {
  expect(loginUrlFor(new URL('https://admin.example/')).toString()).toBe('https://admin.example/login')
  const login = loginUrlFor(new URL('https://admin.example/orders?tab=schedule'))
  expect(login.pathname).toBe('/login')
  expect(login.searchParams.get('callbackUrl')).toBe('/orders?tab=schedule')
})

describe('loginPathFor', () => {
  test('the path asked for rides along as callbackUrl', () => {
    expect(loginPathFor('/orders?tab=schedule')).toBe('/login?callbackUrl=%2Forders%3Ftab%3Dschedule')
  })
  test('the root, nothing, or anything safeCallbackUrl refuses is plain /login', () => {
    for (const raw of [null, '', '/', '//evil.example', 'https://evil.example/x', '/\\evil.example', '/login?callbackUrl=/x', '/.//evil.example']) {
      expect(loginPathFor(raw), String(raw)).toBe('/login')
    }
  })
})

test("the website's /api/store is public by whole segments, and reaches nothing else through '..'", () => {
  ;['/api/store/catalog', '/api/store/photo/abc', '/api/store'].forEach((p) => expect(isPublicPath(p), p).toBe(true))
  ;['/api/stores', '/api/storex/catalog', '/api/store/../orders', '/api/store/%2e%2e/tasks', '/api/catalog/upload'].forEach((p) => expect(isPublicPath(p), p).toBe(false))
})
