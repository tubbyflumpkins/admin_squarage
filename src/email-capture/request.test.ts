import { clientIp, readJsonBody, UNREADABLE_BODY } from './request'
import { subscriberIp } from './subscriberIp'

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('http://127.0.0.1/api/email-capture/public/subscribe', { method: 'POST', body, headers })

describe('readJsonBody', () => {
  test('JSON within the limit is parsed, whatever its content type', async () => {
    expect(await readJsonBody(post('{"email":"a@b.co","consentMarketing":true}'))).toEqual({ email: 'a@b.co', consentMarketing: true })
    expect(await readJsonBody(post('null', { 'content-type': 'text/plain' }))).toBeNull()
    expect(await readJsonBody(post('[1]'))).toEqual([1])
  })

  test.each([
    ['not JSON', '{email:'],
    ['empty', ''],
    ['no body', null],
  ])('%s is UNREADABLE_BODY', async (_, body) => {
    expect(await readJsonBody(post(body))).toBe(UNREADABLE_BODY)
  })

  test('a body past the limit is UNREADABLE_BODY, by its declared length or by what arrives', async () => {
    const big = JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(100) })
    expect(await readJsonBody(post(big), 64)).toBe(UNREADABLE_BODY)
    // No declared length: a stream, counted as it is read
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode('x'.repeat(20)))
        c.close()
      },
    })
    const streamed = new Request('http://127.0.0.1/x', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    expect(await readJsonBody(streamed, 64)).toBe(UNREADABLE_BODY)
    expect(await readJsonBody(post('{"a":1}'), 64)).toEqual({ a: 1 })
  })
})

describe('clientIp', () => {
  const ip = (headers: Record<string, string>) => clientIp(new Headers(headers))
  test('the first forwarded address, else X-Real-IP, else unknown', () => {
    expect(ip({ 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7')
    expect(ip({ 'x-forwarded-for': ' 203.0.113.7 , 10.0.0.1' })).toBe('203.0.113.7')
    expect(ip({ 'x-real-ip': '203.0.113.8' })).toBe('203.0.113.8')
    expect(ip({ 'x-forwarded-for': '', 'x-real-ip': '203.0.113.8' })).toBe('203.0.113.8')
    expect(ip({})).toBe('unknown')
  })
  test('never longer than the column (45)', () => {
    expect(ip({ 'x-forwarded-for': 'x'.repeat(100) })).toHaveLength(45)
  })
})

// The website relays the popup's sign-up from its own server (admin mode): the visitor's address is then in
// X-Store-Client-IP, and it is believed only beside the store's bearer secret, as on the checkout's routes
describe('subscriberIp: whose limit a sign-up counts against, and whose address the row keeps', () => {
  const SECRET = 'unit-invented-store-secret'
  const SITE_SERVER = '198.51.100.20'
  const VISITOR = '203.0.113.7'
  const ip = (headers: Record<string, string>, secret: string | undefined = SECRET) => subscriberIp(new Headers({ 'x-forwarded-for': SITE_SERVER, ...headers }), secret)

  test("with the store's bearer secret, the address the website's server sent is the customer's", () => {
    expect(ip({ authorization: `Bearer ${SECRET}`, 'x-store-client-ip': VISITOR })).toBe(VISITOR)
    expect(ip({ authorization: `Bearer ${SECRET}`, 'x-store-client-ip': ' 2001:db8::7 ' })).toBe('2001:db8::7')
  })

  test('without the bearer it is exactly as before: the caller\'s own address, whatever header it sends (anyone can send a header)', () => {
    expect(ip({ 'x-store-client-ip': VISITOR })).toBe(SITE_SERVER)
    expect(ip({})).toBe(SITE_SERVER)
    expect(subscriberIp(new Headers({ 'x-store-client-ip': VISITOR }), SECRET)).toBe('unknown')
  })

  test('a bearer that is not the secret, a secret that is unset or blank, or the capture key in its place: the header is not believed', () => {
    expect(ip({ authorization: 'Bearer not-the-secret', 'x-store-client-ip': VISITOR })).toBe(SITE_SERVER)
    expect(ip({ authorization: SECRET, 'x-store-client-ip': VISITOR })).toBe(SITE_SERVER)
    expect(ip({ 'x-api-key': SECRET, 'x-store-client-ip': VISITOR })).toBe(SITE_SERVER)
    // (asked directly: the helper above would put the secret back for `undefined`)
    for (const unset of [undefined, '', '   ']) expect(subscriberIp(new Headers({ 'x-forwarded-for': SITE_SERVER, authorization: `Bearer ${SECRET}`, 'x-store-client-ip': VISITOR }), unset)).toBe(SITE_SERVER)
    expect(ip({ authorization: 'Bearer ', 'x-store-client-ip': VISITOR }, '')).toBe(SITE_SERVER)
  })

  test("with the bearer but no address sent, or one that is no address: the caller's own, never the header's text", () => {
    expect(ip({ authorization: `Bearer ${SECRET}` })).toBe(SITE_SERVER)
    for (const odd of ['', 'not an ip', '203.0.113.7, 10.0.0.1', '<script>', 'x'.repeat(60)]) expect(ip({ authorization: `Bearer ${SECRET}`, 'x-store-client-ip': odd }), odd).toBe(SITE_SERVER)
  })
})
