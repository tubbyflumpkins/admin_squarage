import { requireSiteBaseUrl, siteBaseUrl } from './site'

test('the site\'s own base is NEXTAUTH_URL, trimmed; unset or blank is none', () => {
  expect(siteBaseUrl({ NEXTAUTH_URL: ' https://admin.example.test ' })).toBe('https://admin.example.test')
  expect(siteBaseUrl({ NEXTAUTH_URL: '  ' })).toBeUndefined()
  expect(siteBaseUrl({})).toBeUndefined()
})

test('requireSiteBaseUrl throws with none: there is no address to give a customer', () => {
  vi.stubEnv('NEXTAUTH_URL', '')
  expect(() => requireSiteBaseUrl()).toThrow('No NEXTAUTH_URL')
  vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
  expect(requireSiteBaseUrl()).toBe('https://admin.example.test')
  vi.unstubAllEnvs()
})
