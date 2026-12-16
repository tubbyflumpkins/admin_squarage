import { render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import PayForm, { fetchClientSecret } from './PayForm'
import { PAY_CHANGED, PAY_LOADING, PAY_RETRY } from './payWords'

// Stripe.js is never loaded here: the loader is stood in (no file but PayForm.tsx imports @stripe/*: scripts/stripeImports.ts).
// The stand-in Stripe makes an embedded checkout that records where it was mounted and whether it was destroyed.
const embedded = vi.hoisted(() => ({ mount: vi.fn(), destroy: vi.fn() }))
const stripe = vi.hoisted(() => ({ createEmbeddedCheckoutPage: vi.fn(async () => embedded) }))
const loadStripe = vi.hoisted(() => vi.fn(async (key: string): Promise<unknown> => (key ? stripe : null)))
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe }))

const ENDPOINT = '/pay/e2eInventedPayTokenAAA/checkout'
const SECRET = 'cs_test_e2eInvented_secret_e2eInvented'
const KEY = 'pk_test_' + 'e2eInventedPublishable'
let keys = 0
/** A publishable key of its own per test: Stripe.js is loaded once per key on a page. */
const freshKey = () => `${KEY}${++keys}`

function answer(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })))
}
afterEach(() => {
  vi.unstubAllGlobals()
  loadStripe.mockClear()
  stripe.createEmbeddedCheckoutPage.mockClear()
  embedded.mount.mockClear()
  embedded.destroy.mockClear()
})

test('fetchClientSecret: POSTs to the route; the secret, or the route\'s words; anything else is try again', async () => {
  answer(200, { clientSecret: SECRET })
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ clientSecret: SECRET })
  expect(vi.mocked(fetch).mock.calls[0]).toEqual([ENDPOINT, { method: 'POST', cache: 'no-store', credentials: 'same-origin' }])
  answer(200, { problem: PAY_CHANGED })
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ problem: PAY_CHANGED })
  answer(429, { problem: 'Too many tries. Wait a minute and try again.' })
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ problem: 'Too many tries. Wait a minute and try again.' })
  answer(500, 'not json')
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ problem: PAY_RETRY })
  answer(200, { clientSecret: '' })
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ problem: PAY_RETRY })
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))))
  expect(await fetchClientSecret(ENDPOINT)).toEqual({ problem: PAY_RETRY })
})

test('while the secret is fetched: a quiet line, no button', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  // An endpoint of its own: this ask never ends, and an ask in flight is shared by its endpoint
  render(<PayForm endpoint="/pay/e2eInventedPayTokenZZZ/checkout" publishableKey={KEY} standIn={false} />)
  expect(screen.getByText(PAY_LOADING)).toBeInTheDocument()
  expect(screen.queryAllByRole('button')).toEqual([])
})

test('the stand-in (browser tests): says a secret was fetched, never shows it, and never loads Stripe.js', async () => {
  answer(200, { clientSecret: SECRET })
  const { container } = render(<PayForm endpoint={ENDPOINT} publishableKey={KEY} standIn />)
  expect(await screen.findByText('Payment form stand-in. A client secret was fetched.')).toBeInTheDocument()
  expect(container.querySelector('[data-pay-form="stand-in"]')).not.toBeNull()
  expect(container.innerHTML).not.toContain(SECRET)
  expect(loadStripe).not.toHaveBeenCalled()
})

test('the route has no form for it: its words, nothing mounted, Stripe.js not loaded', async () => {
  answer(200, { problem: PAY_CHANGED })
  render(<PayForm endpoint={ENDPOINT} publishableKey={KEY} standIn={false} />)
  expect(await screen.findByText(PAY_CHANGED)).toBeInTheDocument()
  expect(loadStripe).not.toHaveBeenCalled()
})

test("a secret: Stripe's form made with it and the publishable key, mounted in the page, destroyed when the page goes; the secret is not drawn", async () => {
  answer(200, { clientSecret: SECRET })
  const key = freshKey()
  const { container, unmount } = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
  expect(loadStripe).toHaveBeenCalledWith(key)
  expect(stripe.createEmbeddedCheckoutPage).toHaveBeenCalledWith({ clientSecret: SECRET })
  const [into] = embedded.mount.mock.calls[0] as unknown as [HTMLElement]
  expect(into.closest('[data-pay-form="stripe"]')).not.toBeNull()
  expect(container.innerHTML).not.toContain(SECRET)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
  unmount()
  expect(embedded.destroy).toHaveBeenCalledTimes(1)
})

test.each([
  ['Stripe.js cannot be loaded (js.stripe.com blocked)', () => loadStripe.mockRejectedValueOnce(new Error('Failed to load Stripe.js'))],
  ['Stripe.js loads as nothing', () => loadStripe.mockResolvedValueOnce(null)],
  ['Stripe refuses the embedded form', () => stripe.createEmbeddedCheckoutPage.mockRejectedValueOnce(new Error('IntegrationError'))],
])('%s: the page\'s try-again words, no blank area, no unhandled rejection; a reload tries again', async (_, fail) => {
  answer(200, { clientSecret: SECRET })
  const key = freshKey()
  fail()
  const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  expect(await screen.findByText(PAY_RETRY)).toBeInTheDocument()
  expect(embedded.mount).not.toHaveBeenCalled()
  first.unmount()
  // A reload (a fresh mount on the same page): the failed load is not kept, so Stripe.js is asked for again
  render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
  expect(loadStripe.mock.calls.filter(([asked]) => asked === key)).toHaveLength(2)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
})

test('mounted twice at once (React does in development): one ask, shared by both', async () => {
  answer(200, { clientSecret: SECRET })
  render(
    <StrictMode>
      <PayForm endpoint={ENDPOINT} publishableKey={KEY} standIn />
    </StrictMode>,
  )
  expect(await screen.findByText('Payment form stand-in. A client secret was fetched.')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(1)
})
