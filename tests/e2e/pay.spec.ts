import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test'
import { orderNumber } from '@/orders/order'
import { addLine, orderWrite } from '@/orders/statements'
import { PAY_CHANGED, PAY_CLEARING, PAY_CLOSED, PAY_CONFIRMING, PAY_LOADING, PAY_PAID, PAY_RETRY, PAY_SHOW_FORM } from '@/payments/payWords'
import { PAY_TOKEN, personTaskTitle } from '@/payments/payment'
import { sessionGuard, sessionStill, storeSession } from '@/payments/statements'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { E2E_NO_PUBLISHABLE_PORT, E2E_STORE_SITE_URL, E2E_TAX_PICKUP_LOCATION } from '../../scripts/e2eEnv'
import { fakeStripe, formOf } from './fakeStripe'
import { card, errorsOf, makeOrder, send } from './orders'
import { sessionCookie } from './session'
import { deliver, eventBody, sessionObject, unique, type Payment } from './stripeEvents'
import { admin } from './users'

// The customer's payment link, signed out, with Stripe stood in by the run's fake (scripts/fakeStripe.ts). The page
// mounts the payment form by itself; in this run the server tells it to mount a plain stand-in in place of Stripe's
// frame (embeddedStandIn: STRIPE_API_BASE points at the fake), so no page loads Stripe.js: every request to
// *.stripe.com is aborted and counted (noStripe), and the count must stay 0. Every order here is named "E2E pay: …"
// and is deleted after each test; its tokens, session ids and client secrets are invented. Each request carries an
// address of its own (x-forwarded-for, which the limiter keys on), so the limits are met only where a test means to.

const PAY = 'E2E pay: '
const NAME = `${PAY}Invented Customer`
const EMAIL = 'invented.pay.customer@example.com'
const ADDRESS = '12 Invented Street\nPortland, OR 97201'
const EVENT_PREFIX = 'evt_e2ePay'
const STALE_SESSION = 'cs_test_e2eInventedStaleSession'

test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(async () => {
  await deleteOrdersNamed(PAY)
  await database()`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
})

/**
 * A client address no other request of the run has used: invented, and new even when a failed test restarts the
 * worker (a counter would start over and meet the counts of the tests before it). The limiter takes it as a key.
 */
const freshAddress = () => `e2e-${crypto.randomUUID()}`
const from = () => ({ 'x-forwarded-for': freshAddress() })

/** An invented pay token, the shape of a real one. */
const tokenFor = (n: number) => `e2ePayInventedToken${String(n).padStart(3, '0')}`

/** An open order with a customer, two lines and shipping, and its link. */
async function linkedOrder(token: string, lines = [{ title: `${PAY}Chuck`, quantity: 1, unitCents: 45_000 }, { title: `${PAY}Mateo chair`, quantity: 4, unitCents: 20_000 }]) {
  const order = await makeOrder(NAME)
  const sql = database()
  await sql`update orders set customer_email = ${EMAIL}, address = ${ADDRESS}, shipping_cents = 12500, pay_token = ${token} where id = ${order.id}`
  for (const [position, line] of lines.entries()) {
    await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, ${position}, ${line.title}, ${line.quantity}, ${line.unitCents})`
  }
  return order
}
const storedOf = async (orderId: string) =>
  (await database()`select stripe_session_id as session, updated_at::text as marker, pay_token as token from orders where id = ${orderId}`)[0] as { session: string | null; marker: string; token: string | null }

async function open(page: Page, path: string) {
  await page.setExtraHTTPHeaders(from())
  return page.goto(path)
}
/** The page asking for its form (POST /pay/<token>/checkout), as PayForm does: the status and the JSON answer. */
async function ask(request: APIRequestContext, token: string, base = '') {
  const response = await request.post(`${base}/pay/${token}/checkout`, { headers: from(), maxRedirects: 0 })
  return { status: response.status(), body: (await response.json()) as { clientSecret?: string; problem?: string }, headers: response.headers() }
}
/** The stand-in the run's page mounts in place of Stripe's frame, once a client secret was fetched. */
const standIn = (page: Page) => page.locator('[data-pay-form="stand-in"]')
const STAND_IN_WORDS = 'Payment form stand-in. A client secret was fetched.'
/** Every request the page makes to Stripe, aborted: Stripe.js and its frames must never load in this run. */
async function noStripe(page: Page): Promise<string[]> {
  const asked: string[] = []
  await page.route(/^https:\/\/([a-z0-9-]+\.)*stripe\.com\//, (route) => {
    asked.push(new URL(route.request().url()).hostname)
    return route.abort()
  })
  return asked
}
/** The fake's calls, as `METHOD path`. */
const callsSaid = async () => (await fakeStripe.calls()).map((call) => `${call.method} ${call.path}`)

test('the tokens below are the shape of real ones', () => {
  for (const n of [1, 999]) expect(tokenFor(n)).toMatch(PAY_TOKEN)
})

test('an open link: the order, then the payment form under it by itself (no button), one embedded session asked for with the return address; nothing of the customer, never stored, not indexed', async ({ page, baseURL }) => {
  const errors = errorsOf(page)
  const stripeAsked = await noStripe(page)
  const token = tokenFor(1)
  const order = await linkedOrder(token)
  const before = await storedOf(order.id)
  const response = (await open(page, `/pay/${token}`))!
  expect(response.status()).toBe(200)
  const headers = response.headers()
  expect(headers['referrer-policy']).toBe('no-referrer')
  expect(headers['cache-control']).toContain('no-store')
  expect(headers['x-robots-tag']).toBe('noindex, nofollow')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(order.number)}`)
  // The studio's small logo: one picture, 320 px wide with its height from its own shape, in the brand green; no tiles
  const logo = page.getByRole('img', { name: 'Squarage Studio' })
  await expect(logo).toBeVisible()
  await expect(page.getByRole('img')).toHaveCount(1)
  const logoBox = (await logo.boundingBox())!
  expect(Math.round(logoBox.width)).toBe(320)
  expect(logoBox.height).toBeGreaterThan(30)
  expect(logoBox.height).toBeLessThan(33)
  expect(await logo.evaluate((svg) => getComputedStyle(svg).fill)).toBe('rgb(74, 155, 78)')
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Chuck$450.00`, `${PAY}Mateo chair4 × $200.00$800.00`])
  await expect(page.getByRole('definition')).toHaveText(['$125.00', '$0.00', '$1,375.00'])
  // The form area, mounted by itself: no Pay button, no form to post, no jump to another site
  await expect(standIn(page)).toHaveText(STAND_IN_WORDS)
  await expect(page.getByText(PAY_LOADING)).toHaveCount(0)
  await expect(page.getByRole('button')).toHaveCount(0)
  await expect(page.locator('form')).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe(`/pay/${token}`)

  // One embedded session, built from the order, returning to this page with the note
  const calls = await fakeStripe.calls()
  expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /v1/checkout/sessions'])
  const sent = formOf(calls[0])
  expect(sent).toMatchObject({
    mode: 'payment',
    ui_mode: 'embedded_page',
    return_url: `${baseURL}/pay/${token}?note=back`,
    'branding_settings[background_color]': '#fffaf4',
    'branding_settings[display_name]': 'Squarage',
    client_reference_id: order.id,
    'metadata[order_id]': order.id,
    customer_email: EMAIL,
    'line_items[0][price_data][product_data][name]': `${PAY}Chuck`,
    'line_items[1][quantity]': '4',
    'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '12500',
  })
  for (const gone of ['success_url', 'cancel_url', 'redirect_on_completion']) expect(sent).not.toHaveProperty(gone)
  // The request's fingerprint in the session's metadata (what a reuse is checked by), not the payment intent's
  expect(sent['metadata[request_fingerprint]']).toMatch(/^[0-9a-f]{64}$/)
  expect(sent).not.toHaveProperty('payment_intent_data[metadata][request_fingerprint]')
  // 23 hours from now, by this machine's clock
  const hours = (Number(sent.expires_at) - Date.now() / 1000) / 3600
  expect(hours).toBeGreaterThan(22.9)
  expect(hours).toBeLessThanOrEqual(23)
  // The order keeps that session; nothing else of it moved
  const kept = await storedOf(order.id)
  expect(kept.session).toMatch(/^cs_test_fake/)
  expect(kept.marker).toBe(before.marker)

  // Nothing of the customer, and not the client secret, in what shows or in the page's markup
  // The markup itself is never handed to expect: a failure names what was found, not the page
  const html = await page.content()
  expect(['Invented Customer', EMAIL, '12 Invented Street', 'Portland', order.id, kept.session!].filter((detail) => html.includes(detail))).toEqual([])
  expect(html.includes((await fakeStripe.clientSecretOf(kept.session!))!), 'the client secret in the markup').toBe(false)
  // No office: no bar, no sign-in. And Stripe.js was never loaded
  await expect(page.getByRole('navigation')).toHaveCount(0)
  expect(stripeAsked).toEqual([])
  expect(errors).toEqual([])
})

test('a reload hands back the same open session: read at Stripe, not made again, the order untouched', async ({ page }) => {
  const token = tokenFor(2)
  const order = await linkedOrder(token)
  await open(page, `/pay/${token}`)
  await expect(standIn(page)).toBeVisible()
  const first = await storedOf(order.id)
  await page.reload()
  await expect(standIn(page)).toBeVisible()
  expect(await callsSaid()).toEqual(['POST /v1/checkout/sessions', `GET /v1/checkout/sessions/${first.session}`])
  expect(await storedOf(order.id)).toEqual(first)
})

test('the checkout route answers JSON: the client secret, the same one again while the session is open, and a new one once the order changed', async ({ request }) => {
  const token = tokenFor(3)
  const order = await linkedOrder(token)
  const made = await ask(request, token)
  expect(made.status).toBe(200)
  expect(made.headers['content-type']).toContain('application/json')
  expect(made.headers['cache-control']).toBe('no-store')
  expect(made.headers['referrer-policy']).toBe('no-referrer')
  const kept = await storedOf(order.id)
  expect(Object.keys(made.body)).toEqual(['clientSecret'])

  // Asked again with the session open and the order as it was: the same secret, read at Stripe, nothing made or written
  const same = await ask(request, token)
  expect(same.body).toEqual(made.body)
  expect(await callsSaid()).toEqual(['POST /v1/checkout/sessions', `GET /v1/checkout/sessions/${kept.session}`])
  expect(await storedOf(order.id)).toEqual(kept)
  expect(made.body.clientSecret).toBe(await fakeStripe.clientSecretOf(kept.session!))

  // A line added (the guarded write, which forgets the session and moves the marker): the next ask makes a new one
  await send(orderWrite(order.id, addLine({ id: crypto.randomUUID(), orderId: order.id, title: `${PAY}Green`, unitCents: 6_050 }), null, sessionGuard(order.id, kept.session)))
  await fakeStripe.reset()
  const after = await ask(request, token)
  expect(after.body.clientSecret).toMatch(/_secret_/)
  expect(after.body.clientSecret).not.toBe(made.body.clientSecret)
  expect(await callsSaid()).toEqual(['POST /v1/checkout/sessions'])
  expect((await storedOf(order.id)).session).not.toBe(kept.session)
})

test("with Stripe Tax on, a pickup's session names the studio's tax location on every line, its typed amount among them; a shipped order's does not", async ({ request }) => {
  // The tax switch, on the tests' own copy only for this test, then put back as it was
  const [stored] = await database()`select value from settings where key = 'stripe_tax'`
  await database()`insert into settings (key, value, updated_at) values ('stripe_tax', 'true', now()) on conflict (key) do update set value = 'true'`
  try {
    const pickup = await linkedOrder(tokenFor(20))
    await database()`update orders set delivery = 'pickup' where id = ${pickup.id}`
    await linkedOrder(tokenFor(21))
    expect((await ask(request, tokenFor(20))).body.clientSecret).toMatch(/_secret_/)
    expect((await ask(request, tokenFor(21))).body.clientSecret).toMatch(/_secret_/)
    const [atStudio, byAddress] = (await fakeStripe.calls()).filter((call) => call.path === '/v1/checkout/sessions').map(formOf)
    for (const line of [0, 1]) {
      expect(atStudio).toMatchObject({
        [`line_items[${line}][price_data][product_data][tax_details][tax_code]`]: 'txcd_99999999',
        [`line_items[${line}][price_data][product_data][tax_details][performance_location]`]: E2E_TAX_PICKUP_LOCATION,
      })
      expect(atStudio).not.toHaveProperty(`line_items[${line}][price_data][product_data][tax_code]`)
      expect(byAddress).toMatchObject({ [`line_items[${line}][price_data][product_data][tax_code]`]: 'txcd_99999999' })
    }
    expect(atStudio).toMatchObject({ 'automatic_tax[enabled]': 'true', ui_mode: 'embedded_page' })
    // The delivery charge is taxed: Shipping and Handling Combined Charge, not the exempt Shipping code
    expect(byAddress).toMatchObject({ 'shipping_options[0][shipping_rate_data][tax_code]': 'txcd_92010000', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '12500' })
    expect(byAddress).not.toHaveProperty('line_items[2][quantity]')
    // A pickup's typed amount is a third line, on that same code, at the studio: a shipping option names no place,
    // and Stripe taxed it by the card's billing ZIP (the sandbox proof, 2026-12-22). So the pickup has no option
    expect(atStudio).toMatchObject({
      'line_items[2][price_data][unit_amount]': '12500',
      'line_items[2][quantity]': '1',
      'line_items[2][price_data][tax_behavior]': 'exclusive',
      'line_items[2][price_data][product_data][name]': 'Pickup',
      'line_items[2][price_data][product_data][tax_details][tax_code]': 'txcd_92010000',
      'line_items[2][price_data][product_data][tax_details][performance_location]': E2E_TAX_PICKUP_LOCATION,
    })
    expect(Object.keys(atStudio).filter((key) => key.startsWith('shipping_'))).toEqual([])
    expect(JSON.stringify(byAddress)).not.toContain(E2E_TAX_PICKUP_LOCATION)
  } finally {
    if (stored === undefined) await database()`delete from settings where key = 'stripe_tax'`
    else await database()`update settings set value = ${stored.value} where key = 'stripe_tax'`
  }
})

test('back from Stripe and not yet paid: thanks, confirming, no form, a way back to it; and asking while a payment lands says the same', async ({ page, request }) => {
  const token = tokenFor(4)
  const order = await linkedOrder(token)
  // The return address from history with no session stored (it failed, or was let go): the form, no confirming
  await open(page, `/pay/${token}?note=back`)
  await expect(standIn(page)).toBeVisible()
  await expect(page.getByText(PAY_CONFIRMING)).toHaveCount(0)

  await database()`update orders set stripe_session_id = ${STALE_SESSION} where id = ${order.id}`
  await fakeStripe.reset()
  await open(page, `/pay/${token}?note=back`)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  await expect(standIn(page)).toHaveCount(0)
  await expect(page.getByText(PAY_LOADING)).toHaveCount(0)
  // Confirming asks nothing of Stripe, and says nothing of the session it knows of
  expect(await fakeStripe.calls()).toEqual([])
  expect((await page.content()).includes(STALE_SESSION), 'the stale session in the markup').toBe(false)
  await expect(page.getByRole('link', { name: PAY_SHOW_FORM })).toHaveAttribute('href', `/pay/${token}`)

  await fakeStripe.session(STALE_SESSION, 'complete')
  const asked = await ask(request, token)
  expect([asked.status, asked.body]).toEqual([200, { problem: PAY_CONFIRMING }])
  expect(await callsSaid()).toEqual([`GET /v1/checkout/sessions/${STALE_SESSION}`])
  expect((await storedOf(order.id)).session).toBe(STALE_SESSION)
  // The way back to the form: the plain page, whose form area then says the same words
  await page.getByRole('link', { name: PAY_SHOW_FORM }).click()
  await expect(page).toHaveURL(new RegExp(`/pay/${token}$`))
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  await expect(standIn(page)).toHaveCount(0)
})

test("back from Stripe a moment before the payment's event lands: confirming, then the page says paid by itself, with no reload", async ({ page, request, baseURL }) => {
  const errors = errorsOf(page)
  const token = tokenFor(27)
  const order = await linkedOrder(token)
  expect((await ask(request, token)).body.clientSecret).toMatch(/_secret_/)
  const session = (await storedOf(order.id)).session!
  await open(page, `/pay/${token}?note=back`)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  // A mark a reload or a navigation would lose
  await page.evaluate(() => Object.assign(window, { e2eStayed: true }))

  // The event lands after the page was drawn (about a second later against real Stripe): 1 × $450, 4 × $200, $125 shipping
  const paid = eventBody('checkout.session.completed', sessionObject({ orderId: order.id, session, intent: `pi_e2ePay${unique()}`, amount: 137_500 }, 'paid', { email: EMAIL, street: '12 Invented Street' }), { id: `${EVENT_PREFIX}${unique()}` })
  expect(await deliver(request, paid.body)).toBe(200)
  expect((await database()`select outcome from stripe_events where id = ${paid.id}`)[0]?.outcome).toBe('paid')

  // The page reads itself again every 3 seconds: paid, no form, the same document at the same address
  await expect(page.getByText(PAY_PAID)).toBeVisible()
  await expect(page.getByText(PAY_CONFIRMING)).toHaveCount(0)
  await expect(standIn(page)).toHaveCount(0)
  expect(await page.evaluate(() => (window as { e2eStayed?: boolean }).e2eStayed)).toBe(true)
  expect(page.url()).toBe(`${baseURL}/pay/${token}?note=back`)
  expect(errors).toEqual([])
})

test("a re-read that fails (the limit's 429, a server failure, no connection, an action this build does not know) leaves the confirming page as it is, and the next one that works says paid", async ({ page, request, baseURL }) => {
  test.setTimeout(60_000)
  const token = tokenFor(28)
  const order = await linkedOrder(token)
  expect((await ask(request, token)).body.clientSecret).toMatch(/_secret_/)
  const session = (await storedOf(order.id)).session!
  await open(page, `/pay/${token}?note=back`)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  // A mark a reload or a navigation would lose; and nothing the page's own code throws goes unheard
  await page.evaluate(() => Object.assign(window, { e2eStayed: true }))
  const thrown: string[] = []
  page.on('pageerror', (error) => thrown.push(error.message))

  // From here every request for the page fails, each way in turn: the limit's own answer, a gateway's, no
  // connection at all, and the answer of a build that does not know the action (a deployment landed while the page
  // was open: Next's action ids change with a build). The last is the server's own answer, not a made-up one: the
  // ask goes on to the run's real server with an action id no build has. A navigation the page fell back to would
  // meet the same failures and show them in place of the page
  const UNKNOWN_ACTION = '00'.repeat(21)
  const failures: ((route: Route) => Promise<void>)[] = [
    (route) => route.fulfill({ status: 429, contentType: 'text/plain; charset=utf-8', body: 'Too many tries. Wait a minute and try again.' }),
    (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }),
    (route) => route.abort('internetdisconnected'),
    (route) => route.continue({ headers: { ...route.request().headers(), 'next-action': UNKNOWN_ACTION } }),
  ]
  let failed = 0
  const thePage = (url: URL) => url.pathname === `/pay/${token}`
  /** What the server itself answered an ask: its status, and Next's mark for an action it does not know. */
  const answered: [number, string | null][] = []
  page.on('response', (response) => {
    if (response.request().method() === 'POST' && thePage(new URL(response.url()))) answered.push([response.status(), response.headers()['x-nextjs-action-not-found'] ?? null])
  })
  await page.route(thePage, (route) => failures[failed++ % failures.length](route))

  // The payment lands while nothing gets through
  const paid = eventBody('checkout.session.completed', sessionObject({ orderId: order.id, session, intent: `pi_e2ePay${unique()}`, amount: 137_500 }, 'paid', { email: EMAIL, street: '12 Invented Street' }), { id: `${EVENT_PREFIX}${unique()}` })
  expect(await deliver(request, paid.body)).toBe(200)
  // Each kind of failure met at least once (a read every 3 seconds), and the page is as it was: the same words,
  // the same document, the same address
  await expect.poll(() => failed, { timeout: 30_000 }).toBeGreaterThanOrEqual(failures.length)
  // The stale-build answer was the real one: 404, marked by Next as an action it did not find
  await expect.poll(() => answered, { timeout: 10_000 }).toContainEqual([404, '1'])
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  await expect(page.getByRole('link', { name: PAY_SHOW_FORM })).toBeVisible()
  expect(await page.evaluate(() => (window as { e2eStayed?: boolean }).e2eStayed)).toBe(true)
  expect(page.url()).toBe(`${baseURL}/pay/${token}?note=back`)

  // The connection is back: the next read says paid, still the same document
  await page.unroute(thePage)
  await expect(page.getByText(PAY_PAID)).toBeVisible()
  await expect(page.getByText(PAY_CONFIRMING)).toHaveCount(0)
  expect(await page.evaluate(() => (window as { e2eStayed?: boolean }).e2eStayed)).toBe(true)
  expect(page.url()).toBe(`${baseURL}/pay/${token}?note=back`)
  expect(thrown).toEqual([])
})

test("the page's own limit met while it is confirming: the ask is counted as a view and refused, and the page stays as it is", async ({ page, request, baseURL }) => {
  const token = tokenFor(29)
  const order = await linkedOrder(token)
  await database()`update orders set stripe_session_id = ${STALE_SESSION} where id = ${order.id}`
  // One address for the page and for every view below: the limiter's key
  const viewer = freshAddress()
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': viewer })
  await page.goto(`/pay/${token}?note=back`)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  await page.evaluate(() => Object.assign(window, { e2eStayed: true }))
  const asks: number[] = []
  page.on('response', (response) => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname === `/pay/${token}`) asks.push(response.status())
  })

  // The rest of the minute's 60 views, from the same address (other tabs, say): the page's next asks are over it
  for (let i = 0; i < 59; i++) await request.get(`/pay/${tokenFor(31)}`, { headers: { 'x-forwarded-for': viewer } })
  await expect.poll(() => asks.filter((status) => status === 429).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  expect(await page.evaluate(() => (window as { e2eStayed?: boolean }).e2eStayed)).toBe(true)
  expect(page.url()).toBe(`${baseURL}/pay/${token}?note=back`)
})

test('Stripe failing, or a session with no client secret: try again, the session let go, and the order as it was', async ({ page, request }) => {
  const token = tokenFor(5)
  const order = await linkedOrder(token)
  const before = await storedOf(order.id)

  await fakeStripe.answer({ create: 'error' })
  const failed = await ask(request, token)
  expect([failed.status, failed.body]).toEqual([200, { problem: PAY_RETRY }])
  expect(await storedOf(order.id)).toEqual(before)
  // The page says the same where the form would be
  await open(page, `/pay/${token}`)
  await expect(page.getByText(PAY_RETRY)).toBeVisible()
  await expect(standIn(page)).toHaveCount(0)

  await fakeStripe.reset()
  await fakeStripe.answer({ create: 'nosecret' })
  const secretless = await ask(request, token)
  expect(secretless.body).toEqual({ problem: PAY_RETRY })
  // The session made with no secret is expired at once, never kept
  expect(await callsSaid()).toEqual(['POST /v1/checkout/sessions', expect.stringMatching(/^POST \/v1\/checkout\/sessions\/cs_test_fake\w+\/expire$/)])
  expect(await storedOf(order.id)).toEqual(before)

  // An old address saying retry: the words, and the form under them
  await fakeStripe.reset()
  await open(page, `/pay/${token}?note=retry`)
  await expect(page.getByRole('alert').filter({ hasText: PAY_RETRY })).toBeVisible()
  await expect(standIn(page)).toBeVisible()
})

test('the keep and the reuse are compare-and-set on the real database: by the marker read as text, and nothing once a line changed', async () => {
  const token = tokenFor(6)
  const order = await linkedOrder(token)
  const read = await storedOf(order.id)
  // The marker read as text round-trips exactly (microseconds included): the keep takes with it
  expect((await send([storeSession(order.id, { token, marker: read.marker, read: null }, 'cs_test_e2eInventedKeptOnce')]))[0]).toHaveLength(1)
  // A second keep from the same read: the stored session is no longer the one read, so it takes nothing
  expect((await send([storeSession(order.id, { token, marker: read.marker, read: null }, 'cs_test_e2eInventedKeptTwice')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBe('cs_test_e2eInventedKeptOnce')
  // The reuse's compare holds while the order is as read
  const now = await storedOf(order.id)
  expect((await send([sessionStill(order.id, { token, marker: now.marker, read: 'cs_test_e2eInventedKeptOnce' })]))[0]).toHaveLength(1)
  expect((await send([sessionStill(order.id, { token: tokenFor(7), marker: now.marker, read: 'cs_test_e2eInventedKeptOnce' })]))[0]).toHaveLength(0)

  // A line added (the guarded write, closing that session) moves the marker: a keep or a reuse from before it takes nothing
  await send(orderWrite(order.id, addLine({ id: crypto.randomUUID(), orderId: order.id, title: `${PAY}Green`, unitCents: 6_050 }), null, sessionGuard(order.id, now.session)))
  const after = await storedOf(order.id)
  expect(after.marker).not.toBe(now.marker)
  expect((await send([storeSession(order.id, { token, marker: now.marker, read: null }, 'cs_test_e2eInventedStale')]))[0]).toHaveLength(0)
  expect((await send([sessionStill(order.id, { token, marker: now.marker, read: 'cs_test_e2eInventedKeptOnce' })]))[0]).toHaveLength(0)
  // A keep for another link takes nothing either
  expect((await send([storeSession(order.id, { token: tokenFor(7), marker: after.marker, read: null }, 'cs_test_e2eInventedOther')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBeNull()

  // A replacement (the checkout read a session, expired it and made another). The order now holds none: Stripe's
  // expiry event for the one read got there first (it leaves the marker alone). The new one is kept all the same
  expect((await send([storeSession(order.id, { token, marker: after.marker, read: 'cs_test_e2eInventedRead' }, 'cs_test_e2eInventedNew')]))[0]).toHaveLength(1)
  // A second replacement from the same read (another tab): the order holds a session that is not the one read, so it takes nothing
  expect((await send([storeSession(order.id, { token, marker: after.marker, read: 'cs_test_e2eInventedRead' }, 'cs_test_e2eInventedLoser')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBe('cs_test_e2eInventedNew')
  // Still holding the one read (the event has not landed yet): the replacement takes its place
  expect((await send([storeSession(order.id, { token, marker: after.marker, read: 'cs_test_e2eInventedNew' }, 'cs_test_e2eInventedNewer')]))[0]).toHaveLength(1)
  // An absent session does not excuse a changed order: after a line change, a replacement from before it takes nothing
  await send(orderWrite(order.id, addLine({ id: crypto.randomUUID(), orderId: order.id, title: `${PAY}Blue`, unitCents: 1_000 }), null, sessionGuard(order.id, 'cs_test_e2eInventedNewer')))
  expect((await send([storeSession(order.id, { token, marker: after.marker, read: 'cs_test_e2eInventedNewer' }, 'cs_test_e2eInventedLate')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBeNull()
})

// Replacing a stored session, with Stripe's own expiry event for the old one in the way. Real Stripe sends
// `checkout.session.expired` about half a second after the checkout expires the stored session: it was seen landing
// on the webhook while the new session was still being made, clearing the order's stored session before the
// checkout kept the new one (2026-12-15). The fake sends that event here, at either moment.

/** An open order holding a session Stripe has open that the app did not build as it builds one now: no fingerprint, as every session made before fingerprints. */
async function orderWithOldSession(token: string, baseURL: string | undefined) {
  const order = await linkedOrder(token)
  const old = await fakeStripe.make({ mode: 'payment', ui_mode: 'embedded_page', client_reference_id: order.id, 'metadata[order_id]': order.id, return_url: `${baseURL}/pay/${token}?note=back` })
  await database()`update orders set stripe_session_id = ${old} where id = ${order.id}`
  return { order, old, before: await storedOf(order.id) }
}
const outcomeOf = async (eventId: string) => (await database()`select outcome from stripe_events where id = ${eventId}`)[0]?.outcome as string | undefined

test("a stored session replaced on the first load, with Stripe's expiry event for the old one landing before the new one is kept: the form's secret, and the new session is the stored one", async ({ request, baseURL }) => {
  const token = tokenFor(24)
  const { order, old, before } = await orderWithOldSession(token, baseURL)
  await fakeStripe.sendsExpired(baseURL, 'at_create', EVENT_PREFIX)

  const asked = await ask(request, token)
  // The old session's event landed between the expire and the keep, and forgot the session the order then held
  const sent = await fakeStripe.sent()
  expect(sent).toEqual([{ id: expect.stringContaining(EVENT_PREFIX), type: 'checkout.session.expired', session: old, status: 200 }])
  expect(await outcomeOf(sent[0].id)).toBe('expired')
  // And the replacement was kept all the same: its secret answered, the order holding it, open at Stripe
  expect([asked.status, Object.keys(asked.body)]).toEqual([200, ['clientSecret']])
  const kept = await storedOf(order.id)
  expect(kept.session).not.toBe(old)
  expect(kept.session).toMatch(/^cs_test_fake/)
  expect(kept.marker).toBe(before.marker)
  expect(asked.body.clientSecret).toBe(await fakeStripe.clientSecretOf(kept.session!))
  expect((await fakeStripe.sessions()).sort((a, b) => a.status.localeCompare(b.status))).toEqual([{ id: old, status: 'expired' }, { id: kept.session, status: 'open' }])
  // A reload hands the same one back: nothing more made, nothing more expired
  expect((await ask(request, token)).body).toEqual(asked.body)
  expect((await callsSaid()).filter((call) => call.startsWith('POST'))).toEqual(['POST /v1/checkout/sessions', `POST /v1/checkout/sessions/${old}/expire`, 'POST /v1/checkout/sessions'])
})

test("the same, with the old session's expiry event landing after the new one is kept: it is not the order's, and clears nothing", async ({ request, baseURL }) => {
  const token = tokenFor(25)
  const { order, old } = await orderWithOldSession(token, baseURL)
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)

  const asked = await ask(request, token)
  expect([asked.status, Object.keys(asked.body)]).toEqual([200, ['clientSecret']])
  const kept = await storedOf(order.id)
  expect(kept.session).not.toBe(old)
  expect(asked.body.clientSecret).toBe(await fakeStripe.clientSecretOf(kept.session!))

  const sent = await fakeStripe.deliverHeld()
  expect(sent).toEqual([{ id: expect.stringContaining(EVENT_PREFIX), type: 'checkout.session.expired', session: old, status: 200 }])
  expect(await outcomeOf(sent[0].id)).toBe('ignored')
  expect(await storedOf(order.id)).toEqual(kept)
  expect((await ask(request, token)).body).toEqual(asked.body)
})

test("two loads at once replacing one stored session, Stripe's expiry events landing as they go: one session stored and open, every other expired, and no secret answered but the stored one's", async ({ request, baseURL }) => {
  const token = tokenFor(26)
  const { order, old } = await orderWithOldSession(token, baseURL)
  await fakeStripe.sendsExpired(baseURL, 'at_create', EVENT_PREFIX)

  const answers = await Promise.all([ask(request, token), ask(request, token)])
  await fakeStripe.deliverHeld()
  const kept = await storedOf(order.id)
  expect(kept.session).toMatch(/^cs_test_fake/)
  expect(kept.session).not.toBe(old)
  const secret = await fakeStripe.clientSecretOf(kept.session!)
  // Each load got the stored session's secret or the try-again words, and at least one got the secret
  for (const answer of answers) expect([{ clientSecret: secret }, { problem: PAY_RETRY }]).toContainEqual(answer.body)
  expect(answers.map((answer) => answer.body)).toContainEqual({ clientSecret: secret })
  // Exactly one open session at Stripe, the stored one: the old one and any loser are expired
  expect((await fakeStripe.sessions()).filter((session) => session.status === 'open')).toEqual([{ id: kept.session, status: 'open' }])
  // No event cleared the session the order keeps: the old session's own was the order's when it landed (before any
  // new one was made), and a loser's is not the order's
  const sent = await fakeStripe.sent()
  expect(sent.filter((event) => event.session === old)).toHaveLength(1)
  for (const event of sent) expect(await outcomeOf(event.id), event.session === old ? 'the old session' : 'a loser').toBe(event.session === old ? 'expired' : 'ignored')
})

test('a link that never existed, a malformed one, a replaced one, one turned off and a cancelled order all answer alike: 404 and the calm words, no form', async ({ page, request }) => {
  const errors = errorsOf(page)
  const replaced = await linkedOrder(tokenFor(7))
  await database()`update orders set pay_token = ${tokenFor(8)} where id = ${replaced.id}`
  const off = await linkedOrder(tokenFor(9))
  await database()`update orders set pay_token = null where id = ${off.id}`
  const cancelled = await linkedOrder(tokenFor(10))
  await database()`update orders set cancelled_at = now() where id = ${cancelled.id}`

  const closed = [tokenFor(11), 'not-a-token', `${tokenFor(12)}x`, tokenFor(7), tokenFor(9), tokenFor(10)]
  const bodies: string[] = []
  for (const token of closed) {
    const response = (await open(page, `/pay/${token}`))!
    expect(response.status(), token === 'not-a-token' ? 'malformed' : 'closed').toBe(404)
    expect(response.headers()['referrer-policy']).toBe('no-referrer')
    expect(response.headers()['cache-control']).toContain('no-store')
    expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow')
    await expect(page.getByText(PAY_CLOSED)).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
    await expect(standIn(page)).toHaveCount(0)
    bodies.push(await page.locator('main').innerText())

    const asked = await ask(request, token)
    expect([asked.status, asked.body]).toEqual([200, { problem: PAY_CHANGED }])
  }
  // The same words, whatever the reason
  expect(new Set(bodies).size).toBe(1)
  expect(bodies[0]).not.toMatch(/#\d/)
  expect(await fakeStripe.calls()).toEqual([])
  // The new token works
  await open(page, `/pay/${tokenFor(8)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(replaced.number)}`)
  await expect(standIn(page)).toBeVisible()
  expect(errors.filter((error) => !error.includes('404'))).toEqual([])
})

test('a stray payment landing on an order that already has a link: the page is the calm closed one and asking makes no session, until it is refunded in full', async ({ page, request }) => {
  const errors = errorsOf(page)
  const token = tokenFor(30)
  const order = await linkedOrder(token)
  // What the webhook records for a no_items stray: the payment on an unpaid order (lines added back since)
  await database()`update orders set stripe_payment_intent_id = ${`pi_e2ePayStray${unique()}`}, stripe_paid_cents = 125000, stripe_paid_at = now() where id = ${order.id}`
  for (const refunded of [null, 25_000]) {
    await database()`update orders set refunded_cents = ${refunded} where id = ${order.id}`
    const response = (await open(page, `/pay/${token}`))!
    expect(response.status()).toBe(404)
    await expect(page.getByText(PAY_CLOSED)).toBeVisible()
    await expect(standIn(page)).toHaveCount(0)
    expect((await ask(request, token)).body).toEqual({ problem: PAY_CHANGED })
  }
  expect(await fakeStripe.calls()).toEqual([])
  expect((await storedOf(order.id)).session).toBeNull()

  // Refunded in full: Stripe holds nothing, and the link works again
  await database()`update orders set refunded_cents = 125000 where id = ${order.id}`
  await open(page, `/pay/${token}`)
  await expect(standIn(page)).toBeVisible()
  expect(errors.filter((error) => !error.includes('404'))).toEqual([])
})

test('a paid order and one whose bank payment is clearing say so, with no form', async ({ page, request }) => {
  const paid = await linkedOrder(tokenFor(13))
  await database()`update orders set paid_day = current_date, paid_via = 'cash', due_day = current_date + 30 where id = ${paid.id}`
  const clearing = await linkedOrder(tokenFor(14))
  await database()`update orders set payment_pending_at = now() where id = ${clearing.id}`

  for (const [token, words, number] of [[tokenFor(13), PAY_PAID, paid.number], [tokenFor(14), PAY_CLEARING, clearing.number]] as const) {
    const response = (await open(page, `/pay/${token}?note=back`))!
    expect(response.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(number)}`)
    await expect(page.getByText(words)).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
    await expect(standIn(page)).toHaveCount(0)
    await expect(page.getByText(PAY_LOADING)).toHaveCount(0)
    expect((await ask(request, token)).body).toEqual({ problem: PAY_CHANGED })
  }
  expect(await fakeStripe.calls()).toEqual([])
})

test("two links never show each other's order", async ({ page }) => {
  const a = await linkedOrder(tokenFor(15), [{ title: `${PAY}Only on A`, quantity: 1, unitCents: 10_000 }])
  const b = await linkedOrder(tokenFor(16), [{ title: `${PAY}Only on B`, quantity: 1, unitCents: 20_000 }])
  await open(page, `/pay/${tokenFor(15)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(a.number)}`)
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Only on A$100.00`])
  await open(page, `/pay/${tokenFor(16)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(b.number)}`)
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Only on B$200.00`])
  await expect(page.getByText('Only on A')).toHaveCount(0)
})

test('on a phone, 390px wide: nothing scrolls sideways and the form is under the order, on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const token = tokenFor(17)
  await linkedOrder(token, [
    { title: `${PAY}Warped shelf in walnut with three shelves, a long name a customer reads on a phone`, quantity: 2, unitCents: 185_050 },
    { title: `${PAY}Chuck`, quantity: 1, unitCents: 45_000 },
  ])
  await open(page, `/pay/${token}`)
  const form = standIn(page)
  await expect(form).toBeVisible()
  // The studio's small logo is on screen too, inside the column and centred in it
  const name = (await page.getByRole('img', { name: 'Squarage Studio' }).boundingBox())!
  expect(name.x).toBeGreaterThanOrEqual(16)
  expect(name.x + name.width).toBeLessThanOrEqual(390 - 16)
  expect(name.height).toBeGreaterThan(20)
  expect(Math.abs(name.x + name.width / 2 - 195)).toBeLessThanOrEqual(1)
  const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(width.scroll).toBeLessThanOrEqual(width.client)
  await form.scrollIntoViewIfNeeded()
  await expect(form).toBeInViewport()
  const box = (await form.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  // Under the order's card, not inside it
  const cardBox = (await page.locator('section').first().boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height)
  // The amounts stay on the screen beside the long title
  const amount = (await page.getByText('$3,701.00').boundingBox())!
  expect(amount.x + amount.width).toBeLessThanOrEqual(390)
})

test('the limits: the 61st view in a minute from one address and the 6th ask are refused with 429 and the words', async ({ request }) => {
  const viewer = freshAddress()
  for (let i = 0; i < 60; i++) expect((await request.get(`/pay/${tokenFor(18)}`, { headers: { 'x-forwarded-for': viewer } })).status()).toBe(404)
  const refused = await request.get(`/pay/${tokenFor(18)}`, { headers: { 'x-forwarded-for': viewer } })
  expect(refused.status()).toBe(429)
  expect(await refused.text()).toBe('Too many tries. Wait a minute and try again.')
  // Any other request to the page is a view too (Next would draw the page for it): a bare post, a form post
  for (const more of [{}, { data: '{}' }, { multipart: { field: 'e2eInvented' } }]) {
    const posted = await request.post(`/pay/${tokenFor(18)}`, { headers: { 'x-forwarded-for': viewer }, ...more })
    expect(posted.status()).toBe(429)
    expect(await posted.text()).toBe('Too many tries. Wait a minute and try again.')
  }
  // The form's own ask is not: its route counts it, so the page's limit being met does not stop a payment
  expect((await request.post(`/pay/${tokenFor(18)}/checkout`, { headers: { 'x-forwarded-for': viewer } })).status()).toBe(200)

  const payer = freshAddress()
  for (let i = 0; i < 5; i++) expect((await request.post(`/pay/${tokenFor(19)}/checkout`, { headers: { 'x-forwarded-for': payer } })).status()).toBe(200)
  const tooMany = await request.post(`/pay/${tokenFor(19)}/checkout`, { headers: { 'x-forwarded-for': payer } })
  expect(tooMany.status()).toBe(429)
  expect(await tooMany.json()).toEqual({ problem: 'Too many tries. Wait a minute and try again.' })
})

test("the link's hourly limit counts new sessions only: handing back the open one is free; the 21st new one in an hour is refused", async ({ request }) => {
  const token = tokenFor(22)
  const order = await linkedOrder(token)
  const first = await ask(request, token)
  // Thirty more asks while the session is open: each hands it back, none counted
  for (let i = 0; i < 30; i++) expect((await ask(request, token)).body).toEqual(first.body)
  expect((await callsSaid()).filter((call) => call === 'POST /v1/checkout/sessions')).toHaveLength(1)
  // Nineteen more new sessions (each made after the last one expired at Stripe): twenty in all, then refused
  for (let i = 0; i < 19; i++) {
    await fakeStripe.session((await storedOf(order.id)).session!, 'expired')
    expect((await ask(request, token)).body.clientSecret).toMatch(/_secret_/)
  }
  await fakeStripe.session((await storedOf(order.id)).session!, 'expired')
  const refused = await ask(request, token)
  expect([refused.status, refused.body]).toEqual([429, { problem: 'Too many tries. Try again in an hour.' }])
  expect(Number(refused.headers['retry-after'])).toBeGreaterThan(3500)
  expect((await callsSaid()).filter((call) => call === 'POST /v1/checkout/sessions')).toHaveLength(20)
})

test('the publishable key missing (the second server, the same build, the key blank): the calm closed page, no form, and no session made', async ({ page, request }) => {
  const errors = errorsOf(page)
  const base = `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`
  const token = tokenFor(23)
  const order = await linkedOrder(token)
  // The second server's pay link base is the run's invented site, so its own pay page is a redirect there
  // (pay-on-site.spec.ts). This page is asked for as a site that forwards /pay/* to it would ask: through the base's
  // own host, which is served here as before.
  const throughTheSite = { 'x-forwarded-host': new URL(E2E_STORE_SITE_URL).host }
  await page.setExtraHTTPHeaders({ ...from(), ...throughTheSite })
  const response = (await page.goto(`${base}/pay/${token}`))!
  expect(response.status()).toBe(404)
  await expect(page.getByText(PAY_CLOSED)).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payment link')
  await expect(standIn(page)).toHaveCount(0)
  const asked = await request.post(`${base}/pay/${token}/checkout`, { headers: { ...from(), ...throughTheSite }, maxRedirects: 0 })
  expect(await asked.json()).toEqual({ problem: PAY_CHANGED })
  expect(await fakeStripe.calls()).toEqual([])
  expect((await storedOf(order.id)).session).toBeNull()
  // The same order on the run's own server, with its key: open, with its form
  await open(page, `/pay/${token}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(order.number)}`)
  await expect(standIn(page)).toBeVisible()
  expect(errors.filter((error) => !error.includes('404'))).toEqual([])
})

// The whole payment path, Stripe stood in: the parts a person does go through the browser (an admin gets a link
// on the order's page; the customer opens it and the form mounts by itself, the stand-in in place of Stripe's
// frame, its session kept on the order), and what Stripe would send is a signed event posted to the running server
// (stripeEvents.ts). Then the order's page, the Schedule and the customer's page say what happened. The
// customer is a second browser context with no sign-in. Names, ids, emails and addresses are invented.

const WALK_TOTAL = 125_000
const WALK_WHO = { email: 'invented.walk.customer@example.com', street: '9 Invented Walk' }

/** An order with two lines (1 × $450, 4 × $200) and no link yet: the admin makes the link in the browser. */
async function unlinkedOrder() {
  const order = await makeOrder(`${PAY}Walk Customer`)
  const sql = database()
  for (const [position, line] of [{ title: `${PAY}Chuck`, quantity: 1, unitCents: 45_000 }, { title: `${PAY}Mateo chair`, quantity: 4, unitCents: 20_000 }].entries()) {
    await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, ${position}, ${line.title}, ${line.quantity}, ${line.unitCents})`
  }
  return order
}

/** The admin gets the order's link on its page; the path to it (the link's address is never printed). */
async function getLink(page: Page, orderId: string): Promise<string> {
  await page.goto(`/orders/${orderId}`)
  const link = card(page, 'Receipt').getByRole('group', { name: 'Payment link' })
  await link.getByRole('button', { name: 'Get payment link' }).click()
  const field = link.getByRole('textbox')
  await expect(field).toHaveValue(/\/pay\/[A-Za-z0-9_-]{22}$/)
  return new URL(await field.inputValue()).pathname
}

/** The customer's side: a browser with no sign-in, and a client address of its own for the limiter. */
async function customerPage(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: from() })
  customerContexts.push(context)
  return context.newPage()
}
/** The customers' browser contexts of the test running, closed after it whatever happened. */
const customerContexts: BrowserContext[] = []
test.afterEach(async () => {
  await Promise.all(customerContexts.splice(0).map((context) => context.close()))
})

/** The customer opens the link: the order, then the form by itself (the stand-in), and never a request to Stripe. */
async function openToPay(customer: Page, path: string) {
  const stripeAsked = await noStripe(customer)
  const answer = customer.waitForResponse((response) => response.url().endsWith(`${path}/checkout`) && response.request().method() === 'POST')
  await customer.goto(path)
  expect((await answer).status()).toBe(200)
  await expect(standIn(customer)).toHaveText(STAND_IN_WORDS)
  await expect(customer.getByRole('button')).toHaveCount(0)
  expect(stripeAsked).toEqual([])
}

/** The form's ask, as the page makes it: a client secret for a session kept on the order. */
async function askToPay(request: APIRequestContext, path: string) {
  const response = await request.post(`${path}/checkout`, { headers: from() })
  expect(response.status()).toBe(200)
  expect(((await response.json()) as { clientSecret?: string }).clientSecret).toMatch(/_secret_/)
}

/** The payment Stripe would report for the session the order holds now. */
async function paymentFor(orderId: string): Promise<Payment> {
  const stored = (await database()`select stripe_session_id as session from orders where id = ${orderId}`)[0]?.session as string | null
  expect(stored, 'Pay kept a session on the order').toMatch(/^cs_/)
  return { orderId, session: stored!, intent: `pi_e2ePay${unique()}`, amount: WALK_TOTAL }
}

/** Posts a signed event for a session's payment; 200 is the answer a verified event always gets. */
async function stripeSays(request: APIRequestContext, type: string, pay: Payment, paymentStatus: 'paid' | 'unpaid', outcome: string) {
  const event = eventBody(type, sessionObject(pay, paymentStatus, WALK_WHO), { id: `${EVENT_PREFIX}${unique()}` })
  expect(await deliver(request, event.body)).toBe(200)
  // The recorded outcome, not only what the page reads: `paid_differs` would also read "by Stripe"
  expect((await database()`select outcome from stripe_events where id = ${event.id}`)[0]?.outcome).toBe(outcome)
}

/** The Schedule's rows for this run's order: its two lines, each with a build task, in the To make group. */
async function expectOnSchedule(page: Page) {
  await page.goto('/orders/schedule')
  const toMake = page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: 'To make', exact: true }) })
  await expect(toMake.getByRole('row').filter({ hasText: `${PAY}Chuck` }).filter({ hasText: `${PAY}Walk Customer` }).first()).toBeVisible()
  await expect(toMake.getByRole('row').filter({ hasText: `4 × ${PAY}Mateo chair` }).first()).toBeVisible()
}

test.describe('the whole payment path, with Stripe stood in', () => {
  test('a card payment: link, page and its form, the signed completed event, and the order is paid by Stripe with its build tasks', async ({ page, context, browser, baseURL, request }) => {
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const errors = errorsOf(page)
    const order = await unlinkedOrder()
    const path = await getLink(page, order.id)

    const customer = await customerPage(browser, baseURL)
    await openToPay(customer, path)
    await expect(customer.getByRole('heading', { level: 1 })).toHaveText(`Order ${orderNumber(order.number)}`)
    await expect(customer.getByRole('definition').last()).toHaveText('$1,250.00')

    await stripeSays(request, 'checkout.session.completed', await paymentFor(order.id), 'paid', 'paid')

    await page.goto(`/orders/${order.id}`)
    await expect(card(page, 'Receipt').getByText(/^Paid by Stripe /)).toBeVisible()
    // Paid and still to make: the order is at its first step, with the day to build it by
    const status = card(page, 'Status')
    await expect(status.getByRole('list', { name: 'Status of the order' }).locator('button[aria-current="step"]')).toHaveText('Placed')
    await expect(status.getByText(/^Build by/)).toBeVisible()
    await expectOnSchedule(page)
    // Back from Stripe's form, as its return address brings the customer: paid, no form
    await customer.goto(`${path}?note=back`)
    await expect(customer.getByText(PAY_PAID)).toBeVisible()
    await expect(standIn(customer)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('a bank payment: completed unpaid reads clearing on the order and the page, then async_payment_succeeded pays it', async ({ page, context, browser, baseURL, request }) => {
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const errors = errorsOf(page)
    const order = await unlinkedOrder()
    const path = await getLink(page, order.id)
    const customer = await customerPage(browser, baseURL)
    await askToPay(request, path)
    const pay = await paymentFor(order.id)

    await stripeSays(request, 'checkout.session.completed', pay, 'unpaid', 'pending')
    await page.goto(`/orders/${order.id}`)
    await expect(page.getByText('Payment clearing', { exact: true }).first()).toBeVisible()
    await expect(card(page, 'Receipt').getByRole('group', { name: 'Payment link' }).getByText(/^A bank payment is clearing\./)).toBeVisible()
    await customer.goto(path)
    await expect(customer.getByText(PAY_CLEARING)).toBeVisible()
    await expect(standIn(customer)).toHaveCount(0)

    await stripeSays(request, 'checkout.session.async_payment_succeeded', pay, 'paid', 'paid')
    await page.goto(`/orders/${order.id}`)
    await expect(card(page, 'Receipt').getByText(/^Paid by Stripe /)).toBeVisible()
    await expect(page.getByText('Payment clearing', { exact: true })).toHaveCount(0)
    await expectOnSchedule(page)
    await customer.goto(path)
    await expect(customer.getByText(PAY_PAID)).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a bank payment that fails: the order is unpaid again, the failed-payment task is there, and the form is back', async ({ page, context, browser, baseURL, request }) => {
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const errors = errorsOf(page)
    const order = await unlinkedOrder()
    const path = await getLink(page, order.id)
    const customer = await customerPage(browser, baseURL)
    await askToPay(request, path)
    const pay = await paymentFor(order.id)

    await stripeSays(request, 'checkout.session.completed', pay, 'unpaid', 'pending')
    await customer.goto(path)
    await expect(customer.getByText(PAY_CLEARING)).toBeVisible()

    await stripeSays(request, 'checkout.session.async_payment_failed', pay, 'unpaid', 'failed')
    await page.goto(`/orders/${order.id}`)
    await expect(page.getByText('Unpaid', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Payment clearing', { exact: true })).toHaveCount(0)
    await expect(card(page, 'Receipt').getByRole('button', { name: 'Mark paid' })).toBeVisible()
    // The project's address leads to the order, whose page says the to-do in its notice (one sentence, so not an exact match)
    await page.goto(`/projects/${order.projectId}`)
    await expect(page).toHaveURL(new RegExp(`/orders/${order.id}$`))
    await expect(page.getByText(`Stripe needs you. ${personTaskTitle('failed', order.number)}.`)).toBeVisible()
    // and it is an open to-do of the order's project
    expect(await database()`select count(*)::int as n from tasks where project_id = ${order.projectId} and title = ${personTaskTitle('failed', order.number)} and completed_at is null`).toEqual([{ n: 1 }])
    // No build task went onto the Schedule
    expect(Number((await database()`select count(t.id)::int as n from order_items i join tasks t on t.id = i.task_id where i.order_id = ${order.id}`)[0].n)).toBe(0)

    await openToPay(customer, path)
    await expect(customer.getByText(PAY_CLEARING)).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
