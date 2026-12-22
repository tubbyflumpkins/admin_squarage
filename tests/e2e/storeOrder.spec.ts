import { expect, test, type APIRequestContext } from '@playwright/test'
import { E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { deleteCollectionsNamed, deleteOrdersNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { fakeStripe } from './fakeStripe'
import { todayInStudio } from '@/kit/days'
import { newStatusToken } from '@/store/checkout'

// A website checkout paid through the fake Stripe becomes an order (the webhook, src/store/paidWebhook.ts), and the
// website asks what became of it (GET /api/store/order/<statusToken>, src/store/orderStatus.ts), on the tests' own
// database. Everything is "E2E order: …" and deleted after each test; names, emails and addresses are invented.

const PREFIX = 'E2E order: '
const HANDLE_PREFIX = 'e2e-order-'
const EVENT_PREFIX = 'evt_e2eOrderFlow'
const NAME = `${PREFIX}Invented Customer`
const EMAIL = 'invented.order.customer@example.com'
const PHONE = '512-555-0177'
const TEXAS = { name: NAME, phone: PHONE, address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }

async function cleanUp() {
  const sql = database()
  await deleteOrdersNamed(PREFIX)
  await sql`delete from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await sql`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
}
test.beforeAll(cleanUp)
test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(cleanUp)

async function catalog() {
  const tag = crypto.randomUUID().slice(0, 8)
  const ids = { collection: crypto.randomUUID(), shelf: crypto.randomUUID(), oak: crypto.randomUUID() }
  const sql = database()
  await sql`insert into catalog_collections (id, handle, title) values (${ids.collection}, ${`${HANDLE_PREFIX}c-${tag}`}, ${`${PREFIX}collection`})`
  await sql`insert into catalog_products (id, handle, title, on_website, collection_id, option_names) values (${ids.shelf}, ${`${HANDLE_PREFIX}shelf-${tag}`}, ${`${PREFIX}Shelf`}, true, ${ids.collection}, '["Wood"]'::jsonb)`
  await sql`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${ids.oak}, ${ids.shelf}, 0, '["Oak"]'::jsonb, 12300)`
  return ids
}

/** Each request from an address of its own, so the limits are never met here. */
const headers = (secret: string | null = E2E_STORE_API_SECRET) => ({ ...(secret === null ? {} : { Authorization: `Bearer ${secret}` }), 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })
type Started = { checkoutId: string; statusToken: string }

async function paidCheckout(request: APIRequestContext, baseURL: string | undefined, delivery: 'ship' | 'pickup', over: Parameters<typeof fakeStripe.complete>[1] = {}) {
  const ids = await catalog()
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, delivery, contact: { name: NAME, email: EMAIL, phone: PHONE } } })
  expect(started.status()).toBe(200)
  const { checkoutId, statusToken } = (await started.json()) as Started
  if (delivery === 'ship') {
    const offered = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: TEXAS })
    expect(offered.status()).toBe(200)
  }
  const [row] = await database()`select order_id, stripe_session_id as session from checkouts where id = ${checkoutId}`
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  const complete = await fakeStripe.complete(row.session as string, over)
  return { checkoutId, statusToken, orderId: row.order_id as string, session: row.session as string, ...complete }
}

const statusOf = async (request: APIRequestContext, token: string, secret: string | null = E2E_STORE_API_SECRET, extra: Record<string, string> = {}) => {
  const response = await request.get(token === '' ? '/api/store/order' : `/api/store/order/${token}`, { headers: { ...headers(secret), ...extra } })
  return { status: response.status(), cache: response.headers()['cache-control'], retryAfter: response.headers()['retry-after'], type: response.headers()['content-type'], body: (await response.json()) as Record<string, unknown> }
}

test('a paid checkout through the fake Stripe: the order is made by the webhook, and the status call follows it from confirming to paid', async ({ request, baseURL }) => {
  const ids = await catalog()
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, delivery: 'ship', contact: { name: NAME, email: EMAIL, phone: PHONE } } })
  const { checkoutId, statusToken } = (await started.json()) as Started
  expect((await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: TEXAS })).status()).toBe(200)
  const [row] = await database()`select order_id, stripe_session_id as session from checkouts where id = ${checkoutId}`

  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  const { intent } = await fakeStripe.complete(row.session as string, { taxCents: 123, email: EMAIL, name: NAME })

  // Paid at Stripe, the webhook has not run: confirming, and no order yet
  expect((await statusOf(request, statusToken)).body).toEqual({ state: 'confirming' })
  expect(await database()`select 1 from orders where checkout_id = ${checkoutId}`).toEqual([])

  const delivered = await fakeStripe.deliverHeld()
  expect(delivered.map((event) => event.status)).toEqual([200])
  const orders = await database()`select number, paid_day is not null as paid, stripe_payment_intent_id as intent, tax_cents, shipping_cents, customer_name, source from orders where checkout_id = ${checkoutId}`
  expect(orders).toHaveLength(1)
  expect(orders[0]).toMatchObject({ paid: true, intent, tax_cents: 123, shipping_cents: 1500, customer_name: NAME, source: 'stripe' })
  expect(await database()`select count(*)::int as n from tasks t join orders o on o.project_id = t.project_id where o.checkout_id = ${checkoutId} and t.title not like 'Build%'`).toEqual([{ n: 0 }])
  expect(await database()`select kind, status from order_emails e join orders o on o.id = e.order_id where o.checkout_id = ${checkoutId}`).toEqual([{ kind: 'confirmation', status: 'queued' }])

  const paid = await statusOf(request, statusToken)
  expect(paid.status).toBe(200)
  expect(paid.cache).toBe('no-store')
  expect(Object.keys(paid.body).sort()).toEqual(['delivery', 'discountCents', 'lines', 'number', 'payment', 'placedDay', 'shipTo', 'shipments', 'shippingCents', 'state', 'steps', 'subtotalCents', 'taxCents', 'totalCents'])
  // The receipt's keys (the orders redesign): the day placed, whether, when and how it was paid, and the steps to draw
  const today = todayInStudio()
  expect(paid.body).toMatchObject({ placedDay: today, payment: { status: 'paid', day: today, how: 'online', refundedCents: 0 } })
  expect(paid.body.steps).toEqual([
    { key: 'placed', label: 'Order placed', reached: true, day: today },
    { key: 'in_production', label: 'In production', reached: false, day: null },
    { key: 'built', label: 'Built', reached: false, day: null },
    { key: 'shipped', label: 'Shipped', reached: false, day: null },
    { key: 'delivered', label: 'Delivered', reached: false, day: null },
  ])
  expect(paid.body).toMatchObject({
    state: 'paid', number: orders[0].number, subtotalCents: 24_600, discountCents: 0, shippingCents: 1500, taxCents: 123, totalCents: 26_223, delivery: 'shipping', shipTo: { city: 'Austin', state: 'TX' }, shipments: [],
    lines: [{ title: `${PREFIX}Shelf`, variantTitle: 'Oak', quantity: 2, unitCents: 12_300, lineCents: 24_600, imageSrc: null }],
  })
  const said = JSON.stringify(paid.body)
  for (const leak of [EMAIL, PHONE, '12 Invented Street', '78701', NAME, intent, checkoutId, String(row.order_id), String(row.session)]) expect(said, 'the answer never holds a customer field or an id').not.toContain(leak)
})

test('a pickup is paid against no shipping, and its status call shows no place', async ({ request, baseURL }) => {
  const made = await paidCheckout(request, baseURL, 'pickup')
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  expect(await database()`select delivery, shipping_cents, address from orders where checkout_id = ${made.checkoutId}`).toEqual([{ delivery: 'pickup', shipping_cents: 0, address: '' }])
  expect(await database()`select count(*)::int as n from tasks t join orders o on o.project_id = t.project_id where o.checkout_id = ${made.checkoutId} and t.title not like 'Build%'`).toEqual([{ n: 0 }])
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'paid', delivery: 'pickup', shipTo: null, shippingCents: 0 })
})

test('a payment that is not the amount the checkout asked for still makes its order, with the task', async ({ request, baseURL }) => {
  const made = await paidCheckout(request, baseURL, 'ship', { subtotalCents: 20_000 })
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  const tasks = (await database()`select t.title from tasks t join orders o on o.project_id = t.project_id where o.checkout_id = ${made.checkoutId} and t.title not like 'Build%'`).map((row) => String(row.title))
  expect(tasks.some((title) => title.endsWith('was paid an amount that does not match its checkout. Check it before building.'))).toBe(true)
  expect(tasks.some((title) => title.endsWith(": the paid amount does not match the checkout's lines."))).toBe(true)
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'paid' })
})

test('the state is read from the order\'s step once it is stored: the step wins over the shipments, ready for pickup is paid, and the steps carry their days', async ({ request, baseURL }) => {
  const made = await paidCheckout(request, baseURL, 'ship')
  await fakeStripe.deliverHeld()
  const sql = database()
  const [order] = await sql`select id from orders where checkout_id = ${made.checkoutId}`
  const read = async () => (await statusOf(request, made.statusToken)).body as { state: string; steps: { key: string; reached: boolean; day: string | null }[] }
  const at = async (step: string, days: object) => {
    await sql`update orders set step = ${step}, step_days = ${JSON.stringify(days)}::jsonb where id = ${order.id}`
    return read()
  }
  expect(await at('in_production', { in_production: '2026-12-11' })).toMatchObject({ state: 'paid' })
  expect((await at('built', { in_production: '2026-12-11', built: '2026-12-14' })).steps.map((step) => [step.key, step.reached, step.day]).slice(1, 4)).toEqual([
    ['in_production', true, '2026-12-11'], ['built', true, '2026-12-14'], ['shipped', false, null],
  ])
  // Shipped by hand with no tracking: no shipment row, and the customer still reads shipped
  expect(await at('shipped', { shipped: '2026-12-15' })).toMatchObject({ state: 'shipped', shipments: [] })
  expect(await at('delivered', { delivered: '2026-12-16' })).toMatchObject({ state: 'delivered' })
  // Set back to Built while a live shipment remains: the step is what the office said
  await sql`insert into shipments (id, order_id, carrier, tracking_number, status, shipped_at) values (${crypto.randomUUID()}, ${order.id}, 'UPS', '1Z-E2E-STEP', 'shipped', now())`
  expect(await at('built', {})).toMatchObject({ state: 'paid', shipments: [{ trackingNumber: '1Z-E2E-STEP' }] })
  // A pickup that is ready: paid, never shipped
  await sql`update orders set delivery = 'pickup' where id = ${order.id}`
  const ready = await at('ready_for_pickup', { ready_for_pickup: '2026-12-15' })
  expect(ready.state).toBe('paid')
  expect(ready.steps.map((step) => [step.key, step.reached])).toEqual([['placed', true], ['in_production', true], ['built', true], ['ready_for_pickup', true], ['picked_up', false]])
  expect((await at('picked_up', {})).state).toBe('delivered')
  // Cancelled: no steps to draw
  await sql`update orders set cancelled_at = now() where id = ${order.id}`
  expect(await read()).toMatchObject({ state: 'cancelled', steps: [] })
})

test('an order that is not paid (one typed in at the office) is answered only to a caller that sends X-Store-Order-Version: 2', async ({ request }) => {
  const sql = database()
  const ids = { order: crypto.randomUUID(), project: crypto.randomUUID() }
  const token = newStatusToken()
  await sql`insert into projects (id, name) values (${ids.project}, '')`
  await sql`insert into orders (id, source, customer_name, customer_email, placed_day, project_id, status_token, delivery, shipping_cents, tax_cents)
    values (${ids.order}, 'manual', ${NAME}, ${EMAIL}, '2026-12-10', ${ids.project}, ${token}, 'pickup', 0, 1000)`
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${ids.order}, 0, ${`${PREFIX}Bench`}, 2, 40000)`
  const version = (value: string) => ({ 'X-Store-Order-Version': value })

  // A caller from before the receipt page, and any value but 2: the JSON 404, as ever
  for (const extra of [{}, version('1'), version('3'), version('2.0')]) {
    const old = await statusOf(request, token, E2E_STORE_API_SECRET, extra)
    expect([old.status, old.body]).toEqual([404, { problem: 'not_found' }])
    expect(old.type).toContain('application/json')
  }
  const asked = await statusOf(request, token, E2E_STORE_API_SECRET, version('2'))
  expect(asked.status).toBe(200)
  expect(asked.cache).toBe('no-store')
  expect(asked.body).toMatchObject({
    state: 'unpaid', placedDay: '2026-12-10', subtotalCents: 80_000, taxCents: 1000, totalCents: 81_000, delivery: 'pickup', shipTo: null, shipments: [],
    payment: { status: 'unpaid', day: null, how: null, refundedCents: 0 },
    lines: [{ title: `${PREFIX}Bench`, variantTitle: '', quantity: 2, unitCents: 40_000, lineCents: 80_000, imageSrc: null }],
  })
  expect((asked.body.steps as { key: string; reached: boolean }[]).map((step) => [step.key, step.reached])).toEqual([['placed', true], ['in_production', false], ['built', false], ['ready_for_pickup', false], ['picked_up', false]])
  const said = JSON.stringify(asked.body)
  for (const leak of [EMAIL, NAME, ids.order, ids.project, token]) expect(said, 'the answer never holds a customer field, an id or the token').not.toContain(leak)

  // Paid in cash: every caller is answered, and how it was paid is a plain word
  await sql`update orders set paid_day = '2026-12-12', paid_via = 'cash', due_day = '2027-01-11' where id = ${ids.order}`
  for (const extra of [{}, version('2')]) {
    expect((await statusOf(request, token, E2E_STORE_API_SECRET, extra)).body).toMatchObject({ state: 'paid', totalCents: 81_000, payment: { status: 'paid', day: '2026-12-12', how: 'cash', refundedCents: 0 } })
  }
  // The header is still behind the secret
  expect((await statusOf(request, token, null, version('2'))).status).toBe(401)
})

test('the order\'s state follows its own fields while its step is not stored (the rule from before the steps): shipped, delivered, refunded, cancelled', async ({ request, baseURL }) => {
  const made = await paidCheckout(request, baseURL, 'ship')
  await fakeStripe.deliverHeld()
  const [order] = await database()`select id, stripe_paid_cents as took from orders where checkout_id = ${made.checkoutId}`
  const shipments = (state: { shipped: boolean; delivered: boolean }) =>
    database()`insert into shipments (id, order_id, carrier, tracking_number, tracking_url, status, shipped_at, delivered_at) values
      (${crypto.randomUUID()}, ${order.id}, 'UPS', '1Z-E2E', 'https://track.example.invalid/1Z-E2E', ${state.delivered ? 'delivered' : 'in_transit'}, ${state.shipped ? new Date() : null}, ${state.delivered ? new Date() : null})`
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'paid' })
  await shipments({ shipped: true, delivered: false })
  const shipped = await statusOf(request, made.statusToken)
  expect(shipped.body).toMatchObject({ state: 'shipped', shipments: [{ carrier: 'UPS', trackingNumber: '1Z-E2E', trackingUrl: 'https://track.example.invalid/1Z-E2E', status: 'in_transit' }] })
  expect(Object.keys((shipped.body.shipments as object[])[0]).sort()).toEqual(['carrier', 'status', 'trackingNumber', 'trackingUrl'])
  await database()`update shipments set status = 'delivered', delivered_at = now() where order_id = ${order.id}`
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'delivered' })
  await database()`update orders set refunded_cents = ${Number(order.took) - 1} where id = ${order.id}`
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'delivered' })
  await database()`update orders set refunded_cents = ${order.took} where id = ${order.id}`
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'refunded' })
  await database()`update orders set refunded_cents = null, cancelled_at = now() where id = ${order.id}`
  expect((await statusOf(request, made.statusToken)).body).toMatchObject({ state: 'cancelled' })
})

test('the status call: 401 without the secret, and a token that names nothing and one that is no token answer the same JSON 404', async ({ request }) => {
  for (const secret of [null, 'wrong', '']) {
    const refused = await statusOf(request, 'A'.repeat(32), secret)
    expect(refused.status).toBe(401)
    expect(refused.body).toEqual({ problem: 'unauthorized' })
    expect(refused.cache).toBe('no-store')
  }
  const never = await statusOf(request, 'A'.repeat(32))
  expect(never).toMatchObject({ status: 404, body: { problem: 'not_found' }, cache: 'no-store' })
  expect(never.type).toContain('application/json')
  for (const token of ['short', 'A'.repeat(33), `${'A'.repeat(31)}.`, 'a%20b', `${'A'.repeat(32)}/more`, '']) {
    const bad = await statusOf(request, token)
    expect(bad.status).toBe(404)
    expect(bad.body).toEqual(never.body)
    expect(bad.type).toContain('application/json')
  }
})

test('a checkout past its time reads expired; one ended by the clock too', async ({ request }) => {
  const ids = await catalog()
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }] }, delivery: 'pickup' } })
  const { checkoutId, statusToken } = (await started.json()) as Started
  expect((await statusOf(request, statusToken)).body).toEqual({ state: 'open' })
  await database()`update checkouts set expires_at = now() - interval '1 minute' where id = ${checkoutId}`
  expect((await statusOf(request, statusToken)).body).toEqual({ state: 'expired' })
  await database()`update checkouts set expires_at = now() + interval '1 hour', status = 'expired' where id = ${checkoutId}`
  expect((await statusOf(request, statusToken)).body).toEqual({ state: 'expired' })
})

test('the status call is never cached: no-store on 200, 401, 404, 429 and 503, Retry-After on 429; another method is a JSON 405', async ({ request, baseURL }) => {
  const made = await paidCheckout(request, baseURL, 'ship')
  await fakeStripe.deliverHeld()
  const ok = await statusOf(request, made.statusToken)
  expect([ok.status, ok.cache]).toEqual([200, 'no-store'])
  expect((await statusOf(request, made.statusToken, 'wrong')).cache).toBe('no-store')
  expect((await statusOf(request, 'A'.repeat(32))).cache).toBe('no-store')

  // 503: an open checkout while Stripe cannot be read
  const ids = await catalog()
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }] }, delivery: 'pickup' } })
  const { statusToken } = (await started.json()) as Started
  await fakeStripe.answer({ read: 'error' })
  const down = await statusOf(request, statusToken)
  expect([down.status, down.cache, down.body]).toEqual([503, 'no-store', { problem: 'retry' }])
  await fakeStripe.answer({ read: 'ok' })

  // 429: more than 120 a minute from one customer address
  const same = { 'x-store-client-ip': '203.0.113.200' }
  let limited = null
  for (let i = 0; i < 125 && limited === null; i++) {
    const one = await statusOf(request, 'B'.repeat(32), E2E_STORE_API_SECRET, same)
    if (one.status === 429) limited = one
  }
  expect(limited).toMatchObject({ status: 429, cache: 'no-store', retryAfter: '60', body: { problem: 'retry' } })

  for (const method of ['post', 'put', 'patch', 'delete'] as const) {
    const refused = await request[method](`/api/store/order/${made.statusToken}`, { headers: headers() })
    expect(refused.status()).toBe(405)
    expect(refused.headers().allow).toBe('GET')
    expect(await refused.json()).toEqual({ problem: 'method' })
  }
})

test('a checkout ended for more than a day is expired with no Stripe read', async ({ request }) => {
  const ids = await catalog()
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }] }, delivery: 'pickup' } })
  const { checkoutId, statusToken } = (await started.json()) as Started
  await database()`update checkouts set status = 'expired', expires_at = now() - interval '25 hours' where id = ${checkoutId}`
  await fakeStripe.answer({ read: 'error' })
  expect((await statusOf(request, statusToken)).body).toEqual({ state: 'expired' })
  await fakeStripe.answer({ read: 'ok' })
})
