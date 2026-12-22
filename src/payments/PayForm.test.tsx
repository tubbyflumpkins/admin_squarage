import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import PayForm, { FORM_WAIT_MS, fetchClientSecret } from './PayForm'
import { PAY_CHANGED, PAY_LOADING, PAY_RETRY } from './payWords'

// Stripe.js is never loaded here: the loader is stood in (no file but PayForm.tsx imports @stripe/*: scripts/stripeImports.ts).
// The stand-in Stripe behaves as Stripe.js was seen to against the real sandbox (2026-12-15): ONE Embedded Checkout
// object on a page at a time. An object lives from the call that makes it until its destroy(); a create while one
// lives is refused with Stripe.js's own words. `page.living` counts them, `page.wait` holds a create in flight
// until a test lets it go, and `embedded` records every mount and destroy.
const page = vi.hoisted(() => ({ living: 0, wait: null as Promise<void> | null }))
const embedded = vi.hoisted(() => ({ mount: vi.fn(), destroy: vi.fn() }))
const stripe = vi.hoisted(() => ({
  createEmbeddedCheckoutPage: vi.fn(async () => {
    if (page.living > 0) throw new Error('You cannot have multiple Embedded Checkout objects.')
    page.living += 1
    await page.wait
    let destroyed = false
    return {
      mount: (into: HTMLElement) => embedded.mount(into),
      destroy: () => {
        try {
          // A test may make this throw: the object is gone all the same
          embedded.destroy()
        } finally {
          if (!destroyed) page.living -= 1
          destroyed = true
        }
      },
    }
  }),
}))
const loadStripe = vi.hoisted(() => vi.fn(async (key: string): Promise<unknown> => (key ? stripe : null)))
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe }))
/** Stripe.js's own words for a second object, as the sandbox run read them. */
const MULTIPLE = 'You cannot have multiple Embedded Checkout objects.'

const ENDPOINT = '/pay/e2eInventedPayTokenAAA/checkout'
const OTHER_ENDPOINT = '/pay/e2eInventedPayTokenBBB/checkout'
const SECRET = 'cs_test_e2eInvented_secret_e2eInvented'
const OTHER_SECRET = 'cs_test_e2eInventedOther_secret_e2eInventedOther'
const KEY = 'pk_test_' + 'e2eInventedPublishable'
let keys = 0
/** A publishable key of its own per test: Stripe.js is loaded once per key on a page. */
const freshKey = () => `${KEY}${++keys}`

function answer(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })))
}
/** Each endpoint answers its own client secret. */
function answerEach(secrets: Record<string, string>) {
  vi.stubGlobal('fetch', vi.fn(async (endpoint: string) => new Response(JSON.stringify({ clientSecret: secrets[endpoint] }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
}
/** Holds every create in flight until the function it answers is called (or the test ends). */
let letCreatesGo = () => {}
function holdCreates(): () => void {
  page.wait = new Promise<void>((resolve) => (letCreatesGo = resolve))
  return letCreatesGo
}
/** Everything already asked for has answered: the fetch, Stripe.js, a create not held, React's own work. */
const settled = () => act(async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
})
/** The secrets Stripe's form was asked to be made with, in order. */
const madeWith = () => (stripe.createEmbeddedCheckoutPage.mock.calls as unknown as [{ clientSecret: string }][]).map(([options]) => options.clientSecret)

afterEach(async () => {
  // Whatever a test left on the page goes with it: no Embedded Checkout object is left living, mounted or half-made
  vi.useRealTimers()
  letCreatesGo()
  page.wait = null
  cleanup()
  try {
    await waitFor(() => expect(page.living).toBe(0))
  } finally {
    // One test's leftover is its own failure, not the next test's
    page.living = 0
    vi.unstubAllGlobals()
    loadStripe.mockClear()
    stripe.createEmbeddedCheckoutPage.mockClear()
    embedded.mount.mockReset()
    embedded.destroy.mockReset()
  }
})

test("the stand-in is as strict as Stripe.js: a second Embedded Checkout object while one lives is refused, with Stripe's words; after its destroy, another may be made", async () => {
  const first = await stripe.createEmbeddedCheckoutPage()
  await expect(stripe.createEmbeddedCheckoutPage()).rejects.toThrow(MULTIPLE)
  first.destroy()
  const second = await stripe.createEmbeddedCheckoutPage()
  second.destroy()
  expect(page.living).toBe(0)
  // One being made counts too: Stripe.js refused a create 1 ms after another, before the first had answered
  const letGo = holdCreates()
  const making = stripe.createEmbeddedCheckoutPage()
  await expect(stripe.createEmbeddedCheckoutPage()).rejects.toThrow(MULTIPLE)
  letGo()
  ;(await making).destroy()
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
  expect(page.living).toBe(1)
  unmount()
  expect(embedded.destroy).toHaveBeenCalledTimes(1)
  expect(page.living).toBe(0)
})

test('under React strict mode on the real path (as next dev runs it): one form made, mounted once, and never the try-again words', async () => {
  answer(200, { clientSecret: SECRET })
  const { container, unmount } = render(
    <StrictMode>
      <PayForm endpoint={ENDPOINT} publishableKey={freshKey()} standIn={false} />
    </StrictMode>,
  )
  await waitFor(() => expect(stripe.createEmbeddedCheckoutPage).toHaveBeenCalled())
  await settled()
  // One form, and Stripe.js asked for it once: the effect's first run was gone before its turn and made nothing
  expect(madeWith()).toEqual([SECRET])
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
  expect(embedded.mount).toHaveBeenCalledTimes(1)
  expect(embedded.destroy).not.toHaveBeenCalled()
  expect(page.living).toBe(1)
  const [into] = embedded.mount.mock.calls[0] as unknown as [HTMLElement]
  expect(into).toBe(container.querySelector('[data-pay-form="stripe"]'))
  unmount()
  expect(page.living).toBe(0)
})

test('the client secret changes while the first form is still being made: the next is not asked for until the first has answered and been destroyed', async () => {
  answerEach({ [ENDPOINT]: SECRET, [OTHER_ENDPOINT]: OTHER_SECRET })
  const key = freshKey()
  const letGo = holdCreates()
  const { rerender } = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(madeWith()).toEqual([SECRET]))
  rerender(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
  await settled()
  // The first is still being made: nothing else is asked of Stripe.js, nothing is mounted, nothing has failed
  expect(madeWith()).toEqual([SECRET])
  expect(embedded.mount).not.toHaveBeenCalled()
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
  letGo()
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
  // The stale one was destroyed unmounted, then the new one made and mounted
  expect(madeWith()).toEqual([SECRET, OTHER_SECRET])
  expect(embedded.destroy).toHaveBeenCalledTimes(1)
  expect(page.living).toBe(1)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
})

test('the client secret changes under a mounted form: it is destroyed, then the new one made and mounted', async () => {
  answerEach({ [ENDPOINT]: SECRET, [OTHER_ENDPOINT]: OTHER_SECRET })
  const key = freshKey()
  const { rerender } = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
  rerender(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(2))
  expect(madeWith()).toEqual([SECRET, OTHER_SECRET])
  expect(embedded.destroy).toHaveBeenCalledTimes(1)
  expect(page.living).toBe(1)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
})

test('the page goes while the form is still being made, then comes back (a back-navigation): the half-made one is destroyed when it answers, and only then is the next made', async () => {
  answer(200, { clientSecret: SECRET })
  const key = freshKey()
  const letGo = holdCreates()
  const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(madeWith()).toEqual([SECRET]))
  first.unmount()
  render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await settled()
  expect(madeWith()).toEqual([SECRET])
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
  letGo()
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
  expect(madeWith()).toEqual([SECRET, SECRET])
  expect(embedded.destroy).toHaveBeenCalledTimes(1)
  expect(page.living).toBe(1)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
})

test('the page goes while Stripe.js is still loading: no form is asked for at all', async () => {
  answer(200, { clientSecret: SECRET })
  let arrive: (loaded: unknown) => void = () => {}
  loadStripe.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)))
  const { unmount } = render(<PayForm endpoint={ENDPOINT} publishableKey={freshKey()} standIn={false} />)
  await waitFor(() => expect(loadStripe).toHaveBeenCalledTimes(1))
  await settled()
  unmount()
  arrive(stripe)
  await settled()
  expect(stripe.createEmbeddedCheckoutPage).not.toHaveBeenCalled()
  expect(page.living).toBe(0)
})

test('a form Stripe.js cannot mount is destroyed, not left half-made: the try-again words, and a reload mounts a new one', async () => {
  answer(200, { clientSecret: SECRET })
  const key = freshKey()
  embedded.mount.mockImplementationOnce(() => {
    throw new Error('IntegrationError')
  })
  const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  expect(await screen.findByText(PAY_RETRY)).toBeInTheDocument()
  expect(page.living).toBe(0)
  first.unmount()
  render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
  await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(2))
  expect(page.living).toBe(1)
  expect(screen.queryByText(PAY_RETRY)).toBeNull()
})

test('a destroy that throws is swallowed and never holds the turn: the next form still mounts, from a mounted form and from a half-made one', async () => {
  answerEach({ [ENDPOINT]: SECRET, [OTHER_ENDPOINT]: OTHER_SECRET })
  const key = freshKey()
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    // A mounted form whose destroy throws as the page goes
    const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
    embedded.destroy.mockImplementationOnce(() => {
      throw new Error('IntegrationError')
    })
    expect(() => first.unmount()).not.toThrow()
    expect(embedded.destroy).toHaveBeenCalledTimes(1)

    // A form still being made when its page goes, whose destroy throws as Stripe.js hands it over
    const letGo = holdCreates()
    const second = render(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(madeWith()).toEqual([SECRET, OTHER_SECRET]))
    second.unmount()
    embedded.destroy.mockImplementationOnce(() => {
      throw new Error('IntegrationError')
    })
    letGo()
    page.wait = null
    await waitFor(() => expect(embedded.destroy).toHaveBeenCalledTimes(2))

    // The turn was passed on both times: a third form is made and mounted, with no try-again words
    render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(2))
    expect(madeWith()).toEqual([SECRET, OTHER_SECRET, SECRET])
    expect(page.living).toBe(1)
    expect(screen.queryByText(PAY_RETRY)).toBeNull()
    await settled()
    expect(unhandled).not.toHaveBeenCalled()
    expect(said).not.toHaveBeenCalled()
  } finally {
    process.off('unhandledRejection', unhandled)
    said.mockRestore()
  }
})

describe('a form that is not on the page in time', () => {
  // The test's clock runs on with the real one (waitFor and the fetch need their own short waits), and `pass`
  // jumps it ahead: so the form's wait is asserted with seconds to spare on either side, never to the millisecond
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  const SPARE = 5_000
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  /** The blank area of a form asked for and not yet mounted or given up. */
  const waiting = (container: HTMLElement) => container.querySelector('[data-pay-form="stripe"]')
  const retries = () => screen.queryAllByText(PAY_RETRY).length

  test('Stripe.js never hands the form over: the try-again words after the wait, not a blank area for ever; no second form is ever asked for while it may still come; once it comes it is destroyed, and a later form mounts', async () => {
    expect(FORM_WAIT_MS).toBe(30_000)
    answerEach({ [ENDPOINT]: SECRET, [OTHER_ENDPOINT]: OTHER_SECRET })
    const key = freshKey()
    const letGo = holdCreates()
    const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(madeWith()).toEqual([SECRET]))
    await pass(FORM_WAIT_MS - SPARE)
    expect(retries()).toBe(0)
    expect(waiting(first.container)).not.toBeNull()
    await pass(SPARE)
    expect(retries()).toBe(1)
    expect(waiting(first.container)).toBeNull()

    // A later form on the same document, while the first may still be handed over: it waits its turn, then says
    // the same, and Stripe.js is never asked for a second object beside the first
    const second = render(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(waiting(second.container)).not.toBeNull())
    await pass(FORM_WAIT_MS)
    expect(retries()).toBe(2)
    expect(madeWith()).toEqual([SECRET])
    expect(page.living).toBe(1)

    // The first is handed over at last: destroyed unmounted. The second's turn comes, and it was given up: not made
    letGo()
    page.wait = null
    await waitFor(() => expect(page.living).toBe(0))
    await pass(0)
    expect(embedded.mount).not.toHaveBeenCalled()
    expect(madeWith()).toEqual([SECRET])

    // A form asked for after that is made and mounted
    first.unmount()
    second.unmount()
    render(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
    expect(madeWith()).toEqual([SECRET, OTHER_SECRET])
    expect(page.living).toBe(1)
    expect(retries()).toBe(0)
  })

  test('Stripe.js itself never loads: the try-again words after the wait, the load forgotten, and a later form on the same page loads it anew and mounts', async () => {
    answerEach({ [ENDPOINT]: SECRET, [OTHER_ENDPOINT]: OTHER_SECRET })
    const key = freshKey()
    loadStripe.mockImplementationOnce(() => new Promise<unknown>(() => {}))
    const first = render(<PayForm endpoint={ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(loadStripe).toHaveBeenCalledTimes(1))
    await pass(FORM_WAIT_MS - SPARE)
    expect(retries()).toBe(0)
    await pass(SPARE)
    expect(retries()).toBe(1)
    expect(waiting(first.container)).toBeNull()
    expect(stripe.createEmbeddedCheckoutPage).not.toHaveBeenCalled()

    // No object of the first's can ever be made now, so the next form does not wait for it
    render(<PayForm endpoint={OTHER_ENDPOINT} publishableKey={key} standIn={false} />)
    await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
    expect(loadStripe).toHaveBeenCalledTimes(2)
    expect(madeWith()).toEqual([OTHER_SECRET])
    expect(page.living).toBe(1)
    expect(retries()).toBe(1)
  })

  test('a form on the page in time is never given up: the wait passing changes nothing', async () => {
    answer(200, { clientSecret: SECRET })
    render(<PayForm endpoint={ENDPOINT} publishableKey={freshKey()} standIn={false} />)
    await waitFor(() => expect(embedded.mount).toHaveBeenCalledTimes(1))
    await pass(10 * FORM_WAIT_MS)
    expect(retries()).toBe(0)
    expect(embedded.destroy).not.toHaveBeenCalled()
    expect(page.living).toBe(1)
  })

  test('a page that goes before the wait is over never says try again, and a form made late for it is destroyed', async () => {
    answer(200, { clientSecret: SECRET })
    const letGo = holdCreates()
    const { unmount } = render(<PayForm endpoint={ENDPOINT} publishableKey={freshKey()} standIn={false} />)
    await waitFor(() => expect(madeWith()).toEqual([SECRET]))
    unmount()
    await pass(10 * FORM_WAIT_MS)
    letGo()
    await waitFor(() => expect(page.living).toBe(0))
    expect(embedded.mount).not.toHaveBeenCalled()
    expect(retries()).toBe(0)
  })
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
