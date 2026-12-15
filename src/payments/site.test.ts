import { linkOrigin, payBaseUrl, requirePayBaseUrl, siteBaseUrl } from './site'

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

test('the payment link base: PAY_LINK_BASE when set, else NEXTAUTH_URL; one set but not an origin gives none', () => {
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test' })).toBe('https://admin.example.test')
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: ' ' })).toBe('https://admin.example.test')
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: ' https://www.example.test ' })).toBe('https://www.example.test')
  expect(payBaseUrl({ NEXTAUTH_URL: 'https://admin.example.test', PAY_LINK_BASE: 'http://www.example.test' })).toBeUndefined()
  expect(payBaseUrl({ PAY_LINK_BASE: 'https://www.example.test/pay' })).toBeUndefined()
  expect(payBaseUrl({})).toBeUndefined()
})

test('requirePayBaseUrl throws with none: there is no address to give a customer', () => {
  vi.stubEnv('NEXTAUTH_URL', '')
  vi.stubEnv('PAY_LINK_BASE', '')
  expect(() => requirePayBaseUrl()).toThrow('No base for a payment link')
  vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
  expect(requirePayBaseUrl()).toBe('https://admin.example.test')
  vi.stubEnv('PAY_LINK_BASE', 'https://www.example.test')
  expect(requirePayBaseUrl()).toBe('https://www.example.test')
  vi.stubEnv('PAY_LINK_BASE', 'ftp://www.example.test')
  expect(() => requirePayBaseUrl()).toThrow('No base for a payment link')
  vi.unstubAllEnvs()
})
