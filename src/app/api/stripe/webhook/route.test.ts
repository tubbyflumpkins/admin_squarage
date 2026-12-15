// @vitest-environment node
import { eventReader } from '@/payments/stripe'
import { handleWebhook } from '@/payments/webhook'
import { POST } from './route'

vi.mock('@/payments/stripe', () => ({ eventReader: vi.fn() }))
vi.mock('@/payments/webhook', async (original) => ({ ...(await original<typeof import('@/payments/webhook')>()), handleWebhook: vi.fn() }))

const reader = { read: vi.fn() }

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return POST(new Request('http://127.0.0.1:3101/api/stripe/webhook', { method: 'POST', body, headers, duplex: 'half' } as RequestInit))
}

beforeEach(() => {
  vi.mocked(eventReader).mockReset().mockReturnValue(reader)
  vi.mocked(handleWebhook).mockReset().mockResolvedValue({ status: 200 })
})

test('the raw body and the Stripe-Signature header go to the handler as they came, and its status is the answer', async () => {
  const body = '{"id":"evt_x", "spaced":  true}'
  const response = await post(body, { 'stripe-signature': 't=1,v1=abc' })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(vi.mocked(handleWebhook)).toHaveBeenCalledWith(body, 't=1,v1=abc', reader)
  for (const status of [400, 500] as const) {
    vi.mocked(handleWebhook).mockResolvedValueOnce({ status })
    expect((await post(body)).status).toBe(status)
  }
  expect(vi.mocked(handleWebhook).mock.calls[1][1]).toBe('')
})

test('no signing secret: the body is not read, and the handler answers 500', async () => {
  vi.mocked(eventReader).mockReturnValue(null)
  vi.mocked(handleWebhook).mockResolvedValue({ status: 500 })
  let pulled = false
  // highWaterMark 0: the stream pulls only when its body is read
  const body = new ReadableStream(
    {
      pull(controller) {
        pulled = true
        controller.close()
      },
    },
    { highWaterMark: 0 },
  )
  const response = await post(body)
  expect(response.status).toBe(500)
  expect(pulled).toBe(false)
  expect(vi.mocked(handleWebhook)).toHaveBeenCalledWith('', '', null)
})

test('a body over 64 KB of bytes read is 413 and never reaches the handler, whatever Content-Length says', async () => {
  const over = 'x'.repeat(64 * 1024 + 1)
  expect((await post(over, { 'content-length': '12' })).status).toBe(413)
  expect((await post('x'.repeat(64 * 1024))).status).toBe(200)
  expect(vi.mocked(handleWebhook)).toHaveBeenCalledTimes(1)
})

test('POST is the only method', async () => {
  const route = await import('./route')
  expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(['POST'])
})
