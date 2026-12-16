import { clientIp, readJsonBody, UNREADABLE_BODY } from './request'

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
