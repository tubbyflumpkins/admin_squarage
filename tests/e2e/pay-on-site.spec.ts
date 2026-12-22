import { expect, test, type APIRequestContext } from '@playwright/test'
import { newStatusToken } from '@/store/checkout'
import { orderNumber } from '@/orders/order'
import { PAY_CHANGED } from '@/payments/payWords'
import { E2E_NO_PUBLISHABLE_PORT, E2E_STORE_API_SECRET, E2E_STORE_SITE_URL, E2E_TAX_PICKUP_LOCATION } from '../../scripts/e2eEnv'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { fakeStripe, formOf } from './fakeStripe'
import { card, makeOrder } from './orders'
import { sessionCookie } from './session'
import { deliver, eventBody, sessionObject, unique } from './stripeEvents'
import { admin } from './users'

// An office order paid on the WEBSITE's page (the design's "Paying an office order on the site"), through the run's
// server on the tests' own database, Stripe stood in by the run's fake: the start call with
// `source: { kind: 'order', token }`, the shipping call keyed by the same token, the status call, and the payment
// landing by the pay page's own path of the webhook. Then the pay link base: unset on the main server (admin's own
// page, as always), set on the second (the site's address, and a redirect). Every order here is named
// "E2E paysite: …" and deleted after each test; tokens, ids, emails and addresses are invented.

const PREFIX = 'E2E paysite: '
const NAME = `${PREFIX}Invented Customer`
const TYPED_EMAIL = 'invented.paysite.typed@example.com'
const EVENT_PREFIX = 'evt_e2ePaySite'
const SITE_BASED = `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`
const CALIFORNIA = { name: `${PREFIX}Invented Person`, phone: '310-555-0100', address: { line1: '12 Invented Street', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' } }
const LINES = [{ title: `${PREFIX}Chuck`, quantity: 1, unitCents: 45_000 }, { title: `${PREFIX}Mateo chair`, quantity: 4, unitCents: 20_000 }]
const SUBTOTAL = 125_000
const TAX = 10_000
const SHIPPING = 12_500

test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(async () => {
  // (one test here has the fake send refund events: off again before any other spec runs)
  await fakeStripe.reset()
  await deleteOrdersNamed(PREFIX)
  await database()`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
})

const headers = (more: Record<string, string> = {}) => ({ Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}`, ...more })
/** An invented pay token, the shape of a real one (22 url-safe characters). */
const newPayToken = () => `e2ePS${unique().slice(0, 17)}`

/** An open office order with two lines, a typed delivery amount and typed tax, its pay link and its status token. */
async function officeOrder(over: { delivery?: 'shipping' | 'local_delivery' | 'pickup'; shippingCents?: number; taxCents?: number } = {}) {
  const order = await makeOrder(NAME)
  const token = newPayToken()
  const statusToken = newStatusToken()
  const sql = database()
  await sql`update orders set customer_email = ${TYPED_EMAIL}, delivery = ${over.delivery ?? 'shipping'}, shipping_cents = ${over.shippingCents ?? SHIPPING}, tax_cents = ${over.taxCents ?? TAX}, pay_token = ${token}, status_token = ${statusToken} where id = ${order.id}`
  for (const [position, line] of LINES.entries()) {
    await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, ${position}, ${line.title}, ${line.quantity}, ${line.unitCents})`
  }
  return { ...order, token, statusToken }
}

type Started = { statusToken: string; clientSecret: string; publishableKey: string; expiresAt: string; number: number; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; taxCents: number | null; shipping: Record<string, unknown>; shipTo: unknown; options: unknown[]; problem?: string }
async function start(request: APIRequestContext, token: string, base = '') {
  const response = await request.post(`${base}/api/store/checkout`, { headers: headers(), data: { source: { kind: 'order', token } } })
  return { status: response.status(), cache: response.headers()['cache-control'], body: (await response.json()) as Started }
}
async function address(request: APIRequestContext, token: string, to: Record<string, unknown> = CALIFORNIA) {
  const response = await request.post('/api/store/checkout/order/shipping', { headers: headers(), data: { token, ...to } })
  return { status: response.status(), cache: response.headers()['cache-control'], body: (await response.json()) as { options: { id: string; kind: string; label: string; amountCents: number }[]; selectedId: string; totals: Record<string, number>; problem?: string; statusToken?: string } }
}
/** The status call as the done page makes it (no version), or as the receipt page does (`2`). */
async function statusOf(request: APIRequestContext, statusToken: string, version?: string) {
  const response = await request.get(`/api/store/order/${statusToken}`, { headers: headers(version ? { 'X-Store-Order-Version': version } : {}) })
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> }
}
const storedOf = async (orderId: string) =>
  (await database()`select stripe_session_id as session, paid_day is not null as paid, paid_via as via, stripe_paid_cents as took, customer_email as email, address, payment_pending_at is not null as clearing from orders where id = ${orderId}`)[0] as { session: string | null; paid: boolean; via: string | null; took: number | null; email: string; address: string; clearing: boolean }
const writes = async () => (await fakeStripe.calls()).filter((call) => call.method === 'POST').map((call) => [call.path === '/v1/checkout/sessions' ? 'create' : call.path.endsWith('/expire') ? 'expire' : 'update', formOf(call)] as const)
const openSessions = async () => (await fakeStripe.sessions()).filter((one) => one.status === 'open').map((one) => one.id)
const event = (type: string, object: Record<string, unknown>) => eventBody(type, object, { id: `${EVENT_PREFIX}${unique()}` })
/** The order's email rows: kind, address and state. The run has no mail key, so a queued row stays queued. */
const emailsOf = async (orderId: string) => (await database()`select kind, to_email as to, status from order_emails where order_id = ${orderId} order by created_at`) as { kind: string; to: string; status: string }[]
const PAYER = 'invented.paysite.payer@example.com'
const outcomeOf = async (eventId: string) => (await database()`select outcome from stripe_events where id = ${eventId}`)[0]?.outcome as string | undefined

test("an office order is paid on the site: its own session, the address and its one option, then the payment lands on that same order", async ({ request }) => {
  const order = await officeOrder()

  // The start call: the order's own lines and amounts, nothing of the customer's, never cached
  const started = await start(request, order.token)
  expect(started.status).toBe(200)
  expect(started.cache).toBe('no-store')
  expect(started.body).toMatchObject({
    statusToken: order.statusToken, number: order.number, delivery: 'ship', subtotalCents: SUBTOTAL, taxCents: TAX,
    shipping: { mode: 'fixed', amountCents: SHIPPING, label: 'Shipping' }, shipTo: null, options: [],
    lines: [{ variantId: null, title: LINES[0].title, variantTitle: '', quantity: 1, unitCents: 45_000, lineCents: 45_000, imageSrc: null }, { variantId: null, title: LINES[1].title, variantTitle: '', quantity: 4, unitCents: 20_000, lineCents: 80_000, imageSrc: null }],
  })
  expect(started.body.publishableKey).toMatch(/^pk_test_/)
  expect(JSON.stringify(started.body)).not.toContain(TYPED_EMAIL)
  expect(JSON.stringify(started.body)).not.toContain(order.token)

  // One session, in the website's own-page shape, named for the order and never for a checkout; it returns to the site
  const [[made, form], ...rest] = await writes()
  expect([made, rest]).toEqual(['create', []])
  expect(form).toMatchObject({
    ui_mode: 'elements', mode: 'payment', client_reference_id: order.id, 'metadata[order_id]': order.id, 'metadata[delivery_cents]': String(SHIPPING), 'payment_intent_data[metadata][order_id]': order.id,
    return_url: `${E2E_STORE_SITE_URL}/checkout/done?t=${order.statusToken}&kind=order`,
    'shipping_address_collection[allowed_countries][0]': 'US', 'permissions[update_shipping_details]': 'server_only', 'wallet_options[link][display]': 'never',
    'line_items[0][price_data][unit_amount]': '45000', 'line_items[1][price_data][unit_amount]': '20000', 'line_items[1][quantity]': '4',
    'line_items[2][price_data][product_data][name]': 'Sales tax', 'line_items[2][price_data][unit_amount]': String(TAX),
  })
  for (const never of ['metadata[checkout_id]', 'customer_email', 'allow_promotion_codes', 'excluded_payment_method_types[0]', 'payment_method_types[0]', 'shipping_options[0][shipping_rate_data][display_name]', 'automatic_tax[enabled]']) expect(form[never], never).toBeUndefined()
  expect(Object.values(form).join(' ')).not.toContain('127.0.0.1')
  expect(Object.values(form).join(' ')).not.toContain(order.token)

  // Kept on the order, as the pay page keeps its own: no checkout row, no second order
  const sessionId = (await storedOf(order.id)).session!
  expect(sessionId).toMatch(/^cs_test_/)
  expect(started.body.clientSecret).toBe(await fakeStripe.clientSecretOf(sessionId))
  expect((await database()`select count(*)::int as n from checkouts where order_id = ${order.id} or stripe_session_id = ${sessionId}`)[0].n).toBe(0)

  // The done page's read before anything is paid: open. The receipt page's: not paid yet
  expect(await statusOf(request, order.statusToken)).toEqual({ status: 200, body: { state: 'open' } })
  const receipt = (await statusOf(request, order.statusToken, '2')).body
  expect(receipt).toMatchObject({ state: 'unpaid', number: order.number })
  expect('clearing' in receipt).toBe(false)

  // The address: one update, the address and the order's one option together, at the typed amount
  const shipped = await address(request, order.token)
  expect(shipped.status).toBe(200)
  expect(shipped.cache).toBe('no-store')
  expect(shipped.body.options).toEqual([{ id: shipped.body.selectedId, kind: 'fixed', label: 'Shipping', amountCents: SHIPPING }])
  expect(shipped.body.totals).toEqual({ subtotalCents: SUBTOTAL, discountCents: 0, shippingCents: SHIPPING, taxCents: TAX, totalCents: SUBTOTAL + TAX + SHIPPING })
  const update = (await writes()).at(-1)!
  expect(update[0]).toBe('update')
  expect(update[1]).toMatchObject({
    'collected_information[shipping_details][name]': CALIFORNIA.name, 'collected_information[shipping_details][address][line1]': '12 Invented Street', 'collected_information[shipping_details][address][state]': 'CA',
    'shipping_options[0][shipping_rate_data][display_name]': 'Shipping', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': String(SHIPPING),
  })
  expect(update[1]['shipping_options[1][shipping_rate_data][display_name]']).toBeUndefined()

  // A reload, and a second tab: the same session, nothing made again; the address is not given back
  const again = await start(request, order.token)
  expect(again.body).toMatchObject({ clientSecret: started.body.clientSecret, shipTo: null, options: [] })
  expect((await writes()).filter(([what]) => what === 'create')).toHaveLength(1)

  // Paid at Stripe, the event not here yet: confirming, on every call
  await fakeStripe.session(sessionId, 'complete')
  expect(await statusOf(request, order.statusToken)).toEqual({ status: 200, body: { state: 'confirming' } })
  expect(await start(request, order.token)).toMatchObject({ status: 409, body: { problem: 'confirming', statusToken: order.statusToken } })
  expect(await address(request, order.token)).toMatchObject({ status: 409, body: { problem: 'confirming', statusToken: order.statusToken } })

  // The event lands by the pay page's path (no checkout_id): the order's own id is paid, and the email and the
  // address fill the order's only where the office typed none
  const pay = { orderId: order.id, session: sessionId, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }
  const paid = event('checkout.session.completed', sessionObject(pay, 'paid', { email: PAYER, street: '12 Invented Street' }))
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await outcomeOf(paid.id)).toBe('paid')
  expect(await storedOf(order.id)).toMatchObject({ paid: true, via: 'stripe', took: pay.amount, email: TYPED_EMAIL })
  expect((await storedOf(order.id)).address).toContain('12 Invented Street')
  // The payer's confirmation is queued, once, to the email typed on the page: not to the one the office typed, which stays the order's
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  expect((await database()`select count(*)::int as n from orders where customer_name = ${NAME}`)[0].n).toBe(1)

  // The done page and the receipt read the same order by the same token
  expect((await statusOf(request, order.statusToken)).body).toMatchObject({ state: 'paid', number: order.number, totalCents: pay.amount })
  expect(await start(request, order.token)).toEqual({ status: 409, cache: 'no-store', body: { problem: 'closed', statusToken: order.statusToken } })
  expect(await address(request, order.token)).toMatchObject({ status: 409, body: { problem: 'closed', statusToken: order.statusToken } })

  // The webhook twice: the same event again changes nothing; a second payment for the order is recorded as one too many
  expect(await deliver(request, paid.body)).toBe(200)
  const second = event('checkout.session.completed', sessionObject({ ...pay, session: `cs_test_e2ePaySite${unique()}`, intent: `pi_e2ePaySite${unique()}` }, 'paid', { email: PAYER, street: '12 Invented Street' }))
  expect(await deliver(request, second.body)).toBe(200)
  expect(await outcomeOf(second.id)).toBe('paid_twice')
  expect(await storedOf(order.id)).toMatchObject({ paid: true, took: pay.amount })
  // The webhook twice, and a second payment: still the one confirmation
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  expect((await writes()).filter(([what]) => what === 'create')).toHaveLength(1)
})

test('a pickup has no address step; a local delivery is named so; a $0 delivery is still one option', async ({ request }) => {
  const pickup = await officeOrder({ delivery: 'pickup', shippingCents: 0, taxCents: 0 })
  const started = await start(request, pickup.token)
  expect(started.body).toMatchObject({ delivery: 'pickup', shipping: { mode: 'pickup', amountCents: 0 }, taxCents: 0 })
  const [[, form]] = await writes()
  expect(form).toMatchObject({ 'shipping_options[0][shipping_rate_data][display_name]': 'Pickup', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '0' })
  expect(form['shipping_address_collection[allowed_countries][0]']).toBeUndefined()
  expect(form['permissions[update_shipping_details]']).toBeUndefined()
  expect(form['line_items[2][price_data][unit_amount]']).toBeUndefined()
  expect(await address(request, pickup.token)).toMatchObject({ status: 409, body: { problem: 'pickup' } })

  const local = await officeOrder({ delivery: 'local_delivery', shippingCents: 0 })
  expect((await start(request, local.token)).body.shipping).toEqual({ mode: 'fixed', amountCents: 0, label: 'Local delivery' })
  const shipped = await address(request, local.token)
  expect(shipped.body.options).toEqual([{ id: shipped.body.selectedId, kind: 'local_delivery', label: 'Local delivery', amountCents: 0 }])
  expect(shipped.body.totals).toMatchObject({ shippingCents: 0, totalCents: SUBTOTAL + TAX })
})

test("a pickup with a typed amount: the session is handed out only when Stripe made it with that amount on its total", async ({ request }) => {
  const pickup = await officeOrder({ delivery: 'pickup', shippingCents: 2_500, taxCents: 0 })

  // A Stripe that makes the session with the option off its total: no client secret, nothing kept, nothing left open
  await fakeStripe.answer({ create: 'unselected' })
  const refused = await start(request, pickup.token)
  expect(refused.status).toBe(503)
  expect(refused.body).toEqual({ problem: 'retry' })
  expect(await openSessions()).toEqual([])
  expect((await storedOf(pickup.id)).session).toBeNull()
  expect((await writes()).map(([kind]) => kind)).toEqual(['create', 'expire'])

  // The option on the total, as Stripe is counted on to make it: the session is the order's, at the typed amount
  await fakeStripe.answer({ create: 'ok' })
  const started = await start(request, pickup.token)
  expect(started.status).toBe(200)
  expect(started.body).toMatchObject({ delivery: 'pickup', shipping: { mode: 'pickup', amountCents: 2_500 }, subtotalCents: SUBTOTAL })
  const made = (await writes()).filter(([kind]) => kind === 'create')
  expect(made).toHaveLength(2)
  expect(made[1][1]).toMatchObject({ 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '2500' })
  const open = await openSessions()
  expect(open).toHaveLength(1)
  expect((await storedOf(pickup.id)).session).toBe(open[0])
})

// The sandbox proof (2026-12-22): sent as the session's option, a pickup's typed amount was taxed by the card's billing
// ZIP ($2.56 Los Angeles, $2.16 San Francisco, nothing from Oregon), while the goods were taxed at the studio. An
// option names no place; a line does. The fake taxes as that proof showed: a line that names a location always, an
// option only by a ship-to address, which a pickup has none of
test("with Stripe Tax on, a pickup's typed amount is a line taxed at the studio: the session, the answer, the payment, and the order's own rows as ever", async ({ request, baseURL }) => {
  // The tax switch, on the tests' own copy only for this test, then put back as it was
  const [stored] = await database()`select value from settings where key = 'stripe_tax'`
  await database()`insert into settings (key, value, updated_at) values ('stripe_tax', 'true', now()) on conflict (key) do update set value = 'true'`
  try {
    const pickup = await officeOrder({ delivery: 'pickup', shippingCents: 2_500, taxCents: 0 })
    const started = await start(request, pickup.token)
    expect(started.status).toBe(200)
    // The page is told the order's own figures, and that Stripe's session holds the amount as a line
    expect(started.body).toMatchObject({ delivery: 'pickup', subtotalCents: SUBTOTAL, taxCents: null, shipping: { mode: 'pickup', amountCents: 2_500, asLine: true } })
    expect(started.body.lines).toHaveLength(LINES.length)

    const [[, sent]] = (await writes()).filter(([kind]) => kind === 'create')
    for (const line of [0, 1, 2]) expect(sent).toMatchObject({ [`line_items[${line}][price_data][product_data][tax_details][performance_location]`]: E2E_TAX_PICKUP_LOCATION, [`line_items[${line}][price_data][tax_behavior]`]: 'exclusive' })
    expect(sent).toMatchObject({
      'line_items[2][price_data][unit_amount]': '2500',
      'line_items[2][quantity]': '1',
      'line_items[2][price_data][product_data][name]': 'Pickup',
      'line_items[2][price_data][product_data][tax_details][tax_code]': 'txcd_92010000',
      'automatic_tax[enabled]': 'true',
      ui_mode: 'elements',
      'metadata[delivery_cents]': '2500',
    })
    expect(sent).not.toHaveProperty('line_items[3][quantity]')
    // No option, no address: nothing of the session is left to the card's address
    expect(Object.keys(sent).filter((key) => key.startsWith('shipping_') || key.startsWith('permissions'))).toEqual([])

    // Paid. All of it taxed at the studio: 10.25% of $1,250.00 and the $25.00 is $130.69 (the amount as an option: $128.13)
    const tax = Math.round((SUBTOTAL + 2_500) * 0.1025)
    expect(tax).toBe(13_069)
    const session = (await storedOf(pickup.id)).session!
    await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
    await fakeStripe.complete(session, { email: PAYER })
    expect((await fakeStripe.deliverHeld()).map((one) => one.status)).toEqual([200])
    const [row] = await database()`
      select o.paid_day is not null as paid, o.stripe_paid_cents as took, o.shipping_cents as shipping, o.tax_cents as tax,
        (select e.outcome from stripe_events e where e.order_id = o.id and left(e.id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX} limit 1) as outcome
      from orders o where o.id = ${pickup.id}`
    // The order's total is what Stripe took (`paid`, not `paid_differs`); the amount is still the order's own Pickup row
    expect(row).toEqual({ paid: true, took: SUBTOTAL + 2_500 + tax, shipping: 2_500, tax, outcome: 'paid' })
    expect((await statusOf(request, pickup.statusToken, '2')).body).toMatchObject({
      state: 'paid', number: pickup.number, subtotalCents: SUBTOTAL, shippingCents: 2_500, taxCents: tax, totalCents: SUBTOTAL + 2_500 + tax,
    })
  } finally {
    if (stored === undefined) await database()`delete from settings where key = 'stripe_tax'`
    else await database()`update settings set value = ${stored.value} where key = 'stripe_tax'`
  }
})

// Where paying on the website meets Refund (the merge of the two): the payment made on the website's page is the
// order's own stored payment, so the office refunds it from the order's page like any other payment of Stripe's
test("an order paid on the website's page is refunded from the order's page: the same stored payment, the receipt says so, and no second confirmation", async ({ request, page, context, baseURL }) => {
  const order = await officeOrder()
  const sessionId = await (async () => {
    expect((await start(request, order.token)).status).toBe(200)
    expect((await address(request, order.token)).status).toBe(200)
    return (await storedOf(order.id)).session!
  })()
  const pay = { orderId: order.id, session: sessionId, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }
  await fakeStripe.session(sessionId, 'complete')
  // The fake holds the payment the session made, as Stripe would, and holds its refund events until told
  await fakeStripe.payment({ intent: pay.intent, amount: pay.amount, orderId: order.id })
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  const paid = event('checkout.session.completed', sessionObject(pay, 'paid', { email: PAYER, street: '12 Invented Street' }))
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await storedOf(order.id)).toMatchObject({ paid: true, via: 'stripe', took: pay.amount })
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])

  // The office's page: paid by Stripe, and Refund is offered for all of it
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto(`/orders/${order.id}`)
  const receipt = card(page, 'Receipt')
  const state = receipt.getByRole('group', { name: 'Payment', exact: true })
  await expect(state).toHaveText('PaidPaid by Stripe today.')
  await receipt.getByRole('button', { name: 'Refund', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: `Refund $1,475.00 on order ${orderNumber(order.number)}?` })
  // (the field shows whole dollars without cents; the title and the button always show them)
  await expect(dialog.getByLabel('Amount')).toHaveValue('$1,475')
  await dialog.getByRole('button', { name: 'Refund $1,475.00' }).click()
  await expect(receipt.getByText('Refund of $1,475.00 sent. It shows here once Stripe confirms it.')).toBeVisible()

  // One refund at Stripe, of the payment the website's page made, for this order; admin wrote nothing itself
  expect((await fakeStripe.refunds()).map((one) => ({ amount: one.amount, own: one.intent === pay.intent && one.orderId === order.id }))).toEqual([{ amount: pay.amount, own: true }])
  const refundedOf = async () => Number((await database()`select coalesce(refunded_cents, 0) as n from orders where id = ${order.id}`)[0].n)
  expect(await refundedOf()).toBe(0)
  expect((await fakeStripe.deliverHeld()).map((sent) => sent.status)).toEqual([200])
  expect(await refundedOf()).toBe(pay.amount)
  await expect(state).toHaveText('RefundedPaid by Stripe today. Refunded $1,475.00 today.', { timeout: 15_000 })

  // The order is still the paid order (a refund cancels nothing), and the customer's receipt on the website says refunded
  expect(await storedOf(order.id)).toMatchObject({ paid: true, via: 'stripe', took: pay.amount })
  expect((await statusOf(request, order.statusToken, '2')).body).toMatchObject({ state: 'refunded', number: order.number })
  // The link stays closed: a refunded order is not paid again through it
  expect(await start(request, order.token)).toMatchObject({ status: 409, body: { problem: 'closed', statusToken: order.statusToken } })
  expect(await openSessions()).toEqual([])
  // The refund's event queued no email and sent none: still the one confirmation, and the paid event again changes nothing
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  expect(await refundedOf()).toBe(pay.amount)
})

test('the order changes: its old session is closed and the next start makes one for the order as it is; the shipping call never writes to a session of the order as it was', async ({ request }) => {
  const order = await officeOrder()
  const first = await start(request, order.token)
  const old = (await storedOf(order.id)).session!
  // The office types another delivery amount (every such write moves updated_at; the app closes the session first, here it is left open on purpose)
  await database()`update orders set shipping_cents = 30000, updated_at = now() where id = ${order.id}`
  expect(await address(request, order.token)).toMatchObject({ status: 409, body: { problem: 'expired' } })
  expect((await writes()).filter(([what]) => what === 'update')).toEqual([])
  const second = await start(request, order.token)
  expect(second.status).toBe(200)
  expect(second.body.clientSecret).not.toBe(first.body.clientSecret)
  expect(second.body.shipping).toEqual({ mode: 'fixed', amountCents: 30_000, label: 'Shipping' })
  const now = (await storedOf(order.id)).session!
  expect(now).not.toBe(old)
  expect(await openSessions()).toEqual([now])
  expect((await address(request, order.token)).body.totals).toMatchObject({ shippingCents: 30_000 })
})

test("the pay page's own session and the site's are never both open: whichever page asks replaces the other's", async ({ request }) => {
  const order = await officeOrder()
  // The pay page on this server (its pay link base is unset) makes an embedded session
  const embedded = await request.post(`/pay/${order.token}/checkout`, { headers: { 'x-forwarded-for': `e2e-${crypto.randomUUID()}` } })
  expect(((await embedded.json()) as { clientSecret?: string }).clientSecret).toMatch(/_secret_/)
  const first = (await storedOf(order.id)).session!
  // The site asks: the embedded one is closed, an own-page one made
  expect((await start(request, order.token)).status).toBe(200)
  const second = (await storedOf(order.id)).session!
  expect(second).not.toBe(first)
  expect(await openSessions()).toEqual([second])
  // The pay page asks again: the site's is closed
  const back = await request.post(`/pay/${order.token}/checkout`, { headers: { 'x-forwarded-for': `e2e-${crypto.randomUUID()}` } })
  expect(((await back.json()) as { clientSecret?: string }).clientSecret).toMatch(/_secret_/)
  const third = (await storedOf(order.id)).session!
  expect(await openSessions()).toEqual([third])
  expect((await writes()).map(([what, form]) => (what === 'create' ? `create ${form.ui_mode}` : what))).toEqual(['create embedded_page', 'expire', 'create elements', 'expire', 'create embedded_page'])
})

test('refusals: no secret, a token that finds nothing, a cancelled order, an order with nothing to pay, an order paid another way', async ({ request }) => {
  const order = await officeOrder()
  const noSecret = await request.post('/api/store/checkout', { data: { source: { kind: 'order', token: order.token } } })
  expect([noSecret.status(), await noSecret.json()]).toEqual([401, { problem: 'unauthorized' }])
  expect(await start(request, newPayToken())).toEqual({ status: 404, cache: 'no-store', body: { problem: 'not_found' } })
  expect(await start(request, 'not-a-pay-token')).toEqual({ status: 404, cache: 'no-store', body: { problem: 'not_found' } })
  expect(await address(request, newPayToken())).toMatchObject({ status: 404, body: { problem: 'not_found' } })

  await database()`update orders set cancelled_at = now() where id = ${order.id}`
  expect(await start(request, order.token)).toEqual({ status: 404, cache: 'no-store', body: { problem: 'not_found' } })

  const empty = await officeOrder({ shippingCents: 0, taxCents: 0 })
  await database()`delete from order_items where order_id = ${empty.id}`
  expect(await start(request, empty.token)).toEqual({ status: 404, cache: 'no-store', body: { problem: 'not_found' } })

  const cash = await officeOrder()
  await database()`update orders set paid_day = placed_day, due_day = placed_day, paid_via = 'cash' where id = ${cash.id}`
  expect(await start(request, cash.token)).toEqual({ status: 409, cache: 'no-store', body: { problem: 'closed', statusToken: cash.statusToken } })
  expect(await fakeStripe.calls()).toEqual([])
})

test('a bank payment clearing: confirming on the start call and the status call, then paid when it succeeds', async ({ request }) => {
  const order = await officeOrder()
  await start(request, order.token)
  await address(request, order.token)
  const sessionId = (await storedOf(order.id)).session!
  const pay = { orderId: order.id, session: sessionId, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }
  const who = { email: PAYER, street: '12 Invented Street' }
  const completed = event('checkout.session.completed', sessionObject(pay, 'unpaid', who))
  expect(await deliver(request, completed.body)).toBe(200)
  expect(await storedOf(order.id)).toMatchObject({ paid: false, clearing: true })
  // Nothing is mailed while the bank payment clears
  expect(await emailsOf(order.id)).toEqual([])
  expect(await statusOf(request, order.statusToken)).toEqual({ status: 200, body: { state: 'confirming' } })
  // The receipt page's read: not paid yet, and waiting for the bank
  expect((await statusOf(request, order.statusToken, '2')).body).toMatchObject({ state: 'unpaid', clearing: true })
  expect(await start(request, order.token)).toMatchObject({ status: 409, body: { problem: 'confirming', statusToken: order.statusToken } })
  const succeeded = event('checkout.session.async_payment_succeeded', sessionObject(pay, 'paid', who))
  expect(await deliver(request, succeeded.body)).toBe(200)
  expect(await storedOf(order.id)).toMatchObject({ paid: true, via: 'stripe', took: pay.amount })
  // Cleared: now the confirmation is queued, and the success delivered again queues no second
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  expect(await deliver(request, succeeded.body)).toBe(200)
  expect(await emailsOf(order.id)).toEqual([{ kind: 'confirmation', to: PAYER, status: 'queued' }])
  const cleared = (await statusOf(request, order.statusToken, '2')).body
  expect(cleared).toMatchObject({ state: 'paid' })
  expect('clearing' in cleared).toBe(false)
})

test("the payer's confirmation: none for a payment that did not pay the order, none for Mark paid by hand, and the order's own email when Stripe has none", async ({ request }) => {
  const who = { email: PAYER, street: '12 Invented Street' }
  // An order paid by hand, then a payment through its link all the same: a stray, a refund task, no confirmation
  const cash = await officeOrder()
  await database()`update orders set paid_day = placed_day, due_day = placed_day, paid_via = 'cash' where id = ${cash.id}`
  expect(await emailsOf(cash.id)).toEqual([])
  const stray = event('checkout.session.completed', sessionObject({ orderId: cash.id, session: `cs_test_e2ePaySite${unique()}`, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }, 'paid', who))
  expect(await deliver(request, stray.body)).toBe(200)
  expect(await outcomeOf(stray.id)).toBe('paid_by_hand')
  expect(await emailsOf(cash.id)).toEqual([])

  // A cancelled order paid all the same: none
  const gone = await officeOrder()
  await database()`update orders set cancelled_at = now() where id = ${gone.id}`
  const late = event('checkout.session.completed', sessionObject({ orderId: gone.id, session: `cs_test_e2ePaySite${unique()}`, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }, 'paid', who))
  expect(await deliver(request, late.body)).toBe(200)
  expect(await outcomeOf(late.id)).toBe('cancelled')
  expect(await emailsOf(gone.id)).toEqual([])

  // Stripe holds no email for the session: the order's own typed one is mailed; an order with none is mailed nothing
  for (const typed of [TYPED_EMAIL, '']) {
    const order = await officeOrder()
    await database()`update orders set customer_email = ${typed} where id = ${order.id}`
    const object = { ...sessionObject({ orderId: order.id, session: `cs_test_e2ePaySite${unique()}`, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }, 'paid', who), customer_details: null }
    const paid = event('checkout.session.completed', object)
    expect(await deliver(request, paid.body)).toBe(200)
    expect(await outcomeOf(paid.id)).toBe('paid')
    expect(await emailsOf(order.id)).toEqual(typed === '' ? [] : [{ kind: 'confirmation', to: TYPED_EMAIL, status: 'queued' }])
  }

  // An order that already holds a confirmation (a website order paid again after "Not paid after all") keeps that one
  const again = await officeOrder()
  await database()`insert into order_emails (id, order_id, kind, to_email, status, sent_at) values (${crypto.randomUUID()}, ${again.id}, 'confirmation', ${TYPED_EMAIL}, 'sent', now())`
  const repaid = event('checkout.session.completed', sessionObject({ orderId: again.id, session: `cs_test_e2ePaySite${unique()}`, intent: `pi_e2ePaySite${unique()}`, amount: SUBTOTAL + TAX + SHIPPING }, 'paid', who))
  expect(await deliver(request, repaid.body)).toBe(200)
  expect(await outcomeOf(repaid.id)).toBe('paid')
  expect(await emailsOf(again.id)).toEqual([{ kind: 'confirmation', to: TYPED_EMAIL, status: 'sent' }])
})

test.describe('the pay link base', () => {
  test("unset (this server): the link an admin copies is this server's own, and its pay page is served here", async ({ page, request }) => {
    const order = await officeOrder()
    const served = await request.get(`/pay/${order.token}`, { headers: { 'x-forwarded-for': `e2e-${crypto.randomUUID()}` }, maxRedirects: 0 })
    expect(served.status()).toBe(200)
    await page.context().addCookies([await sessionCookie(admin)])
    await page.goto(`/orders/${order.id}`)
    await expect(page.getByRole('textbox', { name: 'Payment link' })).toHaveValue(`http://127.0.0.1:3101/pay/${order.token}`)
  })

  test("set to the site (the second server): the link an admin copies is the site's, and this server's own pay page only sends the customer there", async ({ page, request }) => {
    const order = await officeOrder()
    const site = `${E2E_STORE_SITE_URL}/pay/${order.token}`
    const from = () => ({ 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })

    // The page: a redirect, for a link that exists and one that does not alike, with nothing of this server in it
    const unknown = newPayToken()
    for (const token of [order.token, unknown]) {
      const redirected = await request.get(`${SITE_BASED}/pay/${token}`, { headers: from(), maxRedirects: 0 })
      expect(redirected.status()).toBe(307)
      expect(redirected.headers().location).toBe(`${E2E_STORE_SITE_URL}/pay/${token}`)
      expect(redirected.headers().location).not.toContain('127.0.0.1')
    }
    // A note is not carried, and a token of the wrong shape is never put into an address
    expect((await request.get(`${SITE_BASED}/pay/${order.token}?note=back`, { headers: from(), maxRedirects: 0 })).headers().location).toBe(site)
    expect((await request.get(`${SITE_BASED}/pay/not-a-pay-token`, { headers: from(), maxRedirects: 0 })).status()).toBe(404)

    // The form's route makes no session here
    const asked = await request.post(`${SITE_BASED}/pay/${order.token}/checkout`, { headers: from(), maxRedirects: 0 })
    expect(await asked.json()).toEqual({ problem: PAY_CHANGED })
    expect(await fakeStripe.calls()).toEqual([])
    expect((await storedOf(order.id)).session).toBeNull()

    // The order's page: the site's address, never this server's
    await page.context().addCookies([await sessionCookie(admin, SITE_BASED)])
    await page.goto(`${SITE_BASED}/orders/${order.id}`)
    await expect(page.getByRole('textbox', { name: 'Payment link' })).toHaveValue(site)
    expect(await page.content()).not.toContain(`127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}/pay/`)
  })
})
