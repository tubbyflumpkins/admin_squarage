import { linkOrigin, payBaseUrl, payLinkBaseInvalid, payRedirect, requirePayBaseUrl, siteBaseUrl } from './site'

test('the site\'s own base is NEXTAUTH_URL, trimmed; unset or blank is none', () => {
  expect(siteBaseUrl({ NEXTAUTH_URL: ' https://admin.example.test ' })).toBe('https://admin.example.test')
  expect(siteBaseUrl({ NEXTAUTH_URL: '  ' })).toBeUndefined()
  expect(siteBaseUrl({})).toBeUndefined()
})

test('a link origin: https, or http on 127.0.0.1 only; an origin alone, nothing after it', () => {
  expect(linkOrigin('https://www.example.test')).toBe('https://www.example.test')
  expect(linkOrigin('https://www.example.test/')).toBe('https://www.example.test')
  expect(linkOrigin('http://127.0.0.1:3100')).toBe('http://127.0.0.1:3100')
  for (const refused of [
    'http://www.example.test',
    'http://localhost:3100',
    'https://www.example.test/shop',
    'https://www.example.test?x=1',
    'https://www.example.test#top',
    'https://user:pass@www.example.test',
    'javascript:alert(1)',
    'www.example.test',
    '',
  ]) {
    expect(linkOrigin(refused), refused).toBeNull()
  }
})

test('the payment link base: PAY_LINK_BASE when set and an origin; unset, or set but not one, the site\'s own base', () => {
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test' })).toBe('https://admin.example.test')
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: ' ' })).toBe('https://admin.example.test')
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: ' https://www.example.test ' })).toBe('https://www.example.test')
  // Not an origin (no scheme, a path, plain http elsewhere): treated as unset, never a throw
  for (const bad of ['www.example.test', 'https://www.example.test/pay', 'http://www.example.test']) {
    expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: bad }), bad).toBe('https://admin.example.test')
  }
  expect(payBaseUrl({ PAY_LINK_BASE: 'https://www.example.test/pay' })).toBeUndefined()
  expect(payBaseUrl({})).toBeUndefined()
})

test('payLinkBaseInvalid: true only when PAY_LINK_BASE is set and not an origin (Settings says so)', () => {
  expect(payLinkBaseInvalid({})).toBe(false)
  expect(payLinkBaseInvalid({ PAY_LINK_BASE: '  ' })).toBe(false)
  expect(payLinkBaseInvalid({ PAY_LINK_BASE: 'https://www.example.test' })).toBe(false)
  expect(payLinkBaseInvalid({ PAY_LINK_BASE: 'www.example.test' })).toBe(true)
  expect(payLinkBaseInvalid({ PAY_LINK_BASE: 'https://www.example.test/pay' })).toBe(true)
})

test('requirePayBaseUrl throws with none: there is no address to give a customer', () => {
  vi.stubEnv('NEXTAUTH_URL', '')
  vi.stubEnv('PAY_LINK_BASE', '')
  expect(() => requirePayBaseUrl()).toThrow('No base for a payment link')
  vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
  expect(requirePayBaseUrl()).toBe('https://admin.example.test')
  vi.stubEnv('PAY_LINK_BASE', 'https://www.example.test')
  expect(requirePayBaseUrl()).toBe('https://www.example.test')
  // An invalid one never throws: the site's own base
  vi.stubEnv('PAY_LINK_BASE', 'www.example.test/pay')
  expect(requirePayBaseUrl()).toBe('https://admin.example.test')
  vi.unstubAllEnvs()
})

describe("payRedirect: where this server's own /pay/<token> sends a customer", () => {
  const TOKEN = 'e2eInventedPayTokenAAA'
  const ADMIN = { NEXTAUTH_URL: 'https://admin.example.test' }
  const SET = { ...ADMIN, PAY_LINK_BASE: 'https://www.example.test' }
  const ownHost = ['admin.example.test']

  test('base unset, blank, or not an origin: nowhere, the page is served here as it always was', () => {
    for (const env of [ADMIN, { ...ADMIN, PAY_LINK_BASE: '' }, { ...ADMIN, PAY_LINK_BASE: '  ' }, { ...ADMIN, PAY_LINK_BASE: 'www.example.test' }, { ...ADMIN, PAY_LINK_BASE: 'https://www.example.test/pay' }, { ...ADMIN, PAY_LINK_BASE: 'http://www.example.test' }]) {
      expect(payRedirect(TOKEN, ownHost, env), JSON.stringify(env)).toBeNull()
    }
  })

  test("base set: the same token on the base, for a token known or not, with nothing of this server's address in it", () => {
    expect(payRedirect(TOKEN, ownHost, SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, [null, null], SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, [], SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, ownHost, { ...SET, PAY_LINK_BASE: ' https://www.example.test/ ' })).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, ownHost, SET)).not.toContain('admin')
    // No note and no query is carried
    expect(payRedirect(TOKEN, ownHost, SET)).not.toContain('?')
  })

  test('a token that is not a pay token is never put into an address: nowhere, and the page answers its own 404', () => {
    for (const token of ['', 'short', `${TOKEN}x`, '../login', '//evil.example.test', 'e2eInvented/PayTokenAA', 'e2eInvented?PayTokenAA']) expect(payRedirect(token, ownHost, SET), token).toBeNull()
  })

  test("a request that arrived through the base's own host is served here: a site that forwards /pay/* to this server never loops", () => {
    expect(payRedirect(TOKEN, ['www.example.test'], SET)).toBeNull()
    expect(payRedirect(TOKEN, ['WWW.Example.Test'], SET)).toBeNull()
    // The forwarded host is the base's and the host is this server's own, as a proxy sends them
    expect(payRedirect(TOKEN, ['www.example.test', 'admin.example.test'], SET)).toBeNull()
    expect(payRedirect(TOKEN, [null, 'www.example.test'], SET)).toBeNull()
    // A list of forwarded hosts
    expect(payRedirect(TOKEN, ['www.example.test, admin.example.test'], SET)).toBeNull()
    // Another host, or the same name on another port, is not the base
    expect(payRedirect(TOKEN, ['example.test'], SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, ['www.example.test:8443'], SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, ['www.example.test.evil.test'], SET)).toBe(`https://www.example.test/pay/${TOKEN}`)
    const local = { NEXTAUTH_URL: 'http://127.0.0.1:3100', PAY_LINK_BASE: 'http://127.0.0.1:3000' }
    expect(payRedirect(TOKEN, ['127.0.0.1:3100'], local)).toBe(`http://127.0.0.1:3000/pay/${TOKEN}`)
    expect(payRedirect(TOKEN, ['127.0.0.1:3000'], local)).toBeNull()
  })

  test('the base set to this server itself: served here, never a redirect to itself', () => {
    expect(payRedirect(TOKEN, ownHost, { ...ADMIN, PAY_LINK_BASE: 'https://admin.example.test' })).toBeNull()
  })
})
