// @vitest-environment node
import { fakeDeps, SECRET, CUSTOMER } from './checkoutFakes'
import { quoteShipping, startCheckout } from './checkoutLive'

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

  test('the handlers are built by each module from the kept limits and turns, never kept themselves: a stale set on globalThis cannot answer for the routes', async () => {
    const held = Symbol.for('squarage.store.checkout')
    ;(globalThis as Record<symbol, unknown>)[held] = { start: async () => ({ status: 422, body: { problem: 'invalid' } }), shipping: async () => ({ status: 422, body: {} }) }
    const answer = await startCheckout(post('/api/store/checkout', { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }), fakeDeps())
    expect(answer.status).toBe(200)
  })
})
