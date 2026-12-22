// @vitest-environment node
import { after } from 'next/server'
import { eventReader } from '@/payments/stripe'
import { handleWebhook } from '@/payments/webhook'
import { POST } from './route'

vi.mock('@/payments/stripe', () => ({ eventReader: vi.fn() }))
vi.mock('@/payments/webhook', async (original) => ({ ...(await original<typeof import('@/payments/webhook')>()), handleWebhook: vi.fn() }))

// next/server's after runs its work once the response is sent; here the callbacks are held, so a test runs them when it chooses
vi.mock('next/server', async (original) => ({ ...(await original<typeof import('next/server')>()), after: vi.fn() }))
vi.mock('@/mail/orderMailLive', () => ({ sendRow: vi.fn(), waitingConfirmations: vi.fn() }))

const reader = { read: vi.fn() }

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return POST(new Request('http://127.0.0.1:3101/api/stripe/webhook', { method: 'POST', body, headers, duplex: 'half' } as RequestInit))
}

beforeEach(() => {
  vi.mocked(eventReader).mockReset().mockReturnValue(reader)
  vi.mocked(handleWebhook).mockReset().mockResolvedValue({ status: 200 })
  vi.mocked(after).mockReset()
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

describe('the confirmation email', () => {
  const sendRow = async () => (await import('@/mail/orderMailLive')).sendRow as unknown as ReturnType<typeof vi.fn>
  const waiting = async () => (await import('@/mail/orderMailLive')).waitingConfirmations as unknown as ReturnType<typeof vi.fn>

  test('an order made by the event: Stripe is answered 200 first, and nothing is sent until the answer is out', async () => {
    vi.mocked(handleWebhook).mockResolvedValue({ status: 200, paidOrderNumber: 41 })
    const send = await sendRow()
    ;(await waiting()).mockResolvedValue(['email1'])
    const response = await post('{}', { 'stripe-signature': 's' })
    expect(response.status).toBe(200)
    // queued for after the response, not run inside the request
    expect(after).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    await (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)()
    expect(send).toHaveBeenCalledExactlyOnceWith('email1')
  })

  test('a send that fails changes nothing Stripe was told, and the task never rejects', async () => {
    vi.mocked(handleWebhook).mockResolvedValue({ status: 200, paidOrderNumber: 41 })
    ;(await waiting()).mockRejectedValue(new Error('db down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await post('{}')).status).toBe(200)
    await expect(Promise.resolve().then(() => (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)())).resolves.toBeUndefined()
  })

  test('the scheduler throwing still answers Stripe 200 for a committed payment', async () => {
    vi.mocked(handleWebhook).mockResolvedValue({ status: 200, paidOrderNumber: 41 })
    vi.mocked(after).mockImplementation(() => {
      throw new Error('outside a request scope')
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const response = await post('{}')
    expect(response.status).toBe(200)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not be scheduled'))
  })

  test('an event that made no order queues no mail, and neither does a refusal', async () => {
    await post('{}')
    vi.mocked(handleWebhook).mockResolvedValue({ status: 400 })
    await post('{}')
    expect(after).not.toHaveBeenCalled()
  })
})

test('the work a payment hands over (a link\'s other sessions expired) is scheduled after the answer, beside the confirmation, and a scheduler that throws changes nothing', async () => {
  const expire = vi.fn(async () => {})
  vi.mocked(handleWebhook).mockResolvedValue({ status: 200, paidOrderNumber: 7, later: [expire] })
  const response = await post('{"id":"evt_x"}', { 'stripe-signature': 't=1,v1=abc' })
  expect(response.status).toBe(200)
  // the confirmation and the expiry, each handed to after; the expiry itself has not run
  expect(vi.mocked(after)).toHaveBeenCalledTimes(2)
  expect(vi.mocked(after)).toHaveBeenCalledWith(expire)
  expect(expire).not.toHaveBeenCalled()

  vi.mocked(after).mockReset().mockImplementation(() => {
    throw new Error('no request scope')
  })
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const again = await post('{"id":"evt_x"}', { 'stripe-signature': 't=1,v1=abc' })
  expect(again.status).toBe(200)
  const said = errors.mock.calls.map((call) => String(call[0]))
  expect(said.some((line) => line.includes('the confirmation could not be scheduled'))).toBe(true)
  expect(said.some((line) => line.includes('follow-up work could not be scheduled'))).toBe(true)
  errors.mockRestore()
})
