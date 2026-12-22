// @vitest-environment node
import { fakeDeps, SECRET, CUSTOMER } from './checkoutFakes'
import { liveDeps, quoteOrderShipping, quoteShipping, startCheckout } from './checkoutLive'
import { PAY, STATUS, fakeOrderStripe, fakeOrders } from './payOrderFakes'

// The two routes' own entry points, with a real Request carrying a JSON body: the body must reach the core after
// the bearer check. (The core's tests hand it an already-parsed object, which cannot catch a body that never arrives.)

vi.mock('server-only', () => ({}))

const post = (url: string, body: unknown, secret: string | null = SECRET) =>
  new Request(`http://127.0.0.1${url}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-store-client-ip': '203.0.113.50', ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) }, body: JSON.stringify(body) })
const ADDRESS = { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code } }

describe('the routes read a JSON body after the bearer check', () => {
  test('start: a valid cart in a real request is read and answered 200; a wrong secret is 401 and the body is never read', async () => {
    const deps = fakeDeps()
    const answer = await startCheckout(post('/api/store/checkout', { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }), deps)
    expect(answer.status).toBe(200)
    expect(await answer.json()).toMatchObject({ subtotalCents: 20_000, delivery: 'ship' })
    const refused = post('/api/store/checkout', { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }, 'wrong')
    expect((await startCheckout(refused, deps)).status).toBe(401)
    expect(refused.bodyUsed).toBe(false)
  })

  test('shipping: a full address in a real request is read and priced; each route keeps working across a second use', async () => {
    const deps = fakeDeps()
    const started = (await (await startCheckout(post('/api/store/checkout', { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }), deps)).json()) as { checkoutId: string }
    for (let n = 0; n < 2; n++) {
      const answer = await quoteShipping(post(`/api/store/checkout/${started.checkoutId}/shipping`, ADDRESS), started.checkoutId, deps)
      expect(answer.status).toBe(200)
      expect(((await answer.json()) as { options: unknown[] }).options.length).toBeGreaterThan(0)
    }
    const refused = post(`/api/store/checkout/${started.checkoutId}/shipping`, ADDRESS, null)
    expect((await quoteShipping(refused, started.checkoutId, deps)).status).toBe(401)
    expect(refused.bodyUsed).toBe(false)
  })

  test("an office order: its start and its shipping call in real requests; the token rides in the body, and a wrong secret never reads it", async () => {
    const stripe = fakeOrderStripe()
    const deps = fakeDeps({ orders: fakeOrders(stripe).store, settings: async () => ({ tax: false, pickupLocation: null }) })
    const started = await startCheckout(post('/api/store/checkout', { source: { kind: 'order', token: PAY } }), deps)
    expect(started.status).toBe(200)
    expect(started.headers.get('cache-control')).toBe('no-store')
    expect(await started.json()).toMatchObject({ statusToken: STATUS, number: 102, subtotalCents: 210_000 })
    for (let n = 0; n < 2; n++) {
      const answer = await quoteOrderShipping(post('/api/store/checkout/order/shipping', { token: PAY, ...ADDRESS }), deps)
      expect(answer.status).toBe(200)
      expect(answer.headers.get('cache-control')).toBe('no-store')
      expect(((await answer.json()) as { options: unknown[] }).options).toHaveLength(1)
    }
    const refused = post('/api/store/checkout/order/shipping', { token: PAY, ...ADDRESS }, null)
    expect((await quoteOrderShipping(refused, deps)).status).toBe(401)
    expect(refused.bodyUsed).toBe(false)
  })

  test("this server's own dependencies name an office order's store: its Stripe, its read and its statements", () => {
    const { orders } = liveDeps()
    expect(typeof orders.read).toBe('function')
    expect(typeof orders.store).toBe('function')
    expect('payments' in orders).toBe(true)
  })

  test('the handlers are built by each module from the kept limits and turns, never kept themselves: a stale set on globalThis cannot answer for the routes', async () => {
    const held = Symbol.for('squarage.store.checkout')
    ;(globalThis as Record<symbol, unknown>)[held] = { start: async () => ({ status: 422, body: { problem: 'invalid' } }), shipping: async () => ({ status: 422, body: {} }) }
    const answer = await startCheckout(post('/api/store/checkout', { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }), fakeDeps())
    expect(answer.status).toBe(200)
  })
})
