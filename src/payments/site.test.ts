import { linkOrigin, payBaseUrl, payLinkBaseInvalid, requirePayBaseUrl, siteBaseUrl } from './site'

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
