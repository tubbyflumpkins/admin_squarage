import { expect, test, type APIRequestContext } from '@playwright/test'
import { E2E_NO_PUBLISHABLE_PORT, E2E_STORE_API_SECRET, E2E_TEST_FLAT_RATE_CENTS } from '../../scripts/e2eEnv'
import { BUSY_WAIT_MS } from '../../src/shipping/priceShipping'
import { RATE_BUDGET_MS } from '../../src/shipping/rates'
import { deleteOrdersNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { fakeShippo } from './fakeShippo'
import { fakeStripe, formOf } from './fakeStripe'

// What the checkout's shipping call prices, through the run's servers: the real rate source (local delivery, carriers
// through the fake Shippo, freight) with the flat test rate behind it for what is not set up. The main server has the
// flat test rate on; the second (the same database, fakes and build) has none. The products are titled
// "E2E checkout-shipping: …", every checkout row holds a line so titled, and both are deleted after each test; the
// three shipping settings are put back as found. Names and addresses are invented. Shippo is the fake: no call
// leaves the machine.

const PREFIX = 'E2E checkout-shipping: '
const KEYLESS = `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`
const KEYS = ['ship_from', 'local_delivery', 'shipping_handling']
const NAME = `${PREFIX}Invented Customer`
const EVENT_PREFIX = 'evt_e2eCheckoutShipping'
const EMAIL = 'invented.shipping.customer@example.com'
const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-010-0100' }
const LOCAL = { enabled: true, radiusMiles: 30, feeCents: 7_500 }
const BOX = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const FAR = { name: NAME, address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const NEAR = { name: NAME, address: { line1: '34 Invented Avenue', city: 'Los Angeles', state: 'CA', postal_code: '90013' } }
/** The fake's three rates for one parcel, cheapest first, as the rule labels them. The checkout offers UPS's only; USPS's is answered and never offered. */
const GROUND = { label: 'UPS Ground', amountCents: 1_210, serviceToken: 'ups_ground' }
const PRIORITY = { label: 'USPS Priority Mail', amountCents: 2_655, serviceToken: 'usps_priority' }
const SECOND_DAY = { label: 'UPS Second Day Air', amountCents: 3_480, serviceToken: 'ups_second_day_air' }

type Option = { id: string; kind: string; label: string; amountCents: number; minDays?: number; maxDays?: number }
let kept: { key: string; value: string }[] = []

async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  await database()`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
  await database()`delete from checkouts c where exists (select 1 from jsonb_array_elements(c.lines) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await deleteProductsNamed(PREFIX)
}
async function putSettingsBack() {
  await database()`delete from settings where key = any(${KEYS})`
  for (const row of kept) await database()`insert into settings (key, value, updated_at) values (${row.key}, ${row.value}, now())`
}
test.beforeAll(async () => {
  kept = (await database()`select key, value from settings where key = any(${KEYS})`).map((row) => ({ key: String(row.key), value: String(row.value) }))
  await cleanUp()
})
test.beforeEach(async () => {
  await fakeStripe.reset()
  await fakeShippo.reset()
  // the studio's side is set up for each test; a test that needs less deletes what it must
  await set('ship_from', SHIP_FROM)
  await set('local_delivery', LOCAL)
  await database()`delete from settings where key = 'shipping_handling'`
})
test.afterEach(async () => {
  await cleanUp()
  await putSettingsBack()
})
test.afterAll(async () => {
  await putSettingsBack()
})

async function set(key: string, value: unknown) {
  await database()`insert into settings (key, value, updated_at) values (${key}, ${JSON.stringify(value)}, now()) on conflict (key) do update set value = ${JSON.stringify(value)}, updated_at = now()`
}

/** One product On the website with one variant, its shipping as given (null: not set up). Returns the variant. */
async function product(title: string, shipping: unknown, priceCents = 50_000) {
  const id = crypto.randomUUID()
  const variant = crypto.randomUUID()
  const sql = database()
  await sql`insert into catalog_products (id, handle, title, on_website, shipping) values (${id}, ${`e2e-checkout-shipping-${id}`}, ${`${PREFIX}${title}`}, true, ${shipping === null ? null : JSON.stringify(shipping)}::jsonb)`
  await sql`insert into catalog_variants (id, product_id, price_cents) values (${variant}, ${id}, ${priceCents})`
  return { variant, product: id }
}

const headers = () => ({ Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })

/** A checkout for one variant, then its address priced: what the shipping call answered and what the row holds. */
async function priced(request: APIRequestContext, variant: string, to: unknown, base = '') {
  // The start call is always the main server's (the second has no publishable key, so it cannot start one); only the shipping call goes to `base`
  const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: variant, quantity: 1 }] }, delivery: 'ship' } })
  expect(started.status()).toBe(200)
  const { checkoutId } = (await started.json()) as { checkoutId: string }
  const begun = Date.now()
  const response = await request.post(`${base}/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: to })
  const took = Date.now() - begun
  const body = (await response.json()) as { options: Option[]; problem?: string; selectedId?: string }
  const [row] = await database()`select offers from checkouts where id = ${checkoutId}`
  return { status: response.status(), body, took, offers: (row.offers ?? null) as { options: (Option & { carrier?: string; serviceToken?: string })[] } | null }
}

/** The tax switch as given for one run, then put back as found. Off: the totals are the plain sums. */
async function withTax(on: boolean, run: () => Promise<void>) {
  const [stored] = await database()`select value from settings where key = 'stripe_tax'`
  const value = on ? 'true' : 'false'
  await database()`insert into settings (key, value, updated_at) values ('stripe_tax', ${value}, now()) on conflict (key) do update set value = ${value}`
  try {
    await run()
  } finally {
    if (stored === undefined) await database()`delete from settings where key = 'stripe_tax'`
    else await database()`update settings set value = ${stored.value} where key = 'stripe_tax'`
  }
}
const withTaxOff = (run: () => Promise<void>) => withTax(false, run)

test("a set-up parcel product to a far address: UPS's prices only, stored with carrier and service, answered without them", async ({ request }) => {
  const { variant } = await product('Boxed shelf', { kind: 'parcel', boxes: [BOX] })
  await withTaxOff(async () => {
    const answer = await priced(request, variant, FAR)
    expect(answer.status).toBe(200)
    expect(answer.body.options.map(({ label, amountCents }) => ({ label, amountCents }))).toEqual([GROUND, SECOND_DAY].map(({ label, amountCents }) => ({ label, amountCents })))
    // Shippo answered USPS too, cheaper than UPS's second: it is dropped, on the answer and on the row
    expect((await fakeShippo.rates()).map((one) => one.token)).toContain(PRIORITY.serviceToken)
    expect(JSON.stringify([answer.body, answer.offers])).not.toMatch(/USPS|Priority Mail/)
    // not the flat test rate, though it is on at this server
    expect(answer.body.options.map((option) => option.label)).not.toContain('Standard shipping (test)')
    for (const option of answer.body.options) {
      expect(Object.keys(option).sort()).toEqual(['amountCents', 'id', 'kind', ...(option.minDays === undefined ? [] : ['maxDays', 'minDays']), 'label'].sort())
    }
    expect(JSON.stringify(answer.body)).not.toMatch(/ups_ground|usps_priority|serviceToken|"carrier":|handling/)
    // each stored carrier offer says the handling in its amount (none here), for its tax code
    expect(answer.offers!.options.map((option) => (option as { handlingCents?: number }).handlingCents)).toEqual([0, 0])
    expect(answer.offers!.options.map(({ id, carrier, serviceToken }) => ({ id, carrier, serviceToken }))).toEqual([
      { id: answer.body.options[0].id, carrier: 'UPS', serviceToken: GROUND.serviceToken },
      { id: answer.body.options[1].id, carrier: 'UPS', serviceToken: SECOND_DAY.serviceToken },
    ])
    // one shipment to Shippo, and only where and what: the studio's address, the customer's street, city, state and ZIP, the box
    const asked = await fakeShippo.requests()
    expect(asked).toHaveLength(1)
    const body = asked[0].body as { address_from: Record<string, unknown>; address_to: Record<string, unknown>; parcels: unknown[] }
    expect(body.address_to).toEqual({ name: 'Customer', street1: '12 Invented Street', city: 'Austin', state: 'TX', zip: '78701', country: 'US', is_residential: true })
    expect(body.address_from).toMatchObject({ street1: '1 Test St', city: 'Los Angeles', state: 'CA', zip: '90012' })
    expect(body.parcels).toHaveLength(1)
    expect(JSON.stringify(asked)).not.toContain(NAME)
  })
})

test("a near California address: local delivery first, then UPS's prices", async ({ request }) => {
  const { variant } = await product('Near shelf', { kind: 'parcel', boxes: [BOX] })
  await withTaxOff(async () => {
    const answer = await priced(request, variant, NEAR)
    expect(answer.status).toBe(200)
    expect(answer.body.options[0]).toMatchObject({ kind: 'local_delivery', label: 'Local delivery', amountCents: 7_500 })
    expect(answer.body.selectedId).toBe(answer.body.options[0].id)
    expect(answer.body.options.slice(1).map((option) => option.label)).toEqual([GROUND.label, SECOND_DAY.label])
    expect(answer.offers!.options[0]).not.toHaveProperty('carrier')
  })
})

test("with Stripe Tax on: UPS's price at cost carries the Shipping code, local delivery the taxed one, and with handling added every charge is taxed", async ({ request }) => {
  const { variant } = await product('Taxed shelf', { kind: 'parcel', boxes: [BOX] })
  /** The label and tax code of each shipping option in the last update sent to Stripe. */
  const sent = async () => {
    const updates = (await fakeStripe.calls()).filter((call) => call.method === 'POST' && call.path !== '/v1/checkout/sessions' && !call.path.endsWith('/expire'))
    const form = formOf(updates.at(-1)!)
    return [0, 1, 2].map((at) => [form[`shipping_options[${at}][shipping_rate_data][display_name]`], form[`shipping_options[${at}][shipping_rate_data][tax_code]`], form[`shipping_options[${at}][shipping_rate_data][tax_behavior]`]])
  }
  await withTax(true, async () => {
    // no handling: the carrier's charge is the carrier's own
    const plain = await priced(request, variant, NEAR)
    expect(plain.status).toBe(200)
    expect(await sent()).toEqual([
      ['Local delivery', 'txcd_92010000', 'exclusive'],
      [GROUND.label, 'txcd_92010001', 'exclusive'],
      [SECOND_DAY.label, 'txcd_92010001', 'exclusive'],
    ])
    // the product lines keep the goods code
    const created = formOf((await fakeStripe.calls()).find((call) => call.method === 'POST' && call.path === '/v1/checkout/sessions')!)
    expect(created['line_items[0][price_data][product_data][tax_code]']).toBe('txcd_99999999')
    expect(JSON.stringify(plain.body)).not.toMatch(/handling|txcd_/)

    // handling above $0 is in each carrier price: those charges are taxed too
    await fakeStripe.reset()
    await set('shipping_handling', { cents: 725 })
    const handled = await priced(request, variant, NEAR)
    expect(handled.body.options.slice(1).map((option) => option.amountCents)).toEqual([GROUND.amountCents + 725, SECOND_DAY.amountCents + 725])
    expect(await sent()).toEqual([
      ['Local delivery', 'txcd_92010000', 'exclusive'],
      [GROUND.label, 'txcd_92010000', 'exclusive'],
      [SECOND_DAY.label, 'txcd_92010000', 'exclusive'],
    ])
  })
  // tax off: no code at all
  await fakeStripe.reset()
  await withTaxOff(async () => {
    await priced(request, variant, NEAR)
    expect((await sent()).map(([, code, behaviour]) => [code, behaviour])).toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]])
  })
})

test('local delivery free from an amount: the fee under it, free at it, and a changed quantity is priced again by the next start', async ({ request }) => {
  // $20, free for orders of $250 or more: one piece at $125 pays, two come to $250.00 exactly and do not
  await set('local_delivery', { enabled: true, radiusMiles: 30, feeCents: 2_000, freeFromCents: 25_000 })
  const { variant } = await product('Small stool', { kind: 'parcel', boxes: [BOX] }, 12_500)
  await withTaxOff(async () => {
    const start = async (quantity: number, checkoutId?: string) => {
      const response = await request.post('/api/store/checkout', { headers: headers(), data: { ...(checkoutId ? { checkoutId } : {}), source: { kind: 'cart', lines: [{ variantId: variant, quantity }] }, delivery: 'ship' } })
      expect(response.status()).toBe(200)
      return (await response.json()) as { checkoutId: string; subtotalCents: number; options: Option[]; selectedId: string | null }
    }
    const local = (options: Option[]) => options.filter((option) => option.kind === 'local_delivery').map(({ label, amountCents }) => ({ label, amountCents }))
    const stored = async (checkoutId: string) => (await database()`select subtotal_cents, offers from checkouts where id = ${checkoutId}`)[0] as { subtotal_cents: number; offers: { options: Option[]; totals: { subtotalCents: number; shippingCents: number; totalCents: number } } }

    const { checkoutId } = await start(1)
    const first = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: NEAR })
    expect(first.status()).toBe(200)
    const one = (await first.json()) as { options: Option[]; selectedId: string }
    expect(local(one.options)).toEqual([{ label: 'Local delivery', amountCents: 2_000 }])
    expect(one.selectedId).toBe(one.options[0].id)
    expect((await stored(checkoutId)).offers.totals).toMatchObject({ subtotalCents: 12_500, shippingCents: 2_000, totalCents: 14_500 })

    // the cart's quantity goes to 2: the site's next start carries the new lines, and the answer carries the offers priced again
    const two = await start(2, checkoutId)
    expect(two.subtotalCents).toBe(25_000)
    expect(local(two.options)).toEqual([{ label: 'Local delivery', amountCents: 0 }])
    expect(two.options[0].id).not.toBe(one.options[0].id)
    expect(two.selectedId).toBe(two.options[0].id)
    // the carrier's prices are their own: only local delivery is free
    expect(two.options.slice(1).every((option) => option.kind === 'carrier' && option.amountCents > 0)).toBe(true)
    let row = await stored(checkoutId)
    expect(row.offers.options[0]).toMatchObject({ kind: 'local_delivery', amountCents: 0 })
    expect(row.offers.totals).toMatchObject({ subtotalCents: 25_000, shippingCents: 0, totalCents: 25_000 })
    // Stripe was sent the amount charged, in the same update as the lines
    const updates = (await fakeStripe.calls()).filter((call) => call.method === 'POST' && call.path !== '/v1/checkout/sessions' && !call.path.endsWith('/expire'))
    expect(formOf(updates.at(-1)!)).toMatchObject({ 'line_items[0][quantity]': '2', 'shipping_options[0][shipping_rate_data][display_name]': 'Local delivery', 'shipping_options[0][shipping_rate_data][fixed_amount][amount]': '0' })

    // and back to 1: the fee is back
    const back = await start(1, checkoutId)
    expect(local(back.options)).toEqual([{ label: 'Local delivery', amountCents: 2_000 }])
    row = await stored(checkoutId)
    expect(row.offers.totals).toMatchObject({ subtotalCents: 12_500, shippingCents: 2_000, totalCents: 14_500 })
  })
})

test('a freight product: the freight offer, and Shippo is not asked', async ({ request }) => {
  const { variant } = await product('Freight bench', { kind: 'freight', priceCents: 30_000 })
  await withTaxOff(async () => {
    const answer = await priced(request, variant, FAR)
    expect(answer.body.options.map(({ kind, label, amountCents }) => ({ kind, label, amountCents }))).toEqual([{ kind: 'freight', label: 'Freight delivery', amountCents: 30_000 }])
    expect(await fakeShippo.requests()).toEqual([])
  })
})

test('a product not set up: no rates without the variable, the flat test offer with it', async ({ request }) => {
  const { variant } = await product('Unset table', null)
  await withTaxOff(async () => {
    const without = await priced(request, variant, FAR, KEYLESS)
    expect(without.body).toMatchObject({ options: [], problem: 'no_rates' })
    const flat = await priced(request, variant, FAR)
    expect(flat.body.options.map(({ label, amountCents }) => ({ label, amountCents }))).toEqual([{ label: 'Standard shipping (test)', amountCents: E2E_TEST_FLAT_RATE_CENTS }])
    expect(await fakeShippo.requests()).toEqual([])
  })
})

test('ship-from not set: the same pair, though the product is set up', async ({ request }) => {
  const { variant } = await product('Boxed desk', { kind: 'parcel', boxes: [BOX] })
  await database()`delete from settings where key = 'ship_from'`
  await withTaxOff(async () => {
    expect((await priced(request, variant, FAR, KEYLESS)).body).toMatchObject({ options: [], problem: 'no_rates' })
    const flat = await priced(request, variant, FAR)
    expect(flat.body.options.map((option) => option.label)).toEqual(['Standard shipping (test)'])
    expect(await fakeShippo.requests()).toEqual([])
  })
})

test("Shippo answers with other carriers' rates only: no rates for a far address after a second try, local delivery alone for a near one", async ({ request }) => {
  const { variant } = await product('Other carriers shelf', { kind: 'parcel', boxes: [BOX] })
  await fakeShippo.answer('otheronly')
  await withTaxOff(async () => {
    const far = await priced(request, variant, FAR)
    expect(far.body).toMatchObject({ options: [], problem: 'no_rates' })
    // asked once, then once more: an answer with nothing the checkout offers is an empty one
    expect(await fakeShippo.requests()).toHaveLength(2)
    expect((await fakeShippo.rates()).map((one) => one.token)).toEqual(expect.arrayContaining(['usps_priority', 'fedex_ground']))
    const near = await priced(request, variant, NEAR)
    expect(near.body.options.map(({ kind, amountCents }) => ({ kind, amountCents }))).toEqual([{ kind: 'local_delivery', amountCents: 7_500 }])
    expect(JSON.stringify([far.offers, near.offers])).not.toMatch(/USPS|FedEx/)
  })
})

test('Shippo too slow: local delivery alone for a near address, "try again" for a far one (never no rates), inside the budget', async ({ request }) => {
  const { variant } = await product('Slow shelf', { kind: 'parcel', boxes: [BOX] })
  await fakeShippo.answer('slow', 30_000)
  await withTaxOff(async () => {
    const near = await priced(request, variant, NEAR)
    expect(near.body.options.map(({ kind, amountCents }) => ({ kind, amountCents }))).toEqual([{ kind: 'local_delivery', amountCents: 7_500 }])
    expect(near.took).toBeLessThan(RATE_BUDGET_MS)
    const far = await priced(request, variant, FAR)
    // nothing is known of the address, so the page is asked to try again; the flat test rate never fills in for a carrier that failed
    expect([far.status, far.body]).toEqual([503, { problem: 'retry' }])
    expect(far.offers).toBeNull()
    expect(far.took).toBeLessThan(RATE_BUDGET_MS)
  })
})

// Met on the live site 2026-12-22: UPS answered "too many requests" (through Shippo: status SUCCESS, no rates) to the
// second address typed on a checkout. The session was ended under the customer and the page said the address could
// not be priced. Now: asked once more after a wait, then "try again", with the session, its address and its offers kept.
test('UPS says "too many requests" to a second address: try again, the session and what it held are kept, and asked again it is priced on the same session', async ({ request }) => {
  const { variant } = await product('Busy carrier shelf', { kind: 'parcel', boxes: [BOX] })
  await withTaxOff(async () => {
    const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: variant, quantity: 1 }] }, delivery: 'ship' } })
    const { checkoutId } = (await started.json()) as { checkoutId: string }
    const held = async () => (await database()`select stripe_session_id as session, ship_to->'address'->>'line1' as line1, jsonb_array_length(offers->'options') as offers from checkouts where id = ${checkoutId}`)[0]
    const first = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: FAR })
    expect(first.status()).toBe(200)
    const before = await held()
    expect(before.offers).toBeGreaterThan(0)
    const expired = (await fakeStripe.calls()).filter((call) => call.path.endsWith('/expire')).length

    await fakeShippo.reset()
    await fakeShippo.answer('noratestoomany')
    const other = { ...FAR, address: { ...FAR.address, line1: '2 Other Rd' } }
    const begun = Date.now()
    const busy = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: other })
    expect([busy.status(), await busy.json()]).toEqual([503, { problem: 'retry' }])
    // asked, left alone for the wait, asked once more: two requests and never a third
    expect(await fakeShippo.requests()).toHaveLength(2)
    expect(Date.now() - begun).toBeGreaterThanOrEqual(BUSY_WAIT_MS)
    expect(await held()).toEqual(before)
    expect((await fakeStripe.calls()).filter((call) => call.path.endsWith('/expire'))).toHaveLength(expired)
    expect((await fakeStripe.calls()).filter((call) => call.method === 'POST' && call.path === '/v1/checkout/sessions')).toHaveLength(1)

    await fakeShippo.answer('ok')
    const again = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: other })
    expect(again.status()).toBe(200)
    const body = (await again.json()) as { options: Option[]; clientSecret?: string }
    expect(body.options.length).toBeGreaterThan(0)
    expect(body.clientSecret).toBeUndefined()
    expect(await held()).toMatchObject({ session: before.session, line1: '2 Other Rd' })
  })
})

test('priced by the real source and paid with the second carrier offer: an order with no flag and no task, and the status call carries no carrier or service', async ({ request, baseURL }) => {
  const { variant } = await product('Paid shelf', { kind: 'parcel', boxes: [BOX] })
  await withTaxOff(async () => {
    const started = await request.post('/api/store/checkout', { headers: headers(), data: { source: { kind: 'cart', lines: [{ variantId: variant, quantity: 1 }] }, delivery: 'ship', contact: { name: NAME, email: EMAIL } } })
    const { checkoutId, statusToken } = (await started.json()) as { checkoutId: string; statusToken: string }
    const offered = await request.post(`/api/store/checkout/${checkoutId}/shipping`, { headers: headers(), data: FAR })
    const { options } = (await offered.json()) as { options: Option[] }
    expect(options.map((option) => option.label)).toEqual([GROUND.label, SECOND_DAY.label])
    const [row] = await database()`select stripe_session_id as session from checkouts where id = ${checkoutId}`
    await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
    await fakeStripe.complete(row.session as string, { rate: 'second', taxCents: 0, email: EMAIL, name: NAME })
    expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])

    const [order] = await database()`select shipping_service, shipping_cents, source from orders where checkout_id = ${checkoutId}`
    expect(order).toMatchObject({ shipping_service: options[1].label, shipping_cents: options[1].amountCents, source: 'stripe' })
    // no flag: no task but the build tasks, and no stripe event that says the payment differed
    expect(await database()`select count(*)::int as n from tasks t join orders o on o.project_id = t.project_id where o.checkout_id = ${checkoutId} and t.title not like 'Build%'`).toEqual([{ n: 0 }])
    expect((await database()`select outcome from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX} and outcome <> 'ignored'`).map((r) => r.outcome)).toEqual(['paid'])
    // the carrier and service stay on the checkout's row; the status call never carries them
    const [stored] = await database()`select offers from checkouts where id = ${checkoutId}`
    expect(stored.offers.options[1]).toMatchObject({ carrier: 'UPS', serviceToken: SECOND_DAY.serviceToken })
    const status = await request.get(`/api/store/order/${statusToken}`, { headers: headers() })
    expect(status.status()).toBe(200)
    const said = JSON.stringify(await status.json())
    expect(said).toContain('"state":"paid"')
    expect(said).not.toMatch(/serviceToken|ups_second_day_air|ups_ground|"carrier":"UPS"/)
  })
})
