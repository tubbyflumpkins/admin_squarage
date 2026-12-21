import { expect, test, type APIRequestContext } from '@playwright/test'
import { E2E_CAPTURE_KEY, E2E_NO_PUBLISHABLE_PORT, E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { FAKE_COUPON } from '../../scripts/fakeStripe'
import { orderNumber } from '@/orders/order'
import { taskTitle } from '@/store/paidCheckout'
import { deleteCollectionsNamed, deleteOrdersNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { fakeStripe, formOf } from './fakeStripe'
import { deleteLinks, insertOption, newToken } from './links'
import { card } from './orders'
import { sessionCookie } from './session'
import { unique } from './stripeEvents'
import { admin } from './users'

// Discount codes on the website's own checkout, through the run's server on the tests' own database, Stripe stood
// in by the run's fake: a cart's session takes a promotion code and its paid order holds Stripe's discount and the
// code; a custom link's session takes none, and one paid with a discount all the same raises the owner's task.
// A code admin made (its promotion id beside a subscriber) is switched off at Stripe once its order is recorded,
// after the webhook's answer; a code admin did not make, and any code on a link, is left as it is.
// The code is applied at the fake as the customer applies one on the page (Stripe.js): no call of the app carries it.
//
// The welcome code itself is made through the popup's own endpoint on the run's second server, the only one told
// DISCOUNT_CODES=stripe (scripts/e2eEnv.ts): the route, the SDK's call to the fake, and the row with its promotion id.
//
// Everything is "E2E discount: …" and deleted after each test: the products and the collection by title, the orders
// by their customer's name, the checkouts by their lines' titles, the links by their tokens and customer, and the
// subscriber rows by their `source` or their invented address. Event ids are "evt_e2eDiscount…". Names, emails, addresses, codes and ids
// are invented. No assertion here is on a whole answer: only on the numbers and words the test itself set.

const PREFIX = 'E2E discount: '
const HANDLE_PREFIX = 'e2e-discount-'
const EVENT_PREFIX = 'evt_e2eDiscount'
const NAME = `${PREFIX}Invented Customer`
const EMAIL = 'invented.discount.customer@example.com'
const PHONE = '512-555-0144'
const TEXAS = { name: NAME, phone: PHONE, address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const AMOUNT_TASK = ' was paid an amount that does not match its checkout. Check it before building.'

/** The second server, the one that makes welcome codes at Stripe, and the addresses this spec subscribes (never a real domain: `.test` resolves nowhere). */
const CODES_SERVER = `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`
const SUBSCRIBE = `${CODES_SERVER}/api/email-capture/public/subscribe`
const SUBSCRIBER_PREFIX = 'e2e-discount-popup-'

const tokens: string[] = []

async function cleanUp() {
  const sql = database()
  await deleteLinks(PREFIX, tokens.splice(0))
  await deleteOrdersNamed(PREFIX)
  await sql`delete from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await sql`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
  await sql`delete from email_subscribers where left(source, length(${PREFIX})) = ${PREFIX} or left(email, length(${SUBSCRIBER_PREFIX})) = ${SUBSCRIBER_PREFIX}`
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
}
test.beforeAll(cleanUp)
test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(cleanUp)

/** One product On the website with one variant at $123.00. */
async function catalog() {
  const tag = crypto.randomUUID().slice(0, 8)
  const ids = { collection: crypto.randomUUID(), shelf: crypto.randomUUID(), oak: crypto.randomUUID() }
  const sql = database()
  await sql`insert into catalog_collections (id, handle, title) values (${ids.collection}, ${`${HANDLE_PREFIX}c-${tag}`}, ${`${PREFIX}collection`})`
  await sql`insert into catalog_products (id, handle, title, on_website, collection_id, option_names) values (${ids.shelf}, ${`${HANDLE_PREFIX}shelf-${tag}`}, ${`${PREFIX}Shelf`}, true, ${ids.collection}, '["Wood"]'::jsonb)`
  await sql`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${ids.oak}, ${ids.shelf}, 0, '["Oak"]'::jsonb, 12300)`
  return ids
}

/** A subscriber who was sent a welcome code that admin made in Stripe: the code's text beside the promotion code's id, and the code held by the fake. */
async function subscriber() {
  const tag = unique()
  const made = { id: `e2e-discount-${tag}`, code: `WELCOME10-${tag.slice(0, 6).toUpperCase()}`, promotion: `promo_e2eDiscount${tag}` }
  await database()`
    insert into email_subscribers (id, email, source, discount_code, stripe_promotion_code_id, consent_marketing)
    values (${made.id}, ${`e2e-discount-${tag}@example.com`}, ${`${PREFIX}spec`}, ${made.code}, ${made.promotion}, true)`
  await fakeStripe.hold(made.promotion, made.code)
  return made
}
/** Whether the fake's promotion code is still active, and the app's calls that named it. */
async function codeAt(promotion: string) {
  const held = (await fakeStripe.promotions()).find((one) => one.id === promotion)
  const calls = (await fakeStripe.calls()).filter((call) => call.path === `/v1/promotion_codes/${promotion}`)
  return { active: held?.active, calls: calls.map((call) => [call.method, Object.fromEntries(call.form)]) }
}
/** Long enough for the webhook's after-work to have run, where a test says something did NOT happen. */
const afterWork = () => new Promise((resolve) => setTimeout(resolve, 2_000))

/** Each request from an address of its own, so the limits are never met here. */
const headers = () => ({ Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })
type Totals = { subtotalCents: number; discountCents: number; shippingCents: number; taxCents: number; totalCents: number }

async function start(request: APIRequestContext, source: unknown, delivery: 'ship' | 'pickup') {
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source, delivery, contact: { name: NAME, email: EMAIL, phone: PHONE } } })
  expect(started.status()).toBe(200)
  const { checkoutId, statusToken } = (await started.json()) as { checkoutId: string; statusToken: string }
  const [row] = await database()`select order_id, stripe_session_id as session from checkouts where id = ${checkoutId}`
  return { checkoutId, statusToken, orderId: String(row.order_id), session: String(row.session) }
}
/** The address priced: the status, and the totals Stripe answered. */
async function priced(request: APIRequestContext, checkoutId: string) {
  const response = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: TEXAS })
  return { status: response.status(), totals: ((await response.json()) as { totals?: Totals }).totals }
}
/** The form of the session the app made (the one create call). */
async function sessionForm() {
  const creates = (await fakeStripe.calls()).filter((call) => call.method === 'POST' && call.path === '/v1/checkout/sessions')
  expect(creates).toHaveLength(1)
  return formOf(creates[0])
}
/** The money of the status answer, and nothing else of it. */
async function statusMoney(request: APIRequestContext, token: string) {
  const response = await request.get(`/api/store/order/${token}`, { headers: headers() })
  const body = (await response.json()) as Record<string, unknown>
  return { status: response.status(), state: body.state, subtotalCents: body.subtotalCents, discountCents: body.discountCents, shippingCents: body.shippingCents, taxCents: body.taxCents, totalCents: body.totalCents }
}
const orderOf = async (checkoutId: string) =>
  (await database()`
    select o.id, o.number, o.source, o.project_id, o.discount_cents, o.discount_code, o.shipping_cents, o.tax_cents, o.stripe_paid_cents, o.paid_day is not null as paid,
      (select e.outcome from stripe_events e where e.order_id = o.id and left(e.id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX} limit 1) as outcome
    from orders o where o.checkout_id = ${checkoutId}`)[0]
/** The titles of the order's tasks that are not its build tasks. */
const flagTasks = async (projectId: unknown) => (await database()`select title from tasks where project_id = ${String(projectId)} and title not like 'Build%'`).map((row) => String(row.title))

test("a cart's checkout paid with a welcome code: the order holds Stripe's discount and the code's text, its totals are after the discount on the order page and in the status answer, and no amount task is raised", async ({ request, baseURL, page, context }) => {
  const ids = await catalog()
  const welcome = await subscriber()
  const made = await start(request, { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, 'ship')

  // The session is made to take a code, and with none of its own
  const form = await sessionForm()
  expect(form.allow_promotion_codes).toBe('true')
  expect(Object.keys(form).filter((key) => key.startsWith('discounts'))).toEqual([])

  // The customer applies the code on the page, then gives the address: the totals answered are Stripe's, after the discount
  expect(await fakeStripe.apply(made.session, { promotion: welcome.promotion, percentOff: 10 })).toBe(true)
  const offered = await priced(request, made.checkoutId)
  expect(offered.status).toBe(200)
  // $246.00 of lines, 10% off: $24.60; shipping $15.00 (the flat test rate); Texas: no tax at the fake
  expect(offered.totals).toEqual({ subtotalCents: 24_600, discountCents: 2_460, shippingCents: 1_500, taxCents: 0, totalCents: 23_640 })
  // No call of the app named a discount or a code (the one flag that lets the page take a code is not one)
  for (const call of await fakeStripe.calls()) expect(call.form.filter(([key]) => key !== 'allow_promotion_codes' && /discount|promotion|coupon/.test(key))).toEqual([])

  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  await fakeStripe.complete(made.session, { email: EMAIL })
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])

  const order = await orderOf(made.checkoutId)
  expect(order).toMatchObject({ source: 'stripe', paid: true, discount_cents: 2_460, discount_code: welcome.code, shipping_cents: 1_500, tax_cents: 0, stripe_paid_cents: 23_640, outcome: 'paid' })
  expect(await flagTasks(order.project_id)).toEqual([])

  // The code is admin's own: switched off at Stripe after the answer, by one call that says only that
  await expect.poll(async () => (await codeAt(welcome.promotion)).active).toBe(false)
  expect((await codeAt(welcome.promotion)).calls).toEqual([['POST', { active: 'false' }]])
  // The subscriber's row is as it was
  expect(await database()`select discount_code, stripe_promotion_code_id from email_subscribers where id = ${welcome.id}`).toEqual([{ discount_code: welcome.code, stripe_promotion_code_id: welcome.promotion }])

  expect(await statusMoney(request, made.statusToken)).toEqual({ status: 200, state: 'paid', subtotalCents: 24_600, discountCents: 2_460, shippingCents: 1_500, taxCents: 0, totalCents: 23_640 })

  // The order page: the discount as a row of its own naming the code, the total after it, and no word that Stripe took another amount
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto(`/orders/${order.id}`)
  await expect(page.getByRole('heading', { level: 1, name: `Order ${orderNumber(Number(order.number))}`, exact: true })).toBeVisible()
  const receipt = card(page, 'Receipt')
  await expect(receipt.locator('dt')).toHaveText(['Subtotal', `Discount (${welcome.code})`, 'Shipping', 'Tax', 'Total'])
  await expect(receipt.locator('dd')).toHaveText(['$246.00', '-$24.60', '$15.00', '$0.00', '$236.40'])
  await expect(receipt.getByText(/Stripe took/)).toHaveCount(0)
})

test("a code admin did not make (one from Stripe's Dashboard) works too: a pickup with tax, the order records the promotion code's id, no amount task is raised, and the code is never switched off", async ({ request, baseURL }) => {
  const ids = await catalog()
  const made = await start(request, { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, 'pickup')
  const promotion = `promo_e2eDiscountDash${unique()}`
  await fakeStripe.hold(promotion, 'OWNERSCODE')
  expect(await fakeStripe.apply(made.session, { promotion, percentOff: 25 })).toBe(true)
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  // 25% of $246.00 is $61.50; tax $12.34 on what is left
  await fakeStripe.complete(made.session, { email: EMAIL, taxCents: 1_234 })
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])

  const order = await orderOf(made.checkoutId)
  expect(order).toMatchObject({ paid: true, discount_cents: 6_150, discount_code: promotion, shipping_cents: 0, tax_cents: 1_234, stripe_paid_cents: 24_600 - 6_150 + 1_234, outcome: 'paid' })
  expect(await flagTasks(order.project_id)).toEqual([])
  expect(await statusMoney(request, made.statusToken)).toMatchObject({ state: 'paid', subtotalCents: 24_600, discountCents: 6_150, shippingCents: 0, taxCents: 1_234, totalCents: 19_684 })
  await afterWork()
  expect(await codeAt(promotion)).toEqual({ active: true, calls: [] })
})

test("a link's checkout takes no code: its session is made without it and refuses one; paid with a discount all the same, the order is made from what Stripe took, the amount task is raised, and the code (one of admin's own) is not switched off", async ({ request, baseURL }) => {
  const token = newToken()
  tokens.push(token)
  const welcome = await subscriber()
  // A console at $1,200.00 with shipping fixed at $18.50
  await insertOption({ prefix: PREFIX, token, priceCents: 120_000, shippingCents: 1_850 })
  const made = await start(request, { kind: 'link', token, option: 1 }, 'ship')

  const form = await sessionForm()
  expect(Object.keys(form).filter((key) => key.startsWith('allow_promotion_codes') || key.startsWith('discounts'))).toEqual([])
  // As Stripe: a session not made to take codes refuses one, and stays as it was
  expect(await fakeStripe.apply(made.session)).toBe(false)
  const offered = await priced(request, made.checkoutId)
  expect(offered.status).toBe(200)
  expect(offered.totals).toEqual({ subtotalCents: 120_000, discountCents: 0, shippingCents: 1_850, taxCents: 0, totalCents: 121_850 })

  // The session discounted outside the app (what the paid check is for)
  expect(await fakeStripe.apply(made.session, { force: true, percentOff: 10, promotion: welcome.promotion })).toBe(true)
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  await fakeStripe.complete(made.session, { email: EMAIL })
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])

  const order = await orderOf(made.checkoutId)
  // The order is made, paid, from Stripe's own numbers: $1,200.00 less $120.00, plus $18.50
  expect(order).toMatchObject({ source: 'custom_link', paid: true, discount_cents: 12_000, discount_code: welcome.code, shipping_cents: 1_850, stripe_paid_cents: 109_850, outcome: 'paid_differs' })
  expect(await flagTasks(order.project_id)).toEqual([taskTitle('amount', Number(order.number))])
  expect(taskTitle('amount', Number(order.number)).endsWith(AMOUNT_TASK)).toBe(true)
  await afterWork()
  expect(await codeAt(welcome.promotion)).toEqual({ active: true, calls: [] })
})

test('a link paid with no discount is as it was: paid, no task', async ({ request, baseURL }) => {
  const token = newToken()
  tokens.push(token)
  await insertOption({ prefix: PREFIX, token, priceCents: 120_000, shippingCents: 1_850 })
  const made = await start(request, { kind: 'link', token, option: 1 }, 'ship')
  expect((await priced(request, made.checkoutId)).status).toBe(200)
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  await fakeStripe.complete(made.session, { email: EMAIL })
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  const order = await orderOf(made.checkoutId)
  expect(order).toMatchObject({ source: 'custom_link', paid: true, discount_cents: 0, discount_code: null, stripe_paid_cents: 121_850, outcome: 'paid' })
  expect(await flagTasks(order.project_id)).toEqual([])
})

test('the popup\'s endpoint under DISCOUNT_CODES=stripe: a new subscriber\'s code is made at Stripe under the welcome coupon, named by the row\'s id alone, and stored beside its promotion code\'s id', async ({ request }) => {
  const email = `${SUBSCRIBER_PREFIX}${unique()}@squarage.test`
  const before = Math.floor(Date.now() / 1000)
  const subscribe = (consentMarketing: boolean) => request.post(SUBSCRIBE, { headers: { 'X-API-Key': E2E_CAPTURE_KEY }, data: { email, consentMarketing } })

  const response = await subscribe(true)
  expect(response.status()).toBe(200)
  const answer = (await response.json()) as { success: boolean; message: string; discountCode?: string }
  expect(answer).toMatchObject({ success: true, message: 'Successfully subscribed to newsletter' })
  expect(answer.discountCode).toMatch(/^WELCOME10-[A-Z0-9]{6}$/)

  // The row, written by the route's own insert: the code as answered, beside the id Stripe gave it
  const rows = await database()`select id, discount_code, stripe_promotion_code_id, consent_marketing from email_subscribers where email = ${email}`
  expect(rows).toHaveLength(1)
  const [row] = rows
  const [made] = await fakeStripe.promotions()
  expect(await fakeStripe.promotions()).toHaveLength(1)
  expect(made).toMatchObject({ code: answer.discountCode, coupon: FAKE_COUPON, active: true, maxRedemptions: null })
  expect(row).toMatchObject({ discount_code: answer.discountCode, stripe_promotion_code_id: made.id, consent_marketing: true })

  // What Stripe was told: the coupon, the text, 30 days, and the subscriber by the row's id alone. No address, no limit on its uses
  expect(made.metadata).toEqual({ subscriber_id: row.id })
  const thirtyDays = 30 * 24 * 60 * 60
  expect(made.expiresAt).toBeGreaterThanOrEqual(before + thirtyDays - 5)
  expect(made.expiresAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + thirtyDays + 5)
  const creates = (await fakeStripe.calls()).filter((call) => call.method === 'POST' && call.path === '/v1/promotion_codes')
  expect(creates).toHaveLength(1)
  const form = formOf(creates[0])
  expect(Object.keys(form).sort()).toEqual(['code', 'expires_at', 'metadata[subscriber_id]', 'promotion[coupon]', 'promotion[type]'])
  expect(JSON.stringify(form)).not.toContain(email)

  // The same address again: the stored code is answered, and no second code is made
  const again = await subscribe(true)
  expect(await again.json()).toMatchObject({ success: true, isExisting: true, discountCode: answer.discountCode })
  expect(await fakeStripe.promotions()).toHaveLength(1)

  // Unsubscribed with a code of the caller's own in the body: the row keeps the code Stripe holds for it
  const off = await request.post(SUBSCRIBE, { headers: { 'X-API-Key': E2E_CAPTURE_KEY }, data: { email, consentMarketing: false, discountCode: 'mine' } })
  expect(await off.json()).toMatchObject({ success: true, isExisting: true })
  const [after] = await database()`select discount_code, stripe_promotion_code_id, consent_marketing from email_subscribers where id = ${row.id}`
  expect(after).toMatchObject({ discount_code: answer.discountCode, stripe_promotion_code_id: made.id, consent_marketing: false })
})

test('the run\'s main server makes no Stripe code, whatever this machine\'s own settings say: its popup endpoint is on Shopify codes with no shop to ask, so the subscriber is stored PENDING and Stripe is never called', async ({ request }) => {
  const email = `${SUBSCRIBER_PREFIX}${unique()}@squarage.test`
  const response = await request.post('/api/email-capture/public/subscribe', { headers: { 'X-API-Key': E2E_CAPTURE_KEY }, data: { email, consentMarketing: true } })
  expect(response.status()).toBe(200)
  // PENDING is never answered as a code
  expect(await response.json()).toEqual({ success: true, message: 'Successfully subscribed to newsletter' })
  const rows = await database()`select discount_code, stripe_promotion_code_id from email_subscribers where email = ${email}`
  expect(rows).toEqual([{ discount_code: 'PENDING', stripe_promotion_code_id: null }])
  expect(await fakeStripe.promotions()).toEqual([])
  expect((await fakeStripe.calls()).filter((call) => call.path.startsWith('/v1/promotion_codes'))).toEqual([])
})

test('the Emails tab\'s welcome sample follows DISCOUNT_CODES: on the server that makes Stripe codes it shows the fragment link on www, as a subscriber would be sent', async ({ page, context }) => {
  await context.addCookies([await sessionCookie(admin, CODES_SERVER)])
  await page.goto(`${CODES_SERVER}/emails`)
  await expect(page.getByRole('heading', { level: 1, name: 'Emails' })).toBeVisible()
  const frame = page.locator('iframe')
  await expect(frame).toHaveAttribute('srcdoc', /Welcome to Squarage/)
  await expect(frame).toHaveAttribute('srcdoc', /href="https:\/\/www\.squarage\.com\/collections#discount=WELCOME10-SAMPLE"/)
  await expect(frame).not.toHaveAttribute('srcdoc', /\?discount=/)
})
