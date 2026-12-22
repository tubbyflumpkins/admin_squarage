import { expect, test, type APIRequestContext } from '@playwright/test'
import { E2E_NO_PUBLISHABLE_PORT, E2E_STORE_API_SECRET, E2E_STORE_SITE_URL, E2E_TAX_PICKUP_LOCATION, E2E_TEST_FLAT_RATE_CENTS } from '../../scripts/e2eEnv'
import { deleteCollectionsNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { linesHash } from '@/store/linesHash'
import { fakeStripe, formOf } from './fakeStripe'

// The website checkout's two calls (src/store/start.ts, shipping.ts) through the run's server, on the tests' own
// database, with Stripe stood in by the run's fake. No session: the routes answer to the bearer secret alone.
// The catalog rows are inserted here, titled "E2E checkout: …"; every checkout row made holds a line so titled,
// and that is how they are deleted, after each test. Names and addresses are invented. The main server has the
// flat test rate; the second server (the same database and fake) has no rate source, so a call sent there finds
// that an address cannot be priced.

const PREFIX = 'E2E checkout: '
const HANDLE_PREFIX = 'e2e-checkout-'
const KEYLESS = `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`
const NAME = `${PREFIX}Invented Customer`
const TEXAS = { name: NAME, phone: '512-555-0100', address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const CALIFORNIA = { name: NAME, address: { line1: '34 Invented Avenue', city: 'Los Angeles', state: 'ca', postal_code: '90012' } }

/** The checkout rows a test here made: every one holds a line titled "E2E checkout: …". */
const ours = () => database()`select c.id, c.status, c.stripe_session_id as session from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`

async function cleanUp() {
  await database()`delete from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
}
test.beforeAll(cleanUp)
test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(cleanUp)

/** A product On the website with two variants (Oak, Birch), and one off it. */
async function catalog() {
  const tag = crypto.randomUUID().slice(0, 8)
  const ids = { collection: crypto.randomUUID(), shelf: crypto.randomUUID(), oak: crypto.randomUUID(), birch: crypto.randomUUID(), hidden: crypto.randomUUID(), hiddenVariant: crypto.randomUUID() }
  const sql = database()
  await sql`insert into catalog_collections (id, handle, title) values (${ids.collection}, ${`${HANDLE_PREFIX}c-${tag}`}, ${`${PREFIX}collection`})`
  await sql`insert into catalog_products (id, handle, title, on_website, collection_id, option_names) values (${ids.shelf}, ${`${HANDLE_PREFIX}shelf-${tag}`}, ${`${PREFIX}Shelf`}, true, ${ids.collection}, '["Wood"]'::jsonb)`
  await sql`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${ids.oak}, ${ids.shelf}, 0, '["Oak"]'::jsonb, 12300)`
  await sql`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${ids.birch}, ${ids.shelf}, 1, '["Birch"]'::jsonb, 9900)`
  await sql`insert into catalog_products (id, handle, title, on_website) values (${ids.hidden}, ${`${HANDLE_PREFIX}hidden-${tag}`}, ${`${PREFIX}Hidden`}, false)`
  await sql`insert into catalog_variants (id, product_id, price_cents) values (${ids.hiddenVariant}, ${ids.hidden}, 5000)`
  return ids
}

/** The tax switch on the tests' own database for one test, then put back as it was. */
async function withTax(on: boolean, run: () => Promise<void>) {
  const [stored] = await database()`select value from settings where key = 'stripe_tax'`
  await database()`insert into settings (key, value, updated_at) values ('stripe_tax', ${String(on)}, now()) on conflict (key) do update set value = ${String(on)}`
  try {
    await run()
  } finally {
    if (stored === undefined) await database()`delete from settings where key = 'stripe_tax'`
    else await database()`update settings set value = ${stored.value} where key = 'stripe_tax'`
  }
}

/** Each request from an address of its own, so the limits are never met here. */
const headers = (secret: string | null = E2E_STORE_API_SECRET) => ({ ...(secret === null ? {} : { Authorization: `Bearer ${secret}` }), 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })
type Started = { checkoutId: string; statusToken: string; clientSecret: string; publishableKey: string; expiresAt: string; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; changes: unknown[]; shipping: { mode: string }; shipTo: unknown; options: Offer[]; selectedId: string | null }
type Offer = { id: string; kind: string; label: string; amountCents: number }
type Offered = { options: Offer[]; selectedId?: string; totals?: Record<string, number>; problem?: string; clientSecret?: string }

async function start(request: APIRequestContext, body: unknown, base = '') {
  const response = await request.post(`${base}/api/store/checkout`, { headers: headers(), data: body })
  return { status: response.status(), cache: response.headers()['cache-control'], body: (await response.json()) as Started & { problem?: string } }
}
async function address(request: APIRequestContext, checkoutId: string, body: unknown, base = '') {
  const response = await request.post(`${base}/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: body })
  return { status: response.status(), cache: response.headers()['cache-control'], body: (await response.json()) as Offered & { fields?: string[] } }
}
const rowOf = async (id: string) =>
  (await database()`
    select kind, status, order_id, project_id, status_token, stripe_session_id as session, lines, subtotal_cents, delivery, ship_to, offers, customer_name, customer_phone,
      round(extract(epoch from (expires_at - created_at)))::int as seconds, updated_at::text as marker
    from checkouts where id = ${id}`)[0]
/** The calls that change something at Stripe (the reads left out), as `[what, form]`. */
async function writes() {
  return (await fakeStripe.calls()).filter((call) => call.method === 'POST').map((call) => [call.path === '/v1/checkout/sessions' ? 'create' : call.path.endsWith('/expire') ? 'expire' : 'update', formOf(call)] as const)
}

test('neither call answers without the secret, and nothing is made', async ({ request }) => {
  const ids = await catalog()
  const body = { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }] }, delivery: 'ship' }
  const before = (await database()`select count(*)::int as n from checkouts`)[0].n
  for (const secret of [null, 'wrong', '']) {
    const started = await request.post('/api/store/checkout', { headers: headers(secret), data: body })
    expect(started.status()).toBe(401)
    expect(await started.json()).toEqual({ problem: 'unauthorized' })
    const offered = await request.post(`/api/store/checkout/${crypto.randomUUID()}/shipping`, { headers: headers(secret), data: TEXAS })
    expect(offered.status()).toBe(401)
    expect(await offered.json()).toEqual({ problem: 'unauthorized' })
  }
  // a signed-out GET is no way in either
  expect((await request.get('/api/store/checkout', { headers: headers() })).status()).toBe(405)
  expect((await database()`select count(*)::int as n from checkouts`)[0].n).toBe(before)
  expect(await fakeStripe.calls()).toEqual([])
})

test('a cart is priced and frozen, its session made, an address priced, the cart changed, and the delivery changed, all on one row', async ({ request }) => {
  const ids = await catalog()
  await withTax(false, async () => {
    // a new checkout: the price is the catalog's (the hint only says it changed), and the product off the website is gone
    const first = await start(request, { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2, unitCents: 11_000 }, { variantId: ids.hiddenVariant, quantity: 1 }] }, delivery: 'ship', contact: { email: 'invented.checkout.customer@example.com' } })
    expect(first.status).toBe(200)
    expect(first.cache).toBe('no-store')
    const { checkoutId, statusToken, clientSecret } = first.body
    expect(first.body).toMatchObject({
      delivery: 'ship', subtotalCents: 24_600, shipping: { mode: 'calculated' }, shipTo: null, options: [], selectedId: null,
      lines: [{ variantId: ids.oak, title: `${PREFIX}Shelf`, variantTitle: 'Oak', quantity: 2, unitCents: 12_300, lineCents: 24_600, imageSrc: null }],
      changes: [{ variantId: ids.oak, reason: 'price' }, { variantId: ids.hiddenVariant, reason: 'gone' }],
    })
    expect(statusToken).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(first.body.publishableKey).toMatch(/^pk_test_/)

    let row = await rowOf(checkoutId)
    expect(row).toMatchObject({ kind: 'cart', status: 'open', status_token: statusToken, subtotal_cents: 24_600, delivery: 'ship', ship_to: null, offers: null })
    // four hours (the server's clock set it, the database's the row's start: a little apart)
    expect(Math.abs(row.seconds - 4 * 60 * 60)).toBeLessThan(120)
    expect(row.lines).toEqual([{ variantId: ids.oak, productId: ids.shelf, title: `${PREFIX}Shelf`, variantTitle: 'Oak', collection: `${PREFIX}collection`, quantity: 2, unitCents: 12_300, fromStock: false, imageSrc: null }])
    // the ids are minted, and no order or project exists for them yet
    expect(row.order_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(await database()`select 1 from orders where id = ${row.order_id}`).toEqual([])
    expect(await database()`select 1 from projects where id = ${row.project_id}`).toEqual([])

    let calls = await writes()
    expect(calls.map(([what]) => what)).toEqual(['create'])
    const made = calls[0][1]
    expect(made).toMatchObject({
      ui_mode: 'elements', mode: 'payment', 'permissions[update_shipping_details]': 'server_only', 'shipping_address_collection[allowed_countries][0]': 'US',
      return_url: `${E2E_STORE_SITE_URL}/checkout/done?t=${statusToken}`, client_reference_id: row.order_id, 'metadata[order_id]': row.order_id, 'metadata[checkout_id]': checkoutId,
      // the hash of the lines it is made with, in the session's own metadata (never the payment's)
      'metadata[lines_hash]': linesHash(row.lines),
      'line_items[0][price_data][unit_amount]': '12300', 'line_items[0][quantity]': '2', 'line_items[0][price_data][product_data][name]': `${PREFIX}Shelf, Oak`,
      'excluded_payment_method_types[0]': 'us_bank_account', 'wallet_options[link][display]': 'never',
    })
    for (const never of ['payment_method_types', 'payment_intent_data[receipt_email]', 'shipping_options', 'automatic_tax', 'collected_information']) expect(Object.keys(made).filter((key) => key.startsWith(never)), never).toEqual([])
    expect(Object.keys(made).filter((key) => key.includes('tax_code') || key.includes('tax_behavior'))).toEqual([])
    const session = row.session as string
    expect(clientSecret).toBe(await fakeStripe.clientSecretOf(session))

    // an address that is not one: its fields, and nothing asked of Stripe
    expect(await address(request, checkoutId, { name: '', address: { line1: '1 Main', city: 'Austin', state: 'Texas', postal_code: '787' } })).toMatchObject({ status: 422, body: { problem: 'address', fields: ['name', 'state', 'postal_code'] } })
    // no rate source (the second server): no rates, and the session is left alone, with no address on it
    expect(await address(request, checkoutId, TEXAS, KEYLESS)).toMatchObject({ status: 200, cache: 'no-store', body: { options: [], problem: 'no_rates' } })
    expect((await writes()).map(([what]) => what)).toEqual(['create'])
    expect(await rowOf(checkoutId)).toMatchObject({ session, ship_to: null, offers: null })

    // the address, priced: ONE update with the address and the offer together
    const offered = await address(request, checkoutId, TEXAS)
    expect(offered.status).toBe(200)
    expect(offered.cache).toBe('no-store')
    expect(offered.body.options).toEqual([{ id: expect.stringMatching(/^shr_/), kind: 'carrier', label: 'Standard shipping (test)', amountCents: E2E_TEST_FLAT_RATE_CENTS }])
    expect(offered.body.selectedId).toBe(offered.body.options[0].id)
    expect(offered.body.totals).toEqual({ subtotalCents: 24_600, discountCents: 0, shippingCents: 1_500, taxCents: 0, totalCents: 26_100 })
    calls = await writes()
    expect(calls.map(([what]) => what)).toEqual(['create', 'update'])
    expect(calls[1][1]).toEqual({
      'collected_information[shipping_details][name]': NAME, 'collected_information[shipping_details][address][line1]': '12 Invented Street', 'collected_information[shipping_details][address][city]': 'Austin',
      'collected_information[shipping_details][address][state]': 'TX', 'collected_information[shipping_details][address][postal_code]': '78701', 'collected_information[shipping_details][address][country]': 'US',
      'shipping_options[0][shipping_rate_data][type]': 'fixed_amount', 'shipping_options[0][shipping_rate_data][display_name]': 'Standard shipping (test)',
      'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '1500', 'shipping_options[0][shipping_rate_data][fixed_amount][currency]': 'usd',
    })
    row = await rowOf(checkoutId)
    expect(row).toMatchObject({ session, customer_name: NAME, customer_phone: '512-555-0100', ship_to: { name: NAME, phone: '512-555-0100', address: { ...TEXAS.address } }, offers: { options: offered.body.options, selectedId: offered.body.selectedId, totals: offered.body.totals } })

    // the page loaded again with the same cart: the same checkout, and nothing asked of Stripe that changes anything
    const again = await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, delivery: 'ship' })
    expect(again.body).toMatchObject({ checkoutId, statusToken, clientSecret, changes: [], shipTo: { name: NAME }, options: offered.body.options, selectedId: offered.body.selectedId })
    expect((await writes()).map(([what]) => what)).toEqual(['create', 'update'])
    expect((await rowOf(checkoutId)).marker).toBe(row.marker)

    // the cart changed: the lines, the stored address and the offer quoted again, in one update, on the same session
    const changed = await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }, { variantId: ids.birch, quantity: 1 }] }, delivery: 'ship' })
    expect(changed.body).toMatchObject({ checkoutId, clientSecret, subtotalCents: 22_200 })
    expect(changed.body.options).toHaveLength(1)
    expect(changed.body.options[0].id).not.toBe(offered.body.options[0].id)
    calls = await writes()
    expect(calls.map(([what]) => what)).toEqual(['create', 'update', 'update'])
    expect(calls[2][1]).toMatchObject({
      'line_items[0][price_data][unit_amount]': '12300', 'line_items[0][quantity]': '1', 'line_items[1][price_data][unit_amount]': '9900', 'line_items[1][price_data][product_data][name]': `${PREFIX}Shelf, Birch`,
      'collected_information[shipping_details][address][postal_code]': '78701', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '1500',
      // the hash moves with the lines, in the same update
      'metadata[lines_hash]': linesHash((await rowOf(checkoutId)).lines),
    })
    expect(calls[2][1]['metadata[lines_hash]']).not.toBe(calls[0][1]['metadata[lines_hash]'])
    expect(Object.keys(calls[0][1]).filter((key) => key.startsWith('payment_intent_data[metadata]')).sort()).toEqual(['payment_intent_data[metadata][checkout_id]', 'payment_intent_data[metadata][order_id]'])
    // the address update before it carried no lines, so no hash
    expect(Object.keys(calls[1][1]).filter((key) => key.startsWith('metadata'))).toEqual([])
    expect(await rowOf(checkoutId)).toMatchObject({ session, subtotal_cents: 22_200, offers: { options: changed.body.options, totals: { subtotalCents: 22_200, shippingCents: 1_500, taxCents: 0, totalCents: 23_700 } } })

    // another address that cannot be priced, now that one is stored: the session is expired and replaced on the
    // same row, the address and offers cleared, and the answer carries the new session's client secret
    const none = await address(request, checkoutId, CALIFORNIA, KEYLESS)
    expect(none.status).toBe(200)
    expect(none.body).toMatchObject({ options: [], problem: 'no_rates' })
    row = await rowOf(checkoutId)
    expect(row.session).not.toBe(session)
    expect(row).toMatchObject({ status: 'open', status_token: statusToken, ship_to: null, offers: null, subtotal_cents: 22_200 })
    expect(none.body.clientSecret).toBe(await fakeStripe.clientSecretOf(row.session as string))
    expect(none.body.clientSecret).not.toBe(clientSecret)
    expect((await writes()).map(([what]) => what)).toEqual(['create', 'update', 'update', 'expire', 'create'])
    expect((await fakeStripe.sessions()).sort((a, b) => a.status.localeCompare(b.status))).toEqual([{ id: session, status: 'expired' }, { id: row.session, status: 'open' }])

    // the delivery changed to pickup: expired and replaced again, by a session of the pickup shape, on the same row
    const second = row.session as string
    const typed = { name: 'Invented Pickup Name', phone: '512-555-0100' }
    const pickup = await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }, { variantId: ids.birch, quantity: 1 }] }, delivery: 'pickup', contact: typed })
    expect(pickup.body).toMatchObject({ checkoutId, statusToken, delivery: 'pickup', shipping: { mode: 'pickup' }, options: [], shipTo: null, contact: typed })
    expect(pickup.body.clientSecret).not.toBe(none.body.clientSecret)
    calls = await writes()
    expect(calls.map(([what]) => what)).toEqual(['create', 'update', 'update', 'expire', 'create', 'expire', 'create'])
    expect(calls[6][1]).toMatchObject({ ui_mode: 'elements', 'shipping_options[0][shipping_rate_data][display_name]': 'Pickup', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '0', 'metadata[checkout_id]': checkoutId, 'metadata[order_id]': row.order_id })
    for (const never of ['permissions', 'shipping_address_collection', 'collected_information']) expect(Object.keys(calls[6][1]).filter((key) => key.startsWith(never)), never).toEqual([])
    row = await rowOf(checkoutId)
    expect(row).toMatchObject({ delivery: 'pickup', status: 'open' })
    expect((await fakeStripe.sessions()).filter((held) => held.status === 'open')).toEqual([{ id: row.session, status: 'open' }])
    expect(row.session).not.toBe(second)
    // a pickup has no address to price
    expect(await address(request, checkoutId, TEXAS)).toMatchObject({ status: 409, body: { problem: 'pickup' } })
    // a reload on Pick up (the page names the checkout and sends no contact): the name and phone come back from the row, never the email
    const reload = await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }, { variantId: ids.birch, quantity: 1 }] }, delivery: 'pickup' })
    expect(reload.body).toMatchObject({ checkoutId, shipTo: null, contact: typed })
    expect(JSON.stringify(reload.body)).not.toContain('invented.checkout.customer')

    // paid at Stripe before the webhook lands: closed, with the token, because this caller named the checkout
    await fakeStripe.session(row.session as string, 'complete')
    const closed = await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 5 }] }, delivery: 'pickup' })
    expect(closed).toMatchObject({ status: 409, cache: 'no-store', body: { problem: 'closed', statusToken } })
    expect((await rowOf(checkoutId)).subtotal_cents).toBe(22_200)
    // and with the row completed
    await database()`update checkouts set status = 'completed', updated_at = now() where id = ${checkoutId}`
    expect((await start(request, { checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 5 }] }, delivery: 'ship' })).body).toEqual({ problem: 'closed', statusToken })
    expect(await address(request, checkoutId, TEXAS)).toMatchObject({ status: 409, body: { problem: 'closed' } })
  })
})

test('a row that holds another cart of the SAME price than its session is never handed back as it is: the next call writes the row\'s lines and their hash to the session', async ({ request }) => {
  const ids = await catalog()
  await withTax(false, async () => {
    // 33 in oak at $123 and 41 in birch at $99 are both $4,059: the subtotal cannot tell the two carts apart
    const oak = { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 33 }] }, delivery: 'pickup' }
    const birch = { source: { kind: 'cart', lines: [{ variantId: ids.birch, quantity: 41 }] }, delivery: 'pickup' }
    const first = await start(request, oak)
    const other = await start(request, birch)
    expect([first.body.subtotalCents, other.body.subtotalCents]).toEqual([405_900, 405_900])
    const id = first.body.checkoutId
    const session = (await rowOf(id)).session as string
    // As a line update Stripe never took and a put-back that failed leave them: the row holds the birch, its session the oak
    const oakLines = (await rowOf(id)).lines
    const birchLines = (await rowOf(other.body.checkoutId)).lines
    expect(linesHash(birchLines)).not.toBe(linesHash(oakLines))
    await database()`update checkouts set lines = ${JSON.stringify(birchLines)}::jsonb, updated_at = clock_timestamp() where id = ${id}`

    const before = (await writes()).length
    const again = await start(request, { ...birch, checkoutId: id })
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ checkoutId: id, clientSecret: first.body.clientSecret, subtotalCents: 405_900 })
    const calls = await writes()
    expect(calls.slice(before).map(([what]) => what)).toEqual(['update'])
    expect(calls.at(-1)![1]).toMatchObject({ 'line_items[0][price_data][unit_amount]': '9900', 'line_items[0][quantity]': '41', 'metadata[lines_hash]': linesHash(birchLines) })
    expect((await rowOf(id)).session).toBe(session)
    // and now the two agree: the same call writes nothing more at Stripe
    expect((await start(request, { ...birch, checkoutId: id })).status).toBe(200)
    expect((await writes()).length).toBe(calls.length)
  })
})

test('with Stripe Tax on: the totals are Stripe\'s, the offer carries the shipping tax code, and a pickup names the studio\'s tax location', async ({ request }) => {
  const ids = await catalog()
  await withTax(true, async () => {
    const first = await start(request, { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 2 }] }, delivery: 'ship' })
    expect(first.status).toBe(200)
    const offered = await address(request, first.body.checkoutId, CALIFORNIA)
    // the fake taxes a California address 10.25% of goods and shipping: a number only Stripe's answer holds
    expect(offered.body.totals).toEqual({ subtotalCents: 24_600, discountCents: 0, shippingCents: 1_500, taxCents: 2_675, totalCents: 28_775 })
    let calls = await writes()
    expect(calls[0][1]).toMatchObject({ 'automatic_tax[enabled]': 'true', 'line_items[0][price_data][tax_behavior]': 'exclusive', 'line_items[0][price_data][product_data][tax_code]': 'txcd_99999999' })
    expect(calls[1][1]).toMatchObject({
      'collected_information[shipping_details][address][state]': 'CA',
      'shipping_options[0][shipping_rate_data][tax_behavior]': 'exclusive', 'shipping_options[0][shipping_rate_data][tax_code]': 'txcd_92010000',
    })

    await fakeStripe.reset()
    const pickup = await start(request, { source: { kind: 'cart', lines: [{ variantId: ids.birch, quantity: 1 }] }, delivery: 'pickup' })
    expect(pickup.status).toBe(200)
    calls = await writes()
    expect(calls[0][1]).toMatchObject({ 'line_items[0][price_data][product_data][tax_details][tax_code]': 'txcd_99999999', 'line_items[0][price_data][product_data][tax_details][performance_location]': E2E_TAX_PICKUP_LOCATION, 'shipping_options[0][shipping_rate_data][tax_code]': 'txcd_92010000' })
  })
})

test('what cannot be started says so: nothing to buy, a link that is not there, no publishable key, Stripe failing; an unknown id starts anew', async ({ request }) => {
  const ids = await catalog()
  await withTax(false, async () => {
    const cart = { source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 1 }] }, delivery: 'ship' }
    expect(await start(request, { source: { kind: 'cart', lines: [{ variantId: ids.hiddenVariant, quantity: 1 }] }, delivery: 'ship' })).toMatchObject({ status: 422, body: { problem: 'empty' } })
    // a link is a real call now (checkout-link.spec.ts): one that does not exist is the one 404 every refused link answers
    expect(await start(request, { source: { kind: 'link', token: 'e2eInventedShareToken01', option: 0 }, delivery: 'ship' })).toMatchObject({ status: 404, body: { problem: 'not_found' } })
    expect(await start(request, 'not the request')).toMatchObject({ status: 422, body: { problem: 'invalid' } })
    // the second server has no publishable key: the page could not be built, so nothing is started
    expect(await start(request, cart, KEYLESS)).toMatchObject({ status: 503, body: { problem: 'retry' } })
    expect(await fakeStripe.calls()).toEqual([])
    expect(await ours()).toEqual([])

    // Stripe refuses the session: retry, and the row made for it is ended, not left open with no session
    await fakeStripe.answer({ create: 'error' })
    const failed = await start(request, cart)
    expect(failed).toMatchObject({ status: 503, body: { problem: 'retry' } })
    expect(Object.keys(failed.body)).toEqual(['problem'])
    expect(await ours()).toEqual([{ id: expect.any(String), status: 'expired', session: null }])
    await fakeStripe.answer({ create: 'ok' })

    // an id that is no checkout: a new one
    const unknown = crypto.randomUUID()
    const fresh = await start(request, { ...cart, checkoutId: unknown })
    expect(fresh.status).toBe(200)
    expect(fresh.body.checkoutId).not.toBe(unknown)

    // Stripe failing on the shipping update: retry, nothing stored, and the next try goes through
    await fakeStripe.answer({ update: 'error' })
    expect(await address(request, fresh.body.checkoutId, TEXAS)).toMatchObject({ status: 503, body: { problem: 'retry' } })
    // (the row says an address is in flight and its offers are unknown)
    expect(await rowOf(fresh.body.checkoutId)).toMatchObject({ offers: null, status: 'open' })
    expect((await rowOf(fresh.body.checkoutId)).ship_to).not.toBeNull()
    await fakeStripe.answer({ update: 'ok' })
    expect((await address(request, fresh.body.checkoutId, TEXAS)).body.options).toHaveLength(1)

    // Stripe refusing the address itself: 422 address, the row keeps what it held
    const held = (await rowOf(fresh.body.checkoutId)).offers
    await fakeStripe.answer({ address: 'refuse' })
    expect(await address(request, fresh.body.checkoutId, TEXAS)).toMatchObject({ status: 422, body: { problem: 'address', fields: ['address'] } })
    expect((await rowOf(fresh.body.checkoutId)).offers).toEqual(held)
    await fakeStripe.answer({ address: 'ok' })

    // Stripe applies a change and the answer is lost: the next call, with the cart the row holds, writes it back
    await fakeStripe.answer({ update: 'after' })
    expect(await start(request, { ...cart, checkoutId: fresh.body.checkoutId, source: { kind: 'cart', lines: [{ variantId: ids.oak, quantity: 3 }] } })).toMatchObject({ status: 503, body: { problem: 'retry' } })
    await fakeStripe.answer({ update: 'ok' })
    const repaired = await start(request, { ...cart, checkoutId: fresh.body.checkoutId })
    expect(repaired.status).toBe(200)
    expect(repaired.body.subtotalCents).toBe(12_300)
    const last = (await writes()).at(-1)!
    expect(last[0]).toBe('update')
    expect(last[1]).toMatchObject({ 'line_items[0][quantity]': '1', 'collected_information[shipping_details][address][state]': 'TX' })

    // an emptied cart: the session is expired and the row ended
    const second = await start(request, cart)
    expect(await start(request, { source: { kind: 'cart', lines: [] }, delivery: 'ship', checkoutId: second.body.checkoutId })).toMatchObject({ status: 422, body: { problem: 'empty' } })
    expect((await rowOf(second.body.checkoutId)).status).toBe('expired')
    expect((await writes()).at(-1)![0]).toBe('expire')

    // a checkout whose session Stripe has ended: the shipping call says expired, and the next start begins anew
    await fakeStripe.session((await rowOf(fresh.body.checkoutId)).session as string, 'expired')
    expect(await address(request, fresh.body.checkoutId, TEXAS)).toMatchObject({ status: 409, body: { problem: 'expired' } })
    const after = await start(request, { ...cart, checkoutId: fresh.body.checkoutId })
    expect(after.status).toBe(200)
    expect(after.body.checkoutId).not.toBe(fresh.body.checkoutId)
    expect(after.body.statusToken).not.toBe(fresh.body.statusToken)
  })
})
