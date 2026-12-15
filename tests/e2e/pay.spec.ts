import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { addLine, orderWrite } from '@/orders/statements'
import { PAY_CLEARING, PAY_CLOSED, PAY_CONFIRMING, PAY_PAID, PAY_RETRY } from '@/payments/payWords'
import { PAY_TOKEN } from '@/payments/payment'
import { sessionGuard, storeSession } from '@/payments/statements'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { fakeStripe, formOf } from './fakeStripe'
import { errorsOf, makeOrder, send } from './orders'

// The customer's payment link, signed out, with Stripe stood in by the run's fake (scripts/fakeStripe.ts). The
// specs never follow the 303 to Stripe: they read its Location. Every order here is named "E2E pay: …" and is
// deleted after each test; its tokens and session ids are invented. Each request carries an address of its own
// (x-forwarded-for, which the limiter keys on), so the limits are met only where a test means to meet them.

const PAY = 'E2E pay: '
const NAME = `${PAY}Invented Customer`
const EMAIL = 'invented.pay.customer@example.com'
const ADDRESS = '12 Invented Street\nPortland, OR 97201'
const STALE_SESSION = 'cs_test_e2eInventedStaleSession'

test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(async () => {
  await deleteOrdersNamed(PAY)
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
const pay = (request: APIRequestContext, token: string) => request.post(`/pay/${token}/checkout`, { headers: from(), maxRedirects: 0 })

test('the tokens below are the shape of real ones', () => {
  for (const n of [1, 999]) expect(tokenFor(n)).toMatch(PAY_TOKEN)
})

test('an open link: the order and one Pay button, nothing of the customer, no referrer, never stored, not indexed', async ({ page }) => {
  const errors = errorsOf(page)
  const token = tokenFor(1)
  const order = await linkedOrder(token)
  const response = (await open(page, `/pay/${token}`))!
  expect(response.status()).toBe(200)
  const headers = response.headers()
  expect(headers['referrer-policy']).toBe('no-referrer')
  expect(headers['cache-control']).toContain('no-store')
  expect(headers['x-robots-tag']).toBe('noindex, nofollow')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order #${order.number}`)
  await expect(page.getByRole('img', { name: 'Squarage' })).toBeVisible()
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Chuck$450.00`, `${PAY}Mateo chair4 × $200.00$800.00`])
  await expect(page.getByRole('definition')).toHaveText(['$125.00', '$0.00', '$1,375.00'])
  await expect(page.getByRole('button')).toHaveCount(1)
  const button = page.getByRole('button', { name: 'Pay' })
  await expect(button).toBeVisible()
  // A plain form to the checkout route: the browser's own POST, no script needed
  const form = page.locator('form', { has: button })
  await expect(form).toHaveAttribute('method', 'post')
  await expect(form).toHaveAttribute('action', `/pay/${token}/checkout`)

  // Nothing of the customer, in what shows or in the page's markup
  const html = await page.content()
  for (const detail of ['Invented Customer', EMAIL, '12 Invented Street', 'Portland', order.id]) expect(html).not.toContain(detail)
  // No office: no bar, no sign-in
  await expect(page.getByRole('navigation')).toHaveCount(0)
  // Opening the page makes no session
  expect(await fakeStripe.calls()).toEqual([])
  expect(errors).toEqual([])
})

test('Pay makes a session from the order, keeps it, and sends the customer to Stripe; a second Pay closes the first', async ({ request, baseURL }) => {
  const token = tokenFor(2)
  const order = await linkedOrder(token)
  const before = await storedOf(order.id)

  const first = await pay(request, token)
  expect(first.status()).toBe(303)
  const location = new URL(first.headers()['location'])
  expect([location.protocol, location.hostname]).toEqual(['https:', 'checkout.stripe.com'])
  expect(first.headers()['cache-control']).toBe('no-store')
  expect(first.headers()['referrer-policy']).toBe('no-referrer')

  const calls = await fakeStripe.calls()
  expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /v1/checkout/sessions'])
  const sent = formOf(calls[0])
  expect(sent).toMatchObject({
    mode: 'payment',
    client_reference_id: order.id,
    'metadata[order_id]': order.id,
    customer_email: EMAIL,
    'line_items[0][price_data][product_data][name]': `${PAY}Chuck`,
    'line_items[1][quantity]': '4',
    'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '12500',
    success_url: `${baseURL}/pay/${token}?note=back`,
    cancel_url: `${baseURL}/pay/${token}`,
  })
  // 23 hours from now, by this machine's clock
  const hours = (Number(sent.expires_at) - Date.now() / 1000) / 3600
  expect(hours).toBeGreaterThan(22.9)
  expect(hours).toBeLessThanOrEqual(23)
  // The session the customer was sent to is the one the order keeps; nothing else of the order moved
  const kept = await storedOf(order.id)
  expect(location.pathname.endsWith(kept.session!)).toBe(true)
  expect(kept.marker).toBe(before.marker)

  const second = await pay(request, token)
  expect(second.status()).toBe(303)
  const again = await fakeStripe.calls()
  expect(again.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /v1/checkout/sessions', `POST /v1/checkout/sessions/${kept.session}/expire`, 'POST /v1/checkout/sessions'])
  const now = await storedOf(order.id)
  expect(now.session).not.toBe(kept.session)
  expect(new URL(second.headers()['location']).pathname.endsWith(now.session!)).toBe(true)
})

test('back from Stripe and not yet paid: thanks, confirming, no Pay; and Pay while a payment lands says the same', async ({ page, request }) => {
  const token = tokenFor(3)
  const order = await linkedOrder(token)
  // The success address from history with no session stored (it failed, or was let go): Pay again, no confirming
  await open(page, `/pay/${token}?note=back`)
  await expect(page.getByRole('button', { name: 'Pay' })).toBeVisible()
  await expect(page.getByText(PAY_CONFIRMING)).toHaveCount(0)

  await database()`update orders set stripe_session_id = ${STALE_SESSION} where id = ${order.id}`
  await open(page, `/pay/${token}?note=back`)
  await expect(page.getByText(PAY_CONFIRMING)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pay' })).toHaveCount(0)
  // The page says nothing of the session it knows of
  expect(await page.content()).not.toContain(STALE_SESSION)

  await fakeStripe.session(STALE_SESSION, 'complete')
  const pressed = await pay(request, token)
  expect([pressed.status(), pressed.headers()['location']]).toEqual([303, `/pay/${token}?note=back`])
  expect((await fakeStripe.calls()).map((call) => call.path)).toEqual([`/v1/checkout/sessions/${STALE_SESSION}/expire`, `/v1/checkout/sessions/${STALE_SESSION}`])
  expect((await storedOf(order.id)).session).toBe(STALE_SESSION)
})

test('Stripe failing, or a session not on Checkout: back to the page to try again, and the order as it was', async ({ page, request }) => {
  const token = tokenFor(4)
  const order = await linkedOrder(token)
  const before = await storedOf(order.id)

  await fakeStripe.answer({ create: 'error' })
  const failed = await pay(request, token)
  expect([failed.status(), failed.headers()['location']]).toEqual([303, `/pay/${token}?note=retry`])
  expect(await storedOf(order.id)).toEqual(before)

  await fakeStripe.reset()
  await fakeStripe.answer({ create: 'elsewhere' })
  const elsewhere = await pay(request, token)
  expect([elsewhere.status(), elsewhere.headers()['location']]).toEqual([303, `/pay/${token}?note=retry`])
  const calls = await fakeStripe.calls()
  // The session made off Checkout is expired at once, never kept
  expect(calls.map((call) => call.path)).toEqual(['/v1/checkout/sessions', expect.stringMatching(/^\/v1\/checkout\/sessions\/cs_test_fake\w+\/expire$/)])
  expect(await storedOf(order.id)).toEqual(before)

  await open(page, `/pay/${token}?note=retry`)
  await expect(page.getByRole('alert').filter({ hasText: PAY_RETRY })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pay' })).toBeVisible()
})

test('the keep is compare-and-set on the real database: by the marker read as text, and nothing once a line changed', async () => {
  const token = tokenFor(5)
  const order = await linkedOrder(token)
  const read = await storedOf(order.id)
  // The marker read as text round-trips exactly (microseconds included): the keep takes with it
  expect((await send([storeSession(order.id, { token, marker: read.marker, read: null }, 'cs_test_e2eInventedKeptOnce')]))[0]).toHaveLength(1)
  // A second keep from the same read: the stored session is no longer the one read, so it takes nothing
  expect((await send([storeSession(order.id, { token, marker: read.marker, read: null }, 'cs_test_e2eInventedKeptTwice')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBe('cs_test_e2eInventedKeptOnce')

  // A line added (the guarded write, closing that session) moves the marker: a keep from before it takes nothing
  const now = await storedOf(order.id)
  await send(orderWrite(order.id, addLine({ id: crypto.randomUUID(), orderId: order.id, title: `${PAY}Green`, unitCents: 6_050 }), null, sessionGuard(order.id, now.session)))
  const after = await storedOf(order.id)
  expect(after.marker).not.toBe(now.marker)
  expect((await send([storeSession(order.id, { token, marker: now.marker, read: null }, 'cs_test_e2eInventedStale')]))[0]).toHaveLength(0)
  // A keep for another link takes nothing either
  expect((await send([storeSession(order.id, { token: tokenFor(6), marker: after.marker, read: null }, 'cs_test_e2eInventedOther')]))[0]).toHaveLength(0)
  expect((await storedOf(order.id)).session).toBeNull()
})

test('a link that never existed, a malformed one, a replaced one, one turned off and a cancelled order all answer alike: 404 and the calm words', async ({ page, request }) => {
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
    bodies.push(await page.locator('main').innerText())

    const pressed = await pay(request, token)
    expect([pressed.status(), pressed.headers()['location']]).toEqual([303, `/pay/${token}`])
  }
  // The same words, whatever the reason
  expect(new Set(bodies).size).toBe(1)
  expect(bodies[0]).not.toMatch(/#\d/)
  // The new token works; nothing asked Stripe
  await open(page, `/pay/${tokenFor(8)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order #${replaced.number}`)
  expect(await fakeStripe.calls()).toEqual([])
  expect(errors.filter((error) => !error.includes('404'))).toEqual([])
})

test('a paid order and one whose bank payment is clearing say so, with no Pay', async ({ page, request }) => {
  const paid = await linkedOrder(tokenFor(13))
  await database()`update orders set paid_day = current_date, paid_via = 'cash', due_day = current_date + 30 where id = ${paid.id}`
  const clearing = await linkedOrder(tokenFor(14))
  await database()`update orders set payment_pending_at = now() where id = ${clearing.id}`

  for (const [token, words, number] of [[tokenFor(13), PAY_PAID, paid.number], [tokenFor(14), PAY_CLEARING, clearing.number]] as const) {
    const response = (await open(page, `/pay/${token}?note=back`))!
    expect(response.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order #${number}`)
    await expect(page.getByText(words)).toBeVisible()
    await expect(page.getByRole('button')).toHaveCount(0)
    const pressed = await pay(request, token)
    expect([pressed.status(), pressed.headers()['location']]).toEqual([303, `/pay/${token}`])
  }
  expect(await fakeStripe.calls()).toEqual([])
})

test("two links never show each other's order", async ({ page }) => {
  const a = await linkedOrder(tokenFor(15), [{ title: `${PAY}Only on A`, quantity: 1, unitCents: 10_000 }])
  const b = await linkedOrder(tokenFor(16), [{ title: `${PAY}Only on B`, quantity: 1, unitCents: 20_000 }])
  await open(page, `/pay/${tokenFor(15)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order #${a.number}`)
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Only on A$100.00`])
  await open(page, `/pay/${tokenFor(16)}`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Order #${b.number}`)
  await expect(page.getByRole('listitem')).toHaveText([`${PAY}Only on B$200.00`])
  await expect(page.getByText('Only on A')).toHaveCount(0)
})

test('on a phone, 390px wide: nothing scrolls sideways and Pay is reachable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const token = tokenFor(17)
  await linkedOrder(token, [
    { title: `${PAY}Warped shelf in walnut with three shelves, a long name a customer reads on a phone`, quantity: 2, unitCents: 185_050 },
    { title: `${PAY}Chuck`, quantity: 1, unitCents: 45_000 },
  ])
  await open(page, `/pay/${token}`)
  const button = page.getByRole('button', { name: 'Pay' })
  await expect(button).toBeVisible()
  // The studio's name is on screen too
  const name = (await page.getByText('Squarage', { exact: true }).boundingBox())!
  expect(name.x).toBeGreaterThanOrEqual(0)
  expect(name.x + name.width).toBeLessThanOrEqual(390)
  const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(width.scroll).toBeLessThanOrEqual(width.client)
  await button.scrollIntoViewIfNeeded()
  await expect(button).toBeInViewport()
  const box = (await button.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  // The amounts stay on the screen beside the long title
  const amount = (await page.getByText('$3,701.00').boundingBox())!
  expect(amount.x + amount.width).toBeLessThanOrEqual(390)
})

test('the limits: the 61st view in a minute from one address and the 6th Pay are refused with 429 and the words', async ({ request }) => {
  const viewer = freshAddress()
  for (let i = 0; i < 60; i++) expect((await request.get(`/pay/${tokenFor(18)}`, { headers: { 'x-forwarded-for': viewer } })).status()).toBe(404)
  const refused = await request.get(`/pay/${tokenFor(18)}`, { headers: { 'x-forwarded-for': viewer } })
  expect(refused.status()).toBe(429)
  expect(await refused.text()).toBe('Too many tries. Wait a minute and try again.')

  const payer = freshAddress()
  for (let i = 0; i < 5; i++) expect((await request.post(`/pay/${tokenFor(19)}/checkout`, { headers: { 'x-forwarded-for': payer }, maxRedirects: 0 })).status()).toBe(303)
  const tooMany = await request.post(`/pay/${tokenFor(19)}/checkout`, { headers: { 'x-forwarded-for': payer }, maxRedirects: 0 })
  expect(tooMany.status()).toBe(429)
  expect(await tooMany.text()).toBe('Too many tries. Wait a minute and try again.')
})
