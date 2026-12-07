import { isPublicPath, loginUrlFor, safeCallbackUrl } from './paths'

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
])('safeCallbackUrl(%j) = %s', (raw, out) => expect(safeCallbackUrl(raw)).toBe(out))

test('public paths', () => {
  ;['/login', '/api/auth/session', '/_next/static/a.js', '/fonts/a.woff2', '/images/logo_main.png', '/favicon.ico'].forEach((p) =>
    expect(isPublicPath(p)).toBe(true),
  )
  ;['/', '/orders', '/api/tasks', '/loginx', '/kit'].forEach((p) => expect(isPublicPath(p)).toBe(false))
})

test('a public prefix counts only as a whole path segment', () => {
  ;['/login/', '/api/auth', '/_next', '/fonts', '/images', '/favicon.png'].forEach((p) => expect(isPublicPath(p)).toBe(true))
  ;['/api/authx', '/api/auth-bypass', '/_nextx', '/fontsx/a', '/images2/a', '/imagesx', '/api', '/favicon/../orders'].forEach((p) =>
    expect(isPublicPath(p)).toBe(false),
  )
})

test('the login URL carries the page asked for, path and query, but not the root', () => {
  expect(loginUrlFor(new URL('https://admin.example/')).toString()).toBe('https://admin.example/login')
  const login = loginUrlFor(new URL('https://admin.example/orders?tab=schedule'))
  expect(login.pathname).toBe('/login')
  expect(login.searchParams.get('callbackUrl')).toBe('/orders?tab=schedule')
})
