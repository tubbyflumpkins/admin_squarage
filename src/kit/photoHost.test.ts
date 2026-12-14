import { optimizable, photoHostOf, photoPatterns } from './photoHost'

// Invented hosts only: the store's real one is never written in this repo
const HOST = 'teststore123.public.blob.vercel-storage.com'

describe('photoHostOf', () => {
  test('a plain host name, as given, trimmed and in lower case', () => {
    expect(photoHostOf(HOST)).toBe(HOST)
    expect(photoHostOf(`  ${HOST.toUpperCase()}\n`)).toBe(HOST)
  })

  test.each([undefined, '', '   ', `https://${HOST}`, `${HOST}/catalog`, `${HOST}:443`, '*.public.blob.vercel-storage.com', '**', 'a..b.com', '.example.com', 'example.com.', 'user@example.com', 'exa mple.com', 'localhost'])(
    'none for %j: unset, a scheme, a path, a port, a wildcard, or not a dotted host name',
    (value) => {
      expect(photoHostOf(value)).toBeNull()
    },
  )
})

describe('optimizable', () => {
  test("a photo in our store: https, exactly our host, under /catalog/, no port, user, query or fragment", () => {
    expect(optimizable(`https://${HOST}/catalog/shopify/the-holly/1-holly.png`, HOST)).toBe(true)
    expect(optimizable(`https://${HOST}/catalog/7e2e/desk-Ab12Cd.jpg`, HOST)).toBe(true)
  })

  test.each([
    ['another host', 'https://cdn.shopify.com/s/files/1/x.png?v=1&width=1600'],
    ['a host that only ends like ours', `https://evil${HOST}/catalog/a.jpg`],
    ['a host that only starts like ours', `https://${HOST}.evil.example/catalog/a.jpg`],
    ['our host one level down', `https://x.${HOST}/catalog/a.jpg`],
    ['http', `http://${HOST}/catalog/a.jpg`],
    ['a port', `https://${HOST}:8443/catalog/a.jpg`],
    ['a user', `https://me@${HOST}/catalog/a.jpg`],
    ['a query', `https://${HOST}/catalog/a.jpg?download=1`],
    ['a fragment', `https://${HOST}/catalog/a.jpg#x`],
    ['outside /catalog/', `https://${HOST}/other/a.jpg`],
    ['the folder alone', `https://${HOST}/catalog`],
    ['a path on this site', '/presets/preset-warped.svg'],
    ['a kit picture', '/images/kit/chair.svg'],
    ['not an address', 'catalog/a.jpg'],
  ])('as it is: %s', (_, src) => {
    expect(optimizable(src, HOST)).toBe(false)
  })

  test('with no host configured, nothing is', () => {
    expect(optimizable(`https://${HOST}/catalog/a.jpg`, null)).toBe(false)
  })
})

describe('photoPatterns', () => {
  test("exactly one: our host, https, no port, under /catalog/, no query", () => {
    expect(photoPatterns(HOST)).toEqual([{ protocol: 'https', hostname: HOST, port: '', pathname: '/catalog/**', search: '' }])
  })

  test('none with no host', () => {
    expect(photoPatterns(null)).toEqual([])
  })
})

describe('next.config.ts', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  test('lets the optimizer fetch from our host alone, and from nowhere with the variable unset; nothing else about images is changed', async () => {
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', HOST)
    vi.resetModules()
    expect((await import('../../next.config')).default.images).toEqual({ remotePatterns: photoPatterns(HOST) })
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', '')
    vi.resetModules()
    expect((await import('../../next.config')).default.images).toEqual({ remotePatterns: [] })
    vi.stubEnv('NEXT_PUBLIC_PHOTO_HOST', '*.public.blob.vercel-storage.com')
    vi.resetModules()
    expect((await import('../../next.config')).default.images).toEqual({ remotePatterns: [] })
  })
})
