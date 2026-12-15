import { render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import PayForm, { fetchClientSecret } from './PayForm'
import { PAY_CHANGED, PAY_LOADING, PAY_RETRY } from './payWords'

// Stripe.js is never loaded here: the loader is stood in (no file but PayForm.tsx imports @stripe/*: scripts/stripeImports.ts)
const loadStripe = vi.hoisted(() => vi.fn(() => new Promise(() => {})))
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe }))
vi.mock('@stripe/react-stripe-js', () => ({
  EmbeddedCheckoutProvider: ({ options, children }: { options: { clientSecret: string }; children: unknown }) => (
    <div data-testid="provider" data-secret-given={String(options.clientSecret !== '')}>
      {children as never}
    </div>
  ),
  EmbeddedCheckout: () => <div data-testid="stripe-frame" />,
}))

const ENDPOINT = '/pay/e2eInventedPayTokenAAA/checkout'
const SECRET = 'cs_test_e2eInvented_secret_e2eInvented'
const KEY = 'pk_test_' + 'e2eInventedPublishable'

function answer(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })))
}
afterEach(() => {
  vi.unstubAllGlobals()
  loadStripe.mockClear()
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

test('the route has no form for it: its words, no frame, Stripe.js not loaded', async () => {
  answer(200, { problem: PAY_CHANGED })
  render(<PayForm endpoint={ENDPOINT} publishableKey={KEY} standIn={false} />)
  expect(await screen.findByText(PAY_CHANGED)).toBeInTheDocument()
  expect(screen.queryByTestId('stripe-frame')).toBeNull()
  expect(loadStripe).not.toHaveBeenCalled()
})

test("a secret: Stripe's form, mounted with it and the publishable key; the secret is not drawn", async () => {
  answer(200, { clientSecret: SECRET })
  const { container } = render(<PayForm endpoint={ENDPOINT} publishableKey={KEY} standIn={false} />)
  expect(await screen.findByTestId('stripe-frame')).toBeInTheDocument()
  expect(screen.getByTestId('provider')).toHaveAttribute('data-secret-given', 'true')
  expect(loadStripe).toHaveBeenCalledWith(KEY)
  expect(container.innerHTML).not.toContain(SECRET)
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
