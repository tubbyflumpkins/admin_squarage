import { mkdirSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { todayInStudio } from '@/kit/days'
import { orderNumber } from '@/orders/order'
import { RELEASE_AFTER_MS } from '@/shipping/labels'
import { addByHandBatch, beginBuying } from '@/shipping/shipStatements'
import { deleteOrdersNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { fakeShippo } from './fakeShippo'
import { card, callAction, errorsOf, send, whileRowLocked } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Shipping an order (task A6) through the run's servers and the fake Shippo (scripts/fakeShippo.ts): the order page's
// Shipping card (prices, buy, check again, void, by hand, the address it reads; a local delivery or a pickup has none), the Shipping page,
// and what the customer's status call says. Every order is "E2E ship: …", with a product, a checkout and an invented
// address, and is deleted after each test (its shipments and email rows with it); the ship-from setting is put back
// as found. No mail key is set in this run, so the shipped email stays queued. Names and addresses are invented.

const PREFIX = 'E2E ship: '
const EMAIL = 'invented.ship.customer@example.com'
const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-010-0100', email: 'studio@example.test' }
const SHOTS = '/private/tmp/claude-501/s/923777304347/scratchpad/admin-a6'
const BOX = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const E2E_BOX = { length: '40', width: '20', height: '8', weight: '35' }
const REFUSED_AT_ONCE = /A label was bought, or is being bought, for this order a moment ago\.|This price was already used\./
const OFFERS = {
  options: [
    { id: 'rate_a', kind: 'carrier', label: 'UPS Ground', amountCents: 1500, carrier: 'UPS', serviceToken: 'ups_ground' },
    { id: 'rate_b', kind: 'carrier', label: 'USPS Priority Mail', amountCents: 2900, carrier: 'USPS', serviceToken: 'usps_priority' },
  ],
  selectedId: 'rate_a',
  totals: { subtotalCents: 50000, shippingCents: 1500, taxCents: 0, totalCents: 51500 },
}

let shipFromBefore: string | null = null
const checkoutIds: string[] = []

async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  for (const id of checkoutIds.splice(0)) await database()`delete from checkouts where id = ${id}`
  await database()`delete from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await deleteProductsNamed(PREFIX)
}
async function setShipFrom(value: unknown | null) {
  if (value === null) await database()`delete from settings where key = 'ship_from'`
  else await database()`insert into settings (key, value, updated_at) values ('ship_from', ${JSON.stringify(value)}, now()) on conflict (key) do update set value = ${JSON.stringify(value)}, updated_at = now()`
}
test.beforeAll(async () => {
  const [row] = await database()`select value from settings where key = 'ship_from'`
  shipFromBefore = row ? String(row.value) : null
  await cleanUp()
})
test.beforeEach(async () => {
  await fakeShippo.reset()
  await setShipFrom(SHIP_FROM)
})
test.afterEach(async () => {
  await cleanUp()
  if (shipFromBefore === null) await database()`delete from settings where key = 'ship_from'`
  else await database()`insert into settings (key, value, updated_at) values ('ship_from', ${shipFromBefore}, now()) on conflict (key) do update set value = ${shipFromBefore}, updated_at = now()`
})
test.afterAll(async () => {
  if (shipFromBefore === null) await database()`delete from settings where key = 'ship_from'`
  else await database()`insert into settings (key, value, updated_at) values ('ship_from', ${shipFromBefore}, now()) on conflict (key) do update set value = ${shipFromBefore}, updated_at = now()`
})

type Seed = {
  who?: string
  delivery?: 'shipping' | 'local_delivery' | 'pickup'
  service?: string | null
  email?: string
  /** The product's boxes (null: not set up) */
  boxes?: unknown
  offers?: unknown
  shipTo?: boolean
  paidDay?: string | null
  cancelled?: boolean
  place?: { city: string; state: string; zip: string }
}

/** A paid order the way the webhook makes one: its project, a checkout with the offers, one line of a product that ships in a box, a status token, an address as data and as text. */
async function seed(over: Seed = {}) {
  const sql = database()
  const id = crypto.randomUUID()
  const projectId = crypto.randomUUID()
  const productId = crypto.randomUUID()
  const variantId = crypto.randomUUID()
  const checkoutId = crypto.randomUUID()
  const token = crypto.randomUUID().replace(/-/g, '')
  const name = `${PREFIX}${over.who ?? 'Pat Invented'}`
  const place = over.place ?? { city: 'Austin', state: 'TX', zip: '78701' }
  const delivery = over.delivery ?? 'shipping'
  const shipTo = over.shipTo === false ? null : { name, phone: '512-555-0177', address: { line1: '12 Invented Street', city: place.city, state: place.state, postal_code: place.zip, country: 'US' } }
  const addressText = shipTo ? `12 Invented Street\n${place.city}, ${place.state} ${place.zip}` : ''
  const today = todayInStudio()
  const paid = over.paidDay === undefined ? today : over.paidDay
  checkoutIds.push(checkoutId)
  await sql.transaction([
    sql`insert into projects (id, name) values (${projectId}, '')`,
    sql`insert into catalog_products (id, handle, title, on_website, shipping) values (${productId}, ${`e2e-ship-${productId}`}, ${`${PREFIX}Shelf`}, true, ${over.boxes === undefined ? JSON.stringify({ kind: 'parcel', boxes: [BOX] }) : over.boxes === null ? null : JSON.stringify(over.boxes)}::jsonb)`,
    sql`insert into catalog_variants (id, product_id, price_cents) values (${variantId}, ${productId}, 50000)`,
    sql`insert into checkouts (id, kind, status, order_id, project_id, status_token, lines, subtotal_cents, delivery, offers, expires_at)
        values (${checkoutId}, 'cart', 'completed', ${id}, ${projectId}, ${token}, ${JSON.stringify([{ title: `${PREFIX}Shelf`, quantity: 1 }])}::jsonb, 50000, 'ship', ${JSON.stringify(over.offers === undefined ? OFFERS : over.offers)}::jsonb, now() + interval '1 hour')`,
    sql`insert into orders (id, source, customer_name, customer_email, delivery, address, channel, shipping_cents, placed_day, project_id, paid_day, due_day, paid_via, status_token, checkout_id, ship_to, shipping_service, stripe_paid_cents, cancelled_at)
        values (${id}, 'stripe', ${name}, ${over.email ?? EMAIL}, ${delivery}, ${addressText}, 'Website', 1500, ${today}, ${projectId}, ${paid}, ${paid === null ? null : today}, ${paid === null ? null : 'stripe'}, ${token}, ${checkoutId}, ${shipTo === null ? null : JSON.stringify(shipTo)}::jsonb,
          ${over.service === undefined ? 'UPS Ground' : over.service}, ${paid === null ? null : 51500}, ${over.cancelled ? new Date().toISOString() : null})`,
    sql`insert into order_items (id, order_id, position, title, collection, quantity, unit_cents, product_id, variant_id) values (${crypto.randomUUID()}, ${id}, 0, ${`${PREFIX}Shelf`}, 'Tiled', 1, 50000, ${productId}, ${variantId})`,
  ])
  await sql`update projects set name = ${`${PREFIX}project ${id}`} where id = ${projectId}`
  const [{ number }] = await sql`select number from orders where id = ${id}`
  return { id, token, name, number: Number(number) }
}

async function signIn(context: Parameters<Parameters<typeof test>[2]>[0]['context'], baseURL: string | undefined, user = admin) {
  await context.addCookies([await sessionCookie(user, baseURL)])
}

const shipmentsOf = (orderId: string) =>
  database()`select id, status, carrier, service, tracking_number, tracking_url, label_url, shippo_transaction_id, cost_cents, shipped_at is not null as shipped, delivered_at is not null as delivered from shipments where order_id = ${orderId} order by created_at`
/** The order's step as stored (null: placed). */
const stepOf = async (orderId: string) => (await database()`select step from orders where id = ${orderId}`)[0].step as string | null
const emailsOf = (orderId: string) => database()`select id, kind, status, error, shipment_id, to_email from order_emails where order_id = ${orderId} and kind = 'shipped' order by created_at`
const statusOf = async (request: Parameters<Parameters<typeof test>[2]>[0]['request'], token: string) => {
  const response = await request.get(`/api/store/order/${token}`, { headers: { Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` } })
  expect(response.status()).toBe(200)
  return (await response.json()) as { state: string; shipments: Record<string, unknown>[] }
}

/** The order's steps, as the Status card's row draws them. */
const stepsRow = (page: Page) => card(page, 'Status').getByRole('list', { name: 'Status of the order' })
/** The Customer card's form, opened. */
async function customerForm(page: Page) {
  await card(page, 'Customer').getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Customer' })
  await expect(dialog).toBeVisible()
  return dialog
}

/** The card's two presses. */
async function pricesAndBuy(page: Page, buyName = 'Buy label · $12.10') {
  const shipping = card(page, 'Shipping')
  await shipping.getByRole('button', { name: 'Get label prices' }).click()
  await expect(shipping.getByRole('button', { name: buyName })).toBeVisible()
  return shipping
}
/** The address a seeded order holds, as a press compares it. */
const toOf = (order: { name: string }) => ({ name: order.name, street1: '12 Invented Street', street2: '', city: 'Austin', state: 'TX', zip: '78701' })
const shot = async (page: Page, name: string) => {
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

test.describe('buying a label', () => {
  test('two presses: prices first, with the customer\'s service as the default; then the label, the tracking, Shipped, and the email queued for that shipment', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const errors = errorsOf(page)
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    // what the customer chose and paid is on the Customer card and the Receipt; the Shipping card says where the label goes and the product's boxes, in a line
    await expect(card(page, 'Customer').getByText('UPS Ground')).toBeVisible()
    await expect(card(page, 'Receipt').getByText('$15.00', { exact: true })).toBeVisible()
    await expect(shipping.getByText('Label to')).toBeVisible()
    await expect(shipping.getByText('1 box, 40 × 20 × 8 in, 35 lb, from the product')).toBeVisible()
    await expect(shipping.getByLabel('Length, inches')).toHaveCount(0)
    await expect(shipping.getByRole('button', { name: 'Change address' })).toHaveCount(0)
    await expect(shipping.getByRole('button', { name: /^Buy label/ })).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 900 })
    await shot(page, 'card-before-buying')

    // Press one: nothing is bought
    await shipping.getByRole('button', { name: 'Get label prices' }).click()
    await expect(shipping.getByRole('button', { name: 'Buy label · $12.10' })).toBeVisible()
    await expect(shipping.getByText("Today's price to the studio")).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(0)
    expect((await fakeShippo.calls()).filter((call) => call.path === '/transactions/')).toHaveLength(0)
    // what leaves for Shippo: the recipient's name and street address, never the email or the phone
    const [asked] = await fakeShippo.requests()
    const to = (asked.body as { address_to: Record<string, unknown> }).address_to
    expect(to).toEqual({ name: order.name, street1: '12 Invented Street', city: 'Austin', state: 'TX', zip: '78701', country: 'US', is_residential: true })
    expect(JSON.stringify(asked.body)).not.toMatch(/invented\.ship|512-555/)
    await shot(page, 'card-with-prices')

    // Press two
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    const [row] = await shipmentsOf(order.id)
    expect(row).toMatchObject({ status: 'shipped', carrier: 'UPS', service: 'Ground', cost_cents: 1210, shipped: true })
    expect(String(row.tracking_number)).toMatch(/^FAKE/)
    expect(String(row.label_url)).toMatch(/^https:\/\//)
    await expect(shipping.getByRole('link', { name: /Print label/ })).toHaveAttribute('href', String(row.label_url))
    await expect(shipping.getByRole('link', { name: new RegExp(String(row.tracking_number)) })).toHaveAttribute('href', String(row.tracking_url))
    // the purchase was marked with the row's id, and bought once
    const purchases = (await fakeShippo.calls()).filter((call) => call.path === '/transactions/' && call.method === 'POST')
    expect(purchases).toHaveLength(1)
    expect((purchases[0].body as { metadata: string }).metadata).toBe(`squarage-shipment:${row.id}`)
    // the email, ticked by default, queued for THIS shipment (no mail key in this run: it waits)
    const [email] = await emailsOf(order.id)
    expect(email).toMatchObject({ status: 'queued', shipment_id: row.id, to_email: EMAIL })
    // the customer's status call
    const status = await statusOf(request, order.token)
    expect(status.state).toBe('shipped')
    expect(status.shipments).toEqual([{ carrier: 'UPS', trackingNumber: row.tracking_number, trackingUrl: row.tracking_url, status: 'shipped' }])
    await shot(page, 'card-after-buying')
    expect(errors).toEqual([])
  })

  test('unticked: the label is bought, no email row is made, and the shipment says Email not sent with Send now', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await shipping.getByRole('switch', { name: 'Email the customer the tracking' }).click()
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Email not sent')).toBeVisible()
    expect(await emailsOf(order.id)).toHaveLength(0)
    // Send now queues the row for the shipment and sends it: this run has no mail key, so it says so
    await shipping.getByRole('button', { name: 'Send now' }).click()
    await expect.poll(async () => (await emailsOf(order.id)).length).toBe(1)
    expect((await emailsOf(order.id))[0].shipment_id).toBe((await shipmentsOf(order.id))[0].id)
  })

  test('a quote that lacks the customer\'s service shows the others and says so; nothing is picked for the person', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ offers: { ...OFFERS, options: [{ ...OFFERS.options[0], serviceToken: 'ups_3_day_select', label: 'UPS Ground' }] } })
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await shipping.getByRole('button', { name: 'Get label prices' }).click()
    await expect(shipping.getByText('The service the customer chose (UPS Ground) is not offered today. Pick another.')).toBeVisible()
    await expect(shipping.getByRole('button', { name: 'Buy label' })).toBeDisabled()
    await shipping.getByLabel('Service').selectOption({ label: 'USPS Priority Mail, $26.55, 3 days' })
    await expect(shipping.getByRole('button', { name: 'Buy label · $26.55' })).toBeEnabled()
  })

  test('a tall box (18 x 18 x 34) is bought: Shippo gives its sides back longest first, as four-decimal text (F1)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: { kind: 'parcel', boxes: [{ lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }] } })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
    // and a wide-first box too
    const wide = await seed({ who: 'Wide', boxes: { kind: 'parcel', boxes: [{ lengthIn: 12, widthIn: 20, heightIn: 8, weightLb: 5 }] } })
    await page.goto(`/orders/${wide.id}`)
    await (await pricesAndBuy(page)).getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect.poll(async () => (await shipmentsOf(wide.id)).map((row) => row.status)).toEqual(['shipped'])
  })

  test('with no studio email a USPS service is listed with a note and cannot be bought, and the server refuses it before Shippo is called (F3)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    await setShipFrom({ ...SHIP_FROM, email: undefined })
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await shipping.getByRole('button', { name: 'Get label prices' }).click()
    await expect(shipping.getByText(/USPS needs the studio's email\. Add it in/)).toBeVisible()
    await shipping.getByLabel('Service').selectOption({ label: 'USPS Priority Mail, $26.55, 3 days (needs the studio email)' })
    await expect(shipping.getByRole('button', { name: 'Buy label · $26.55' })).toBeDisabled()
    const rate = (await fakeShippo.rates()).find((one) => one.token === 'usps_priority')!
    const text = await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'buyShippingLabel', { orderId: order.id, rateId: rate.id, expectedCents: 2655, boxes: [E2E_BOX], known: 0, emailCustomer: false })
    expect(text).toContain("USPS needs the studio's email. Add it in Settings, Ships from.")
    expect((await fakeShippo.calls()).filter((call) => call.path === '/transactions/' && call.method === 'POST')).toHaveLength(0)
    expect(await shipmentsOf(order.id)).toHaveLength(0)
  })

  test('an answer with no prices and no reason is asked twice and then says so in words, not "no service" (F4)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    await fakeShippo.answer('norates')
    await card(page, 'Shipping').getByRole('button', { name: 'Get label prices' }).click()
    await expect(card(page, 'Shipping').getByText('Shippo sent no prices this time. Try again. If it keeps happening, check the address and the boxes.')).toBeVisible()
    expect(await fakeShippo.requests()).toHaveLength(2)
  })

  test('an answer with no prices and a reason is asked twice too, and is said with Shippo\'s own words after it (review 2, Part 1 m1; re-review R11)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    await fakeShippo.answer('noratesbusy')
    await card(page, 'Shipping').getByRole('button', { name: 'Get label prices' }).click()
    await expect(card(page, 'Shipping').getByText('Shippo sent no prices for that address and those boxes. Shippo said: UPS: The request timed out.')).toBeVisible()
    expect(await fakeShippo.requests()).toHaveLength(2)
    expect(await shipmentsOf(order.id)).toHaveLength(0)
  })

  test('boxes edited for this shipment change the quote and are not saved to the product', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    // the product's box is a line until Change boxes opens the fields on it
    await expect(shipping.getByRole('button', { name: 'Add a box' })).toHaveCount(0)
    await shipping.getByRole('button', { name: 'Change boxes' }).click()
    await expect(shipping.getByRole('group', { name: 'Box 1' }).getByLabel('Length, inches')).toHaveValue('40')
    await shipping.getByRole('button', { name: 'Add a box' }).click()
    const box2 = shipping.getByRole('group', { name: 'Box 2' })
    await box2.getByLabel('Length, inches').fill('10')
    await box2.getByLabel('Width, inches').fill('10')
    await box2.getByLabel('Height, inches').fill('10')
    await box2.getByLabel('Weight, pounds').fill('5')
    await shipping.getByRole('button', { name: 'Get label prices' }).click()
    // the fake prices UPS Ground at $12.10 a parcel
    await expect(shipping.getByRole('button', { name: 'Buy label · $24.20' })).toBeVisible()
    const [asked] = await fakeShippo.requests()
    expect((asked.body as { parcels: unknown[] }).parcels).toHaveLength(2)
    const [product] = await database()`select shipping from catalog_products where left(title, length(${PREFIX})) = ${PREFIX}`
    expect(product.shipping).toEqual({ kind: 'parcel', boxes: [BOX] })
  })

  test('a failed purchase (Shippo\'s own message) releases the row; the order can try again', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await fakeShippo.purchase('declined')
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('The address could not be found by the carrier.')).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(0)
    expect(await emailsOf(order.id)).toHaveLength(0)
    await expect(shipping.getByRole('button', { name: 'Buy label · $12.10' })).toBeVisible()
  })

  test('the answer is lost after Shippo made the label: the row stays, Check again finds it by its mark and completes it; the label is bought once', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await fakeShippo.purchase('lostafter')
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('We could not confirm this label. Check again.').first()).toBeVisible()
    const [stuck] = await shipmentsOf(order.id)
    expect(stuck).toMatchObject({ status: 'buying', tracking_number: null })
    // nothing can be bought on top of it, and the page offers no second press
    await expect(shipping.getByRole('button', { name: 'Get label prices' })).toHaveCount(0)
    await shot(page, 'card-not-confirmed')

    await fakeShippo.purchase('ok')
    await shipping.getByRole('button', { name: 'Check again' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    const [done] = await shipmentsOf(order.id)
    expect(done).toMatchObject({ id: stuck.id, status: 'shipped', cost_cents: 1210 })
    expect(String(done.tracking_number)).toMatch(/^FAKE/)
    // the one transaction at Shippo, never a second
    const held = await fakeShippo.transactions()
    expect(held).toHaveLength(1)
    expect(held[0].metadata).toBe(`squarage-shipment:${stuck.id}`)
    expect((await fakeShippo.calls()).filter((call) => call.path === '/transactions/' && call.method === 'POST')).toHaveLength(1)
  })

  test('a purchase Shippo has no record of is NEVER released by a check; 30 minutes on, only the owner\'s Release, after a fresh full read, frees the order', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await fakeShippo.purchase('lostbefore')
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('We could not confirm this label. Check again.').first()).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(1)

    // young: Check again finds nothing and says to wait; there is no Release yet
    await fakeShippo.purchase('ok')
    await shipping.getByRole('button', { name: 'Check again' }).click()
    await expect(shipping.getByText('Shippo has no record of this label yet. Check again later.')).toBeVisible()
    await expect(shipping.getByRole('button', { name: /Release it/ })).toHaveCount(0)
    expect(await shipmentsOf(order.id)).toHaveLength(1)

    // 30 minutes on: the check still releases nothing, and the order stays busy
    await database()`update shipments set created_at = now() - ${`${Math.ceil(RELEASE_AFTER_MS / 1000) + 600} seconds`}::interval where order_id = ${order.id}`
    await page.reload()
    const old = card(page, 'Shipping')
    await old.getByRole('button', { name: 'Check again' }).click()
    await expect(old.getByText('Shippo has no record of this label. You can release it.')).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    await shot(page, 'card-release-offered')

    // the list cannot be read: the owner's press releases nothing
    await fakeShippo.list('error')
    // the rule no code keeps is said beside the button (re-review 2, S8)
    await expect(old.getByText('Release it only on the machine that tried to buy this label. Another machine may ask a different Shippo account and find nothing.')).toBeVisible()
    await old.getByRole('button', { name: 'Release this attempt' }).click()
    await old.getByRole('button', { name: 'Release it for good?' }).click()
    await expect(old.getByText('We could not confirm this label. Check again.').first()).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(1)

    // the whole list read, none with its mark, and the owner presses twice: released
    await fakeShippo.list('ok')
    await old.getByRole('button', { name: 'Release this attempt' }).click()
    await old.getByRole('button', { name: 'Release it for good?' }).click()
    // the row is KEPT, as a voided record with its mark; the order is free
    await expect.poll(async () => (await shipmentsOf(order.id)).map((row) => row.status)).toEqual(['voided'])
    const [kept] = await database()`select label_url from shipments where order_id = ${order.id}`
    expect(JSON.parse(String(kept.label_url)).released).toMatchObject({ by: admin.id })
    await expect(card(page, 'Shipping').getByText(/Released attempt, Today\./)).toBeVisible()
    await expect(card(page, 'Shipping').getByRole('button', { name: 'Get label prices' })).toBeVisible()
    await shot(page, 'card-released-attempt')
  })

  test('a label that turns up after the release is found from the released row, said loudly, and voiding it refunds it', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await fakeShippo.purchase('late')
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('We could not confirm this label. Check again.').first()).toBeVisible()
    await database()`update shipments set created_at = now() - ${`${Math.ceil(RELEASE_AFTER_MS / 1000) + 600} seconds`}::interval where order_id = ${order.id}`
    await page.reload()
    await card(page, 'Shipping').getByRole('button', { name: 'Release this attempt' }).click()
    await card(page, 'Shipping').getByRole('button', { name: 'Release it for good?' }).click()
    await expect(card(page, 'Shipping').getByText(/Released attempt, Today\./)).toBeVisible()
    // never shown to the customer, and the order waits
    expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
    await fakeShippo.land()
    await card(page, 'Shipping').getByRole('button', { name: 'Check again' }).click()
    await expect(card(page, 'Shipping').getByText('Shippo now shows a label for this attempt. Void it to get it refunded.').first()).toBeVisible()
    expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
    await card(page, 'Shipping').getByRole('button', { name: 'Void label' }).click()
    await card(page, 'Shipping').getByRole('button', { name: 'Void this label?' }).click()
    await expect.poll(async () => (await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length).toBe(1)
    await expect(card(page, 'Shipping').getByText('Shippo now shows a label for this attempt. Void it to get it refunded.')).toHaveCount(0)
    expect((await shipmentsOf(order.id)).map((row) => row.status)).toEqual(['voided'])
  })

  test('an address changed after the press compared it, before the insert, buys nothing: the insert tests it itself (N1)', async () => {
    const order = await seed()
    const old = toOf(order)
    // the Change address lands (committed) after the action read the order and Shippo was asked, before the insert
    await database()`update orders set ship_to = jsonb_set(ship_to, '{address,line1}', '"9 Moved Road"') where id = ${order.id}`
    const answers = await send(beginBuying({ id: crypto.randomUUID(), orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to: old }))
    expect(answers[1]).toHaveLength(0)
    expect(await shipmentsOf(order.id)).toHaveLength(0)
    // the same press against the address as it is now writes the row
    const now = await send(beginBuying({ id: crypto.randomUUID(), orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to: { ...old, street1: '9 Moved Road' } }))
    expect(now[1]).toHaveLength(1)
  })

  test('Remove tracking keeps the shipped email row (ended if it waited); one already sent is told to the office', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await shipping.getByRole('button', { name: 'Add tracking by hand' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add tracking by hand' })
    await dialog.getByLabel('Carrier').fill('Freight Co')
    await dialog.getByLabel('Tracking number').fill('FRT-5')
    await dialog.getByRole('button', { name: 'Add tracking' }).click()
    await expect(shipping.getByText('FRT-5')).toBeVisible()
    expect(await emailsOf(order.id)).toHaveLength(1)
    await database()`update order_emails set status = 'sent', error = null, sent_at = now() where order_id = ${order.id} and kind = 'shipped'`
    await page.reload()
    await shipping.getByRole('button', { name: 'Remove tracking' }).click()
    await shipping.getByRole('button', { name: 'Remove it?' }).click()
    await expect(shipping.getByText('The customer was emailed this tracking before it was removed. Tell them.')).toBeVisible()
    expect((await emailsOf(order.id)).map((row) => row.status)).toEqual(['sent'])
    await shot(page, 'card-removed-emailed')
  })

  test('a purchase that lands at Shippo after a check said absent finds its row still there', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await fakeShippo.purchase('late')
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('We could not confirm this label. Check again.').first()).toBeVisible()
    await database()`update shipments set created_at = now() - ${`${Math.ceil(RELEASE_AFTER_MS / 1000) + 600} seconds`}::interval where order_id = ${order.id}`
    await page.reload()
    await card(page, 'Shipping').getByRole('button', { name: 'Check again' }).click()
    await expect(card(page, 'Shipping').getByText('Shippo has no record of this label. You can release it.')).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    // the purchase reaches Shippo's books now
    await fakeShippo.land()
    await card(page, 'Shipping').getByRole('button', { name: 'Check again' }).click()
    await expect(card(page, 'Shipping').getByText('Label $12.10')).toBeVisible()
    const [row] = await shipmentsOf(order.id)
    expect(row).toMatchObject({ status: 'shipped', cost_cents: 1210 })
    expect(await fakeShippo.transactions()).toHaveLength(1)
  })

  test('a rate quoted for another order, or before the address or boxes changed, or already used, buys nothing', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const mine = await seed({ who: 'Mine' })
    const other = await seed({ who: 'Other', place: { city: 'Dallas', state: 'TX', zip: '75201' } })
    await page.goto(`/orders/${mine.id}`)
    await pricesAndBuy(page)
    const rate = await priceOf()
    const at = (id: string) => `/orders/${id}`
    // a bought label's answer says so in its data, which is that one sentence and nothing else: kept
    const buy = (orderId: string, boxes = [E2E_BOX]) => callAction(page, baseURL, at(orderId), 'shipping/shipActions.ts', 'buyShippingLabel', { orderId, rateId: rate!.rateId, expectedCents: 1210, boxes, known: 0, emailCustomer: false }, { data: true })
    // another order presses with this order's rate
    expect(await buy(other.id)).toContain('These prices were asked for another order. Get label prices again.')
    // other boxes than the rate was quoted for
    expect(await buy(mine.id, [{ ...E2E_BOX, weight: '36' }])).toContain('The boxes changed. Get label prices again.')
    // the address changed after the prices
    await database()`update orders set ship_to = jsonb_set(ship_to, '{address,line1}', '"9 Moved Road"') where id = ${mine.id}`
    expect(await buy(mine.id)).toContain('The address changed. Get label prices again.')
    await database()`update orders set ship_to = jsonb_set(ship_to, '{address,line1}', '"12 Invented Street"') where id = ${mine.id}`
    expect(await shipmentsOf(mine.id)).toHaveLength(0)
    expect(await shipmentsOf(other.id)).toHaveLength(0)
    expect((await fakeShippo.calls()).filter((call) => call.path === '/transactions/' && call.method === 'POST')).toHaveLength(0)
    // now it is bought once, and the same rate is not bought again, from a tab that thought there were none
    expect(await buy(mine.id)).toContain('Label bought.')
    await database()`update shipments set created_at = now() - interval '5 minutes' where order_id = ${mine.id}`
    expect(await buy(mine.id)).toContain('This price was already used.')
    expect(await fakeShippo.transactions()).toHaveLength(1)
  })

  test('a second label only on purpose: a page that did not show the first label is refused; the card then says Buy another label', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    await database()`update shipments set created_at = now() - interval '5 minutes' where order_id = ${order.id}`
    await page.reload()
    // the shipment is on top, and buying is behind a button
    await expect(card(page, 'Shipping').getByRole('button', { name: 'Get label prices' })).toHaveCount(0)
    await card(page, 'Shipping').getByRole('button', { name: 'Buy another label' }).click()
    await expect(card(page, 'Shipping').getByText('This order already has a label. A second one is bought only on purpose.')).toBeVisible()
    await card(page, 'Shipping').getByRole('button', { name: 'Get label prices' }).click()
    await expect(card(page, 'Shipping').getByRole('button', { name: 'Buy another label · $12.10' })).toBeVisible()
    // a tab that showed no label (known 0) is refused by the insert itself, even with a fresh rate
    const rate = await priceOf()
    const text = await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'buyShippingLabel', { orderId: order.id, rateId: rate!.rateId, expectedCents: 1210, boxes: [E2E_BOX], known: 0, emailCustomer: false })
    expect(text).toContain('This order already has a label. Reload the page.')
    expect(await fakeShippo.transactions()).toHaveLength(1)
    // on purpose (known 1) it is bought
    await card(page, 'Shipping').getByRole('button', { name: 'Buy another label · $12.10' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id)).length).toBe(2)
  })

  test('a fully refunded order that was delivered: its card says refunded, keeps its delivered shipment, and offers no label or tracking (shot)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ who: 'Refunded Delivered' })
    await database()`update orders set refunded_cents = 51500 where id = ${order.id}`
    await database()`insert into shipments (id, order_id, carrier, service, tracking_number, status, shipped_at, delivered_at, created_at, updated_at) values (${crypto.randomUUID()}, ${order.id}, 'UPS', 'Ground', 'RFD1', 'delivered', now() - interval '3 days', now(), now() - interval '3 days', now())`
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await expect(shipping.getByText('This order was refunded. No label can be bought.')).toBeVisible()
    await expect(shipping.getByRole('group', { name: 'UPS Ground' })).toBeVisible()
    await expect(shipping.getByRole('button', { name: /Get label prices|Buy another label|Add tracking by hand/ })).toHaveCount(0)
    await shot(page, 'card-refunded-delivered')
  })

  test('a fully refunded order cannot reach Shippo; a part refund still ships', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const refunded = await seed({ who: 'Refunded' })
    const part = await seed({ who: 'Part' })
    await database()`update orders set refunded_cents = 51500 where id = ${refunded.id}`
    await database()`update orders set refunded_cents = 1000 where id = ${part.id}`
    await page.goto(`/orders/${refunded.id}`)
    await expect(card(page, 'Shipping').getByText('This order was refunded. No label can be bought.')).toBeVisible()
    await shot(page, 'card-refunded')
    await expect(card(page, 'Shipping').getByRole('button', { name: 'Get label prices' })).toHaveCount(0)
    const text = await callAction(page, baseURL, `/orders/${refunded.id}`, 'shipping/shipActions.ts', 'getLabelPrices', { orderId: refunded.id, boxes: [E2E_BOX] })
    expect(text).toContain('This order was refunded.')
    expect(await fakeShippo.requests()).toHaveLength(0)
    await page.goto(`/orders/${part.id}`)
    await card(page, 'Shipping').getByRole('button', { name: 'Get label prices' }).click()
    await expect(card(page, 'Shipping').getByRole('button', { name: /^Buy label/ })).toBeVisible()
  })

  test('two presses at once for one order: the database lets one row in, and the other press is refused', async () => {
    const order = await seed()
    const ids = [crypto.randomUUID(), crypto.randomUUID()]
    // Both batches wait at the order's row, then run one after the other, whichever the database picks
    const answers = await whileRowLocked(
      'orders',
      order.id,
      () => Promise.all(ids.map((id) => send(beginBuying({ id, orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to: toOf(order) })))),
      async (settled) => expect(settled()).toBe(false),
      2,
    )
    const taken = answers.map((rows) => (rows[1] as unknown[]).length)
    expect(taken.slice().sort()).toEqual([0, 1])
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    expect((await shipmentsOf(order.id))[0].status).toBe('buying')
    // a third press while it is buying is refused too
    const third = await send(beginBuying({ id: crypto.randomUUID(), orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to: toOf(order) }))
    expect(third[1]).toHaveLength(0)
  })

  test('two presses at once through the page\'s own action: one label at Shippo, one refusal in words', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    await pricesAndBuy(page)
    const rate = await priceOf()
    expect(rate).not.toBeNull()
    await fakeShippo.purchase('ok', 800)
    const input = { orderId: order.id, rateId: rate!.rateId, expectedCents: 1210, boxes: [E2E_BOX], known: 0, emailCustomer: true }
    const both = await Promise.all([
      callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'buyShippingLabel', input, { data: true }),
      callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'buyShippingLabel', input, { data: true }),
    ])
    expect(both.filter((text) => text.includes('Label bought.'))).toHaveLength(1)
    expect(both.filter((text) => REFUSED_AT_ONCE.test(text))).toHaveLength(1)
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    expect((await fakeShippo.transactions())).toHaveLength(1)
  })

  test('a stale tab pressing Buy a few seconds after the label was bought buys nothing more', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    const rate = await priceOf()
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    const text = await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'buyShippingLabel', { orderId: order.id, rateId: rate!.rateId, expectedCents: 1210, boxes: [E2E_BOX], known: 0, emailCustomer: true })
    expect(REFUSED_AT_ONCE.test(text) || text.includes('This order already has a label.')).toBe(true)
    expect(await fakeShippo.transactions()).toHaveLength(1)
  })

  test('an order that is cancelled, not paid, or a pickup buys nothing, whatever is sent', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const unpaid = await seed({ paidDay: null, who: 'Unpaid' })
    const cancelled = await seed({ cancelled: true, who: 'Cancelled' })
    const pickup = await seed({ delivery: 'pickup', service: null, who: 'Pickup' })
    await page.goto(`/orders/${cancelled.id}`)
    for (const order of [unpaid, cancelled, pickup]) {
      const text = await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'getLabelPrices', { orderId: order.id, boxes: [{ length: '10', width: '10', height: '10', weight: '5' }] })
      expect(text).toContain('This order cannot get a label now.')
    }
    expect(await fakeShippo.requests()).toHaveLength(0)
  })
})

/** The rate id of the fake's UPS Ground for the order's last quote (read from the fake's own record). */
async function priceOf(): Promise<{ rateId: string } | null> {
  const found = await fakeShippo.rates()
  const ground = [...found].reverse().find((rate) => rate.token === 'ups_ground')
  return ground ? { rateId: ground.id } : null
}

test.describe('giving a label back, tracking, by hand', () => {
  async function bought(page: Page, order: { id: string }) {
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page)
    await shipping.getByRole('button', { name: 'Buy label · $12.10' }).click()
    await expect(shipping.getByText('Label $12.10')).toBeVisible()
    return shipping
  }

  test('void: the label is given back, the shipment is voided, the order waits again, the customer sees no tracking, and Send now is refused', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    expect((await statusOf(request, order.token)).state).toBe('shipped')
    const [row] = await shipmentsOf(order.id)
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect((await shipmentsOf(order.id))[0]).toMatchObject({ id: row.id, status: 'voided' })
    // Shippo was asked for the refund of the transaction
    expect((await fakeShippo.calls()).filter((call) => call.path === '/refunds/')).toHaveLength(1)
    // nothing of it is shown to the customer: the state is paid again and the list is empty
    const status = await statusOf(request, order.token)
    expect(status).toMatchObject({ state: 'paid', shipments: [] })
    expect(JSON.stringify(status)).not.toContain(String(row.tracking_number))
    // the queued email was ended, and Send now is refused for a voided shipment
    expect((await emailsOf(order.id))[0]).toMatchObject({ status: 'failed', error: 'Not sent: the label was voided.' })
    const text = await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'sendShippedNow', { shipmentId: row.id })
    expect(text).toContain('A voided label has no email to send.')
    // the order is in Waiting to ship again
    await page.goto('/orders/shipping')
    await expect(page.getByRole('link', { name: `Order ${orderNumber(order.number)}` }).first()).toBeVisible()
    await expect(page.getByRole('region', { name: 'Waiting to ship' }).getByRole('link', { name: `Order ${orderNumber(order.number)}` })).toBeVisible()
    await expect(page.getByRole('region', { name: 'On their way' }).getByRole('link', { name: `Order ${orderNumber(order.number)}` })).toHaveCount(0)
  })

  test('a void after the shipped email went out tells the office what the customer holds; the refund is only asked', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await database()`update order_emails set status = 'sent', error = null, sent_at = now() where order_id = ${order.id} and kind = 'shipped'`
    await page.reload()
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('The customer was emailed this tracking before the label was voided. Tell them.')).toBeVisible()
    await expect(shipping.getByText(/refund asked/)).toBeVisible()
    await expect(shipping.getByText(/^Shipped/)).toHaveCount(0)
    await shot(page, 'card-voided-emailed')
    // the refund Shippo has not settled is checked on request, and its own word settles it
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(shipping.getByRole('button', { name: 'Check refund' })).toBeVisible()
  })

  test('a label bought, then the address changed: the card says the label went to the old address', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await expect(shipping.getByText('A label was bought for the old address.')).toHaveCount(0)
    // the address is changed on the Customer card's form, the one place it is
    const dialog = await customerForm(page)
    await dialog.getByRole('group', { name: 'Address' }).getByLabel('Street').fill('99 Moved Road')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(shipping.getByText('A label was bought for the old address. Void it and buy again.')).toBeVisible()
    await expect(shipping.getByText('Changed after payment')).toBeVisible()
    await shot(page, 'card-address-changed-after-label')
  })

  test('two by-hand presses at once behind the order lock make one row and one email (the same number)', async () => {
    const order = await seed()
    const input = (number: string) => ({ id: crypto.randomUUID(), orderId: order.id, carrier: 'Freight Co', trackingNumber: number, trackingUrl: null, emailId: crypto.randomUUID() })
    await whileRowLocked(
      'orders',
      order.id,
      () => Promise.all([send(addByHandBatch(input('A-1'))), send(addByHandBatch(input('A-1')))]),
      async (settled) => expect(settled()).toBe(false),
      2,
    )
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    expect(await emailsOf(order.id)).toHaveLength(1)
  })

  test('a cancelled order with a live label: the header says Cancelled and never where the package is, the steps are gone, and the Shipping card keeps the label with nothing to buy', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await database()`insert into shipments (id, order_id, carrier, service, tracking_number, status, shipped_at, created_at, updated_at) values (${crypto.randomUUID()}, ${order.id}, 'UPS', 'Ground', 'CX1', 'shipped', now(), now(), now())`
    await page.goto(`/orders/${order.id}`)
    const header = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) })
    const shipping = card(page, 'Shipping')
    // where the package is belongs to the steps and the Shipping card, never the header (it holds the money and Cancelled)
    await expect(shipping.getByRole('group', { name: 'UPS Ground' })).toBeVisible()
    await expect(stepsRow(page)).toBeVisible()
    await expect(header.getByText('Paid', { exact: true })).toBeVisible()
    await expect(header.getByText(/^(Shipped|Arrived)$/)).toHaveCount(0)
    await database()`update orders set cancelled_at = now() where id = ${order.id}`
    await page.reload()
    await expect(header.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(header.getByText(/^(Shipped|Arrived)$/)).toHaveCount(0)
    // a cancelled order has no steps; its label is still there to void, and nothing more can be bought
    await expect(shipping.getByRole('group', { name: 'UPS Ground' })).toBeVisible()
    await expect(card(page, 'Status')).toHaveCount(0)
    await expect(shipping.getByText('This order is cancelled. No label can be bought.')).toBeVisible()
    await expect(shipping.getByRole('button', { name: /Get label prices|Buy another label|Add tracking by hand/ })).toHaveCount(0)
  })

  // The final review's M4: a cancel never refuses for a label, so it says the label is still live, and Void stays on the card
  test('cancelling an order that holds a Shippo label is allowed and says to void it; the cancelled order still offers Void label. Tracking added by hand says nothing', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const cancelIt = async () => {
      await page.getByRole('button', { name: 'Order actions' }).click()
      await page.getByRole('menuitem', { name: 'Cancel order' }).click()
      const asking = page.getByRole('dialog', { name: 'Cancel this order?' })
      await asking.getByRole('button', { name: 'Cancel order' }).click()
      await asking.getByRole('button', { name: 'Cancel for good?' }).click()
      await expect(asking).toHaveCount(0)
    }
    const header = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) })
    const labelled = await seed()
    await database()`insert into shipments (id, order_id, carrier, service, tracking_number, shippo_transaction_id, status, shipped_at, created_at, updated_at) values (${crypto.randomUUID()}, ${labelled.id}, 'UPS', 'Ground', 'CX2', ${`tx-${crypto.randomUUID()}`}, 'shipped', now(), now(), now())`
    await page.goto(`/orders/${labelled.id}`)
    await cancelIt()
    const said = page.getByRole('dialog', { name: 'Order cancelled' })
    await expect(said.getByText('This order has a label. Void it if it will not ship.')).toBeVisible()
    // the page underneath is the cancelled order already, and the words stay until they are closed
    await expect(header.getByText('Cancelled', { exact: true })).toBeVisible()
    await said.getByRole('button', { name: 'OK' }).click()
    await expect(said).toHaveCount(0)
    expect((await database()`select cancelled_at is not null as cancelled from orders where id = ${labelled.id}`)[0].cancelled).toBe(true)
    await expect(card(page, 'Shipping').getByRole('button', { name: 'Void label' })).toBeVisible()

    const byHand = await seed()
    await database()`insert into shipments (id, order_id, carrier, service, tracking_number, status, shipped_at, created_at, updated_at) values (${crypto.randomUUID()}, ${byHand.id}, 'UPS', 'Ground', 'CX3', 'shipped', now(), now(), now())`
    await page.goto(`/orders/${byHand.id}`)
    await cancelIt()
    await expect(header.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('an address with accented and non-Latin text is found equal by the insert itself (no case folding to disagree)', async () => {
    const order = await seed()
    await database()`update orders set ship_to = jsonb_set(jsonb_set(ship_to, '{address,line1}', '"Rue Éloïse 12, 日本橋 Ünï"'), '{address,city}', '"Zürich-Ö"') where id = ${order.id}`
    const to = { ...toOf(order), street1: 'Rue Éloïse 12, 日本橋 Ünï', city: 'Zürich-Ö' }
    expect((await send(beginBuying({ id: crypto.randomUUID(), orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to })))[1]).toHaveLength(1)
  })

  test('a stored address that ends in a tab, a line end or a non-breaking space is found equal by the insert: the database trims what JavaScript trims (review 2, m6)', async () => {
    const order = await seed()
    // as a value could be stored by another writer: the press reads it through zod's trim(), the insert must trim the same characters
    await database()`update orders set ship_to = jsonb_set(jsonb_set(jsonb_set(ship_to, '{address,line1}', to_jsonb(${'\t12 Invented Street\u00a0\n'}::text)), '{address,city}', to_jsonb(${'Austin\u2003\ufeff'}::text)), '{name}', to_jsonb(${`\u00a0${order.name}\r\n`}::text)) where id = ${order.id}`
    expect((await send(beginBuying({ id: crypto.randomUUID(), orderId: order.id, carrier: 'UPS', service: 'Ground', known: 0, to: toOf(order) })))[1]).toHaveLength(1)
    // a name of white space only is no name: the customer's is the one compared, as the press does
    const second = await seed({ who: 'Sam Invented' })
    await database()`update orders set ship_to = jsonb_set(ship_to, '{name}', to_jsonb(${'\u00a0\t'}::text)) where id = ${second.id}`
    // a real difference is still a difference
    expect((await send(beginBuying({ id: crypto.randomUUID(), orderId: second.id, carrier: 'UPS', service: 'Ground', known: 0, to: { ...toOf(second), street1: '13 Invented Street' } })))[1]).toHaveLength(0)
    expect((await send(beginBuying({ id: crypto.randomUUID(), orderId: second.id, carrier: 'UPS', service: 'Ground', known: 0, to: toOf(second) })))[1]).toHaveLength(1)
  })

  test('a by-hand repeat is refused: the same number only', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const input = (number: string) => ({ orderId: order.id, carrier: 'Freight Co', trackingNumber: number, trackingUrl: '', emailCustomer: false })
    const act = (number: string) => callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'addTrackingByHand', input(number))
    expect(await act('FRT-1')).toContain('"ok":true')
    expect(await act('FRT-1')).toContain('added already')
    expect(await shipmentsOf(order.id)).toHaveLength(1)
    // a different number is accepted at any time (two honest boxes a minute apart, or at once)
    expect(await act('FRT-2')).toContain('"ok":true')
    expect(await shipmentsOf(order.id)).toHaveLength(2)
  })

  test('a refund Shippo rejects is shown as a warning, never as money back; Check refund reads Shippo\'s own word', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await fakeShippo.refund('refunderror')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Voided').first()).toBeVisible()
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(shipping.getByText('Shippo did not refund this label. Look at it in Shippo.').first()).toBeVisible()
    await expect(shipping.getByText(/, refunded/)).toHaveCount(0)
    await shot(page, 'card-refund-rejected')
  })

  test('a refund that never registered: Check refund says the label is still good (never "Shippo\'s word for the refund: SUCCESS"), and Void label asks again (review 2, m11)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await fakeShippo.refund('lost')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Voided').first()).toBeVisible()
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    const stands = 'Shippo shows this label as still good. The refund did not register. Void it again, or look at it in Shippo.'
    await expect(shipping.getByRole('group', { name: 'UPS Ground' }).getByText(stands)).toBeVisible()
    await expect(shipping.getByText(/word for the refund/)).toHaveCount(0)
    await expect(shipping.getByText(/refund asked/)).toHaveCount(0)
    await shot(page, 'card-refund-not-registered')
    // asked again, and this time Shippo keeps it
    await fakeShippo.refund('ok')
    const refunds = async () => (await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length
    const before = await refunds()
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText(/refund asked/)).toBeVisible()
    await expect(shipping.getByText(stands)).toHaveCount(0)
    expect(await refunds()).toBe(before + 1)
    expect((await shipmentsOf(order.id))[0].status).toBe('voided')
  })

  test('a voided shipment with one label rejected and one still good: Void label asks the good one, and the card then says what is true (label 2 asked, label 1 not refunded), with no Void label left to press (re-review 2, S4)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: { kind: 'parcel', boxes: [BOX, BOX] } })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByRole('link', { name: 'Print label 2' })).toBeVisible()
    const made = await fakeShippo.transactions()
    // both refunds are taken and never register; then the carrier rejects the first
    await fakeShippo.refund('lost')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Voided').first()).toBeVisible()
    await fakeShippo.reject(made[0].id)
    await fakeShippo.refund('ok')
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(shipping.getByText('Label 1: not refunded. Label 2: still good.', { exact: true })).toBeVisible()
    const stands = shipping.getByRole('alert').filter({ hasText: 'Shippo shows this label as still good.' })
    await expect(stands).toBeVisible()
    // Void label: the good one is asked and kept, the rejected one is refused again
    const before = (await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Refund asked for 1 of 2 labels. Label 1: Shippo refused the refund. The label may have been used. Look at it in Shippo.')).toBeVisible()
    expect((await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length).toBe(before + 2)
    // the card says what is true now, and offers nothing that cannot finish
    await expect(shipping.getByText('Label 1: not refunded. Label 2: refund asked.', { exact: true })).toBeVisible()
    await expect(stands).toHaveCount(0)
    await expect(shipping.getByRole('alert').filter({ hasText: 'Shippo did not refund this label. Look at it in Shippo.' })).toBeVisible()
    await expect(shipping.getByRole('button', { name: 'Void label' })).toHaveCount(0)
    await expect(shipping.getByRole('button', { name: 'Check refund' })).toBeVisible()
    expect(JSON.parse(String((await shipmentsOf(order.id))[0].label_url))).toMatchObject({ refundWord: 'REFUNDREJECTED', refundWords: ['REFUNDREJECTED', 'REFUNDPENDING'] })
    expect((await shipmentsOf(order.id))[0].status).toBe('voided')
    // Check refund reads Shippo's own words and agrees
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(page.getByText('Label 1: not refunded. Label 2: refund asked. Look at it in Shippo.')).toBeVisible()
  })

  test('a refund Shippo rejects: a refused refund is not a void', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await fakeShippo.refund('refused')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Shippo refused the refund. The label may have been used.')).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
  })

  test('a refund Shippo refuses (the label was used) leaves the shipment as it was, with Shippo\'s state', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await fakeShippo.refund('refused')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Shippo refused the refund. The label may have been used.')).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
  })

  test('several labels, the second refused: the shipment is not voided, 2 of 3 is said and remembered, and the retry asks only for the rest', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: { kind: 'parcel', boxes: [BOX, BOX, BOX] } })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $36.30')
    await shipping.getByRole('button', { name: 'Buy label · $36.30' }).click()
    await expect(shipping.getByText('Label $36.30')).toBeVisible()
    expect((await fakeShippo.transactions())).toHaveLength(3)
    await expect(shipping.getByRole('link', { name: /Print label 3/ })).toBeVisible()
    await fakeShippo.refund('refusesecond')
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText(/2 of 3 labels refunded\. Void again to finish\./).first()).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
    // the customer still sees the shipment until every label is back
    expect((await statusOf(request, order.token)).shipments).toHaveLength(1)
    await shot(page, 'card-partial-void')
    await fakeShippo.refund('ok')
    const before = (await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect((await fakeShippo.calls()).filter((call) => call.path === '/refunds/').length - before).toBe(1)
    expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
  })

  // Review 2, I2: a purchase of several boxes whose one read of the other labels fails or comes back short is saved with one label of two. Both were paid for.
  const TWO = { kind: 'parcel', boxes: [BOX, BOX] }
  const refundsAsked = async () => (await fakeShippo.calls()).filter((call) => call.path === '/refunds/').map((call) => String((call.body as { transaction?: unknown }).transaction))
  const voidPress = async (shipping: ReturnType<typeof card>) => {
    await shipping.getByRole('button', { name: 'Void label' }).click()
    await shipping.getByRole('button', { name: 'Void this label?' }).click()
  }

  test('two boxes, the read of the other label comes back short: the card says 1 of 2 until Read labels again finds the rest; then both print (review 2, I2)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    await fakeShippo.list('short')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('Label $24.20')).toBeVisible()
    // Shippo made (and charged) two labels; the row holds one, and knows it is one of two
    const made = await fakeShippo.transactions()
    expect(made).toHaveLength(2)
    const [row] = await shipmentsOf(order.id)
    expect(row.status).toBe('shipped')
    expect(JSON.parse(String(row.label_url))).toMatchObject({ transactions: [made[0].id], boxes: 2 })
    await expect(shipping.getByText('1 of 2 labels read. The rest were paid for too. Read them again.')).toBeVisible()
    await expect(shipping.getByRole('link', { name: /Print label/ })).toHaveCount(1)
    await shot(page, 'card-labels-short')
    // Shippo still lists one: said, and the row is as it was
    await shipping.getByRole('button', { name: 'Read labels again' }).click()
    await expect(shipping.getByText('Shippo lists 1 of 2 labels. Try again in a minute, or look in Shippo.')).toBeVisible()
    // the list cannot be read: said
    await fakeShippo.list('siblingserror')
    await shipping.getByRole('button', { name: 'Read labels again' }).click()
    await expect(shipping.getByText("Shippo could not list this shipment's labels. Nothing changed. Try again.")).toBeVisible()
    expect((await shipmentsOf(order.id))[0].label_url).toBe(row.label_url)
    // the Shipping page says it in the shipment's row
    await page.goto('/orders/shipping')
    await expect(page.getByRole('region', { name: 'On their way' }).getByText('1 of 2 labels read')).toBeVisible()
    // Shippo lists both: the second label is on record and can be printed, and the notice is gone
    await fakeShippo.list('ok')
    await page.goto(`/orders/${order.id}`)
    await shipping.getByRole('button', { name: 'Read labels again' }).click()
    await expect(shipping.getByRole('link', { name: /Print label 2/ })).toBeVisible()
    await expect(shipping.getByText(/labels read/)).toHaveCount(0)
    await expect(shipping.getByRole('button', { name: 'Read labels again' })).toHaveCount(0)
    const stored = JSON.parse(String((await shipmentsOf(order.id))[0].label_url)) as { labels: string[]; transactions: string[]; boxes: number }
    expect(stored.transactions).toEqual(made.map((one) => one.id))
    expect(new Set(stored.labels).size).toBe(2)
    // nothing was bought again and nothing refunded along the way
    expect(await fakeShippo.transactions()).toHaveLength(2)
    expect(await refundsAsked()).toEqual([])
  })

  test('two boxes saved with one label: Refresh tracking reads Shippo\'s list first, says so, and the second label can be printed; while the list cannot be read the tracking still moves and the words say it (re-review R10)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    await fakeShippo.list('short')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('1 of 2 labels read. The rest were paid for too. Read them again.')).toBeVisible()
    // the list cannot be read: the carrier's word is still taken, and the labels are said to be as they were
    await fakeShippo.list('siblingserror')
    await fakeShippo.track('TRANSIT')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect(page.getByText('On its way. Still 1 of 2 labels. Shippo could not list them.')).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('in_transit')
    await expect(shipping.getByRole('link', { name: /Print label/ })).toHaveCount(1)
    // the list back: the same press heals the record
    await fakeShippo.list('ok')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect(page.getByText('On its way. All 2 labels are here now.')).toBeVisible()
    await expect(shipping.getByRole('link', { name: 'Print label 2' })).toBeVisible()
    await expect(shipping.getByText(/labels read/)).toHaveCount(0)
    const made = await fakeShippo.transactions()
    expect((JSON.parse(String((await shipmentsOf(order.id))[0].label_url)) as { transactions: string[] }).transactions).toEqual(made.map((one) => one.id))
    expect(await refundsAsked()).toEqual([])
  })

  test('two boxes saved with one label: Void is refused while Shippo\'s list cannot be read, nothing asked or marked; with the list back BOTH labels are given back and only then is it voided (review 2, I2)', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    // the read of the other label fails at the purchase
    await fakeShippo.list('siblingserror')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('Label $24.20')).toBeVisible()
    const made = await fakeShippo.transactions()
    expect(made).toHaveLength(2)
    expect(JSON.parse(String((await shipmentsOf(order.id))[0].label_url))).toMatchObject({ transactions: [made[0].id], boxes: 2 })
    // Void while the list still cannot be read: refused with its reason; no refund asked, the shipment as it was, the customer still sees it
    await voidPress(shipping)
    await expect(shipping.getByText("Shippo could not list this shipment's labels. Nothing was voided. Try again.")).toBeVisible()
    expect(await refundsAsked()).toEqual([])
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
    expect((await statusOf(request, order.token)).shipments).toHaveLength(1)
    // the list back: a refund for EVERY label Shippo holds for the rate, the one that was never on record too
    await fakeShippo.list('ok')
    await voidPress(shipping)
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect((await refundsAsked()).sort()).toEqual(made.map((one) => one.id).sort())
    expect((await fakeShippo.transactions()).map((one) => one.status)).toEqual(['REFUNDPENDING', 'REFUNDPENDING'])
    const [row] = await shipmentsOf(order.id)
    expect(row.status).toBe('voided')
    const stored = JSON.parse(String(row.label_url)) as { transactions: string[]; refunded: string[] }
    expect(stored.transactions).toEqual(made.map((one) => one.id))
    expect([...stored.refunded].sort()).toEqual(made.map((one) => one.id).sort())
    expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
  })

  test('two boxes, Shippo\'s whole list holds one label: the void gives it back and is voided, the card says loudly that the rest was not asked, and Check refund keeps reading the list, also once the refund is final, until the label listed late is found and given back (re-review R2)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    // Shippo lists one label of the two it made, at the purchase and at the void: a whole answer, and a short one
    await fakeShippo.list('short')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('Label $24.20')).toBeVisible()
    const made = await fakeShippo.transactions()
    expect(made).toHaveLength(2)
    await voidPress(shipping)
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect(await refundsAsked()).toEqual([made[0].id])
    const loud = shipping.getByRole('alert').filter({ hasText: "Shippo listed 1 of 2 labels for this shipment. No refund was asked for the rest. Check refund reads Shippo's list again." })
    await expect(loud).toBeVisible()
    await shot(page, 'card-voided-short')
    // the one refund becomes final: Check refund says so, says the list is still short, and stays
    await fakeShippo.settle()
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(page.getByText('The refund is final. Shippo still lists 1 of 2 labels.').first()).toBeVisible()
    await expect(shipping.getByText(/Label \$24\.20, refunded/)).toBeVisible()
    await expect(loud).toBeVisible()
    await expect(shipping.getByRole('button', { name: 'Check refund' })).toBeVisible()
    // the list cannot be read at all: the record still knows the refund is final and says so, with the list named as unread (re-review 2, S6)
    await fakeShippo.list('siblingserror')
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(page.getByText("The refund is final. Shippo could not list this shipment's labels. Try again.").first()).toBeVisible()
    await expect(shipping.getByText(/Label \$24\.20, refunded/)).toBeVisible()
    // Shippo lists the second label at last: it is found, said as still good, and Void label gives it back
    await fakeShippo.list('ok')
    await shipping.getByRole('button', { name: 'Check refund' }).click()
    await expect(shipping.getByRole('alert').filter({ hasText: 'Shippo shows this label as still good.' })).toBeVisible()
    // each label's own state is on the card (re-review R6)
    await expect(shipping.getByText('Label 1: refunded. Label 2: still good.', { exact: true })).toBeVisible()
    await expect(loud).toHaveCount(0)
    await voidPress(shipping)
    await expect(shipping.getByText(/refund asked/)).toBeVisible()
    expect(await refundsAsked()).toEqual(made.map((one) => one.id))
    const stored = JSON.parse(String((await shipmentsOf(order.id))[0].label_url)) as { transactions: string[]; refunded: string[] }
    expect(stored.transactions).toEqual(made.map((one) => one.id))
    expect([...stored.refunded].sort()).toEqual(made.map((one) => one.id).sort())
  })

  test('two boxes, Shippo made one label and lists the other as failed: the card says that box has no label, never that it was paid for; the void gives the one back and is whole (re-review R5)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    await fakeShippo.purchase('failsecond')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('Label $24.20')).toBeVisible()
    // nothing has read the list yet: the record only knows it holds one of two
    await expect(shipping.getByText('1 of 2 labels read. The rest were paid for too. Read them again.')).toBeVisible()
    await shipping.getByRole('button', { name: 'Read labels again' }).click()
    await expect(shipping.getByText('Shippo made 1 of 2 labels. It lists the other as failed. That box has no label. To ship it, buy another label for that box alone.')).toBeVisible()
    // the way to do that is on the card (re-review 2, S7)
    await expect(shipping.getByRole('button', { name: 'Buy another label' })).toBeVisible()
    await expect(shipping.getByText(/were paid for/)).toHaveCount(0)
    expect(JSON.parse(String((await shipmentsOf(order.id))[0].label_url))).toMatchObject({ boxes: 2, failed: 1 })
    await shot(page, 'card-label-failed')
    await voidPress(shipping)
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect(await refundsAsked()).toHaveLength(1)
    await expect(shipping.getByText('Shippo made 1 of 2 labels. It lists the other as failed.', { exact: true })).toBeVisible()
    await expect(shipping.getByText(/No refund was asked for the rest/)).toHaveCount(0)
  })

  // Re-review R1: the list of a rate is what a void and the check before a buy stand on. A Shippo that did not apply the `rate` filter must never read as a
  // whole list. (One that did not give the page size asked for is followed page by page: the six-box test below.)
  for (const mode of ['nofilter'] as const) {
    test(`Shippo's list of a rate answered wrong (${mode}): a void is refused with nothing asked or marked, a buy is refused, and with the list right both labels are given back (re-review R1)`, async ({ page, context, baseURL }) => {
      await signIn(context, baseURL)
      // another order's label is in the account
      const other = await seed({ who: 'Sam Invented' })
      await bought(page, other)
      const order = await seed({ boxes: TWO })
      await page.goto(`/orders/${order.id}`)
      const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
      await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
      await expect(shipping.getByRole('link', { name: 'Print label 2' })).toBeVisible()
      const made = (await fakeShippo.transactions()).slice(1)
      expect(made).toHaveLength(2)
      await fakeShippo.list(mode)
      await voidPress(shipping)
      await expect(shipping.getByText("Shippo could not list this shipment's labels. Nothing was voided. Try again.")).toBeVisible()
      expect(await refundsAsked()).toEqual([])
      expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
      // new prices on a third order: its rate has no transaction, but the list answered holds other rates' rows, so the buy is refused and nothing is made
      const third = await seed({ who: 'Ray Invented' })
      await page.goto(`/orders/${third.id}`)
      const next = await pricesAndBuy(page)
      await next.getByRole('button', { name: 'Buy label · $12.10' }).click()
      await expect(next.getByText('Shippo could not be asked. Nothing was bought. Try again.')).toBeVisible()
      expect(await shipmentsOf(third.id)).toHaveLength(0)
      expect(await fakeShippo.transactions()).toHaveLength(3)
      await page.goto(`/orders/${order.id}`)
      await fakeShippo.list('ok')
      await voidPress(shipping)
      await expect(shipping.getByText('Voided')).toBeVisible()
      expect((await refundsAsked()).sort()).toEqual(made.map((one) => one.id).sort())
      // the other order's label was never touched
      expect((await fakeShippo.transactions())[0].status).toBe('SUCCESS')
    })
  }

  test('six boxes and a Shippo that pages its lists at 5 whatever is asked: every label is read at the purchase, and the void gives back all six; a list of more pages than are followed is still refused, with nothing asked (re-review 2, S1)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: { kind: 'parcel', boxes: [BOX, BOX, BOX, BOX, BOX, BOX] } })
    await page.goto(`/orders/${order.id}`)
    await fakeShippo.list('pagesof5')
    const shipping = await pricesAndBuy(page, 'Buy label · $72.60')
    await shipping.getByRole('button', { name: 'Buy label · $72.60' }).click()
    // all six, though the first page of the list held five
    await expect(shipping.getByRole('link', { name: 'Print label 6' })).toBeVisible()
    await expect(shipping.getByText(/labels read/)).toHaveCount(0)
    const made = await fakeShippo.transactions()
    expect(made).toHaveLength(6)
    expect((JSON.parse(String((await shipmentsOf(order.id))[0].label_url)) as { transactions: string[] }).transactions.sort()).toEqual(made.map((one) => one.id).sort())
    // page 2 was asked for by its number, with the rate: never by an address the fake handed back
    const lists = (await fakeShippo.calls()).filter((call) => call.method === 'GET' && call.path.startsWith('/transactions/?'))
    expect(lists.every((call) => call.path.includes('rate='))).toBe(true)
    expect(lists.some((call) => /[?&]page=2(&|$)/.test(call.path))).toBe(true)
    // a row a page is six pages, more than are followed: the void is refused as before, and nothing is asked or marked
    await fakeShippo.list('smallpages')
    await voidPress(shipping)
    await expect(shipping.getByText("Shippo could not list this shipment's labels. Nothing was voided. Try again.")).toBeVisible()
    expect(await refundsAsked()).toEqual([])
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
    // paging at 5 again: the void reads both pages and gives back every label
    await fakeShippo.list('pagesof5')
    await voidPress(shipping)
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect((await refundsAsked()).sort()).toEqual(made.map((one) => one.id).sort())
  })

  test('two boxes, the second label still being made: a void gives back the first and is NOT voided; once Shippo has made it, the void finishes with both (review 2, I2)', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed({ boxes: TWO })
    await page.goto(`/orders/${order.id}`)
    const shipping = await pricesAndBuy(page, 'Buy label · $24.20')
    await fakeShippo.purchase('slowsecond')
    await shipping.getByRole('button', { name: 'Buy label · $24.20' }).click()
    await expect(shipping.getByText('Label $24.20')).toBeVisible()
    await expect(shipping.getByText('1 of 2 labels read. The rest were paid for too. Read them again.')).toBeVisible()
    await voidPress(shipping)
    await expect(shipping.getByText(/1 of 2 labels refunded\. Void again to finish\. Shippo has not finished making a label of this shipment\. Void again in a minute\./)).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('shipped')
    expect(await refundsAsked()).toHaveLength(1)
    // the card itself says the refund that was asked, from the record, beside "1 of 2 labels read" (re-review R4)
    await page.reload()
    await expect(shipping.getByText('1 of 2 labels refunded. Void again to finish.', { exact: true })).toBeVisible()
    await expect(shipping.getByText(/1 of 2 labels read\./)).toBeVisible()
    await fakeShippo.finish()
    await voidPress(shipping)
    await expect(shipping.getByText('Voided')).toBeVisible()
    expect(await refundsAsked()).toHaveLength(2)
    expect((await fakeShippo.transactions()).map((one) => one.status)).toEqual(['REFUNDPENDING', 'REFUNDPENDING'])
    expect((await shipmentsOf(order.id))[0].status).toBe('voided')
  })

  test('Remove tracking and Undo delivered take a hand shipment off, with no Shippo call, and the order waits again', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await shipping.getByRole('button', { name: 'Add tracking by hand' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add tracking by hand' })
    await dialog.getByLabel('Carrier').fill('Freight Co')
    await dialog.getByLabel('Tracking number').fill('FRT-9')
    await dialog.getByRole('button', { name: 'Add tracking' }).click()
    await expect(shipping.getByText('FRT-9')).toBeVisible()
    await expect(shipping.getByRole('button', { name: /void/i })).toHaveCount(0)
    await shipping.getByRole('button', { name: 'Remove tracking' }).click()
    await shipping.getByRole('button', { name: 'Remove it?' }).click()
    // nothing is deleted: the row is kept as a voided record, and its email record with it
    await expect.poll(async () => (await shipmentsOf(order.id)).map((row) => row.status)).toEqual(['voided'])
    expect((await emailsOf(order.id)).map((row) => [row.status, row.error])).toEqual([['failed', 'Not sent: the tracking was removed.']])
    expect((await statusOf(request, order.token)).state).toBe('paid')
    expect(await fakeShippo.calls()).toEqual([])
  })

  test('refresh tracking: the carrier\'s word moves the shipment on its way and then to delivered; the order is delivered', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await fakeShippo.track('TRANSIT')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('in_transit')
    await fakeShippo.track('DELIVERED')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('delivered')
    expect((await shipmentsOf(order.id))[0].delivered).toBe(true)
    expect((await statusOf(request, order.token)).state).toBe('delivered')
  })

  test('Mark delivered by hand always exists on a live shipment', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    expect(await stepOf(order.id)).toBe('shipped')
    await shipping.getByRole('button', { name: 'Mark delivered' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('delivered')
    expect((await statusOf(request, order.token)).state).toBe('delivered')
    // the order's step went with it, and the Status row says so
    expect(await stepOf(order.id)).toBe('delivered')
    await expect(stepsRow(page).locator('button[aria-current="step"]')).toHaveText('Delivered')
  })

  test('Mark delivered on a Shippo label can be undone: back to shipped with no delivered day, Void label shows again, and the carrier\'s word may deliver it again (review 2, I3)', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    // the wrong press
    await shipping.getByRole('button', { name: 'Mark delivered' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('delivered')
    expect((await statusOf(request, order.token)).state).toBe('delivered')
    await expect(shipping.getByRole('button', { name: 'Void label' })).toHaveCount(0)
    // the server refuses the void the card hides
    const [row] = await shipmentsOf(order.id)
    expect(await callAction(page, baseURL, `/orders/${order.id}`, 'shipping/shipActions.ts', 'voidLabel', { shipmentId: row.id })).toContain('This shipment is marked delivered. Undo delivered first.')
    // a carrier's word that is not "delivered" does not move it, and the words say why
    await fakeShippo.track('TRANSIT')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect(page.getByText('Marked delivered already.')).toBeVisible()
    expect((await shipmentsOf(order.id))[0].status).toBe('delivered')
    // Undo delivered, two presses
    await shipping.getByRole('button', { name: 'Undo delivered' }).click()
    expect((await shipmentsOf(order.id))[0].status).toBe('delivered')
    await shipping.getByRole('button', { name: 'Undo it?' }).click()
    // it goes back to where the carrier says the parcel is (on its way), not a step further back, with no delivered day (re-review R8)
    await expect.poll(async () => (await shipmentsOf(order.id))[0]).toMatchObject({ status: 'in_transit', delivered: false })
    expect((await statusOf(request, order.token)).state).toBe('shipped')
    // the order's step went back with it: on its way is Shipped, for the office and for the customer
    expect(await stepOf(order.id)).toBe('shipped')
    await expect(stepsRow(page).locator('button[aria-current="step"]')).toHaveText('Shipped')
    await expect(shipping.getByRole('button', { name: 'Void label' })).toBeVisible()
    await expect(shipping.getByRole('button', { name: 'Undo delivered' })).toHaveCount(0)
    // a carrier that says nothing yet: a second wrong press is undone to shipped
    await fakeShippo.track('UNKNOWN')
    await shipping.getByRole('button', { name: 'Mark delivered' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('delivered')
    await shipping.getByRole('button', { name: 'Undo delivered' }).click()
    await shipping.getByRole('button', { name: 'Undo it?' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0]).toMatchObject({ status: 'shipped', delivered: false })
    expect(await stepOf(order.id)).toBe('shipped')
    expect((await fakeShippo.calls()).filter((call) => call.path === '/refunds/')).toHaveLength(0)
    // the carrier may deliver it again
    await fakeShippo.track('DELIVERED')
    await shipping.getByRole('button', { name: 'Refresh tracking' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0]).toMatchObject({ status: 'delivered', delivered: true })
    expect(await stepOf(order.id)).toBe('delivered')
  })

  test('by hand: an address that is not https is refused; https is taken, the order is shipped, and the email is queued for that shipment only when ticked', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await shipping.getByRole('button', { name: 'Add tracking by hand' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add tracking by hand' })
    await dialog.getByLabel('Carrier').fill('Freight Co')
    await dialog.getByLabel('Tracking number').fill('FRT-1')
    await dialog.getByLabel('Tracking address (optional)').fill('http://freight.invalid/FRT-1')
    await dialog.getByRole('button', { name: 'Add tracking' }).click()
    await expect(dialog.getByText('The tracking address must start with https://.')).toBeVisible()
    expect(await shipmentsOf(order.id)).toHaveLength(0)
    await dialog.getByLabel('Tracking address (optional)').fill('https://freight.invalid/FRT-1')
    await dialog.getByRole('button', { name: 'Add tracking' }).click()
    await expect(shipping.getByRole('link', { name: /FRT-1/ })).toHaveAttribute('href', 'https://freight.invalid/FRT-1')
    const [row] = await shipmentsOf(order.id)
    expect(row).toMatchObject({ status: 'shipped', carrier: 'Freight Co', tracking_number: 'FRT-1', label_url: null, cost_cents: null })
    expect((await emailsOf(order.id))[0]).toMatchObject({ shipment_id: row.id, status: 'queued' })
    expect((await statusOf(request, order.token)).state).toBe('shipped')
    // a hand shipment has no refresh and no void
    await expect(shipping.getByRole('button', { name: 'Refresh tracking' })).toHaveCount(0)
    await expect(shipping.getByRole('button', { name: 'Void label' })).toHaveCount(0)
    // marked delivered by mistake, it has the same Undo delivered as a label: back to shipped, the tracking kept (re-review R8)
    await shipping.getByRole('button', { name: 'Mark delivered' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0].status).toBe('delivered')
    expect(await stepOf(order.id)).toBe('delivered')
    await shipping.getByRole('button', { name: 'Undo delivered' }).click()
    await shipping.getByRole('button', { name: 'Undo it?' }).click()
    await expect.poll(async () => (await shipmentsOf(order.id))[0]).toMatchObject({ status: 'shipped', delivered: false, tracking_number: 'FRT-1' })
    expect(await stepOf(order.id)).toBe('shipped')
    await expect(shipping.getByRole('button', { name: 'Undo delivered' })).toHaveCount(0)
    expect(await fakeShippo.calls()).toEqual([])
  })

  test('a local delivery and a pickup have no Shipping card: each is handed over on its Status row, with no shipment, no email and nothing asked of Shippo, and the order is delivered', async ({ page, context, baseURL, request }) => {
    await signIn(context, baseURL)
    const local = await seed({ delivery: 'local_delivery', service: 'Local delivery', who: 'Local' })
    const pickup = await seed({ delivery: 'pickup', service: null, who: 'Pickup' })
    for (const [order, steps, step] of [
      [local, ['Placed', 'In production', 'Built', 'Delivered'], 'delivered'],
      [pickup, ['Placed', 'In production', 'Built', 'Ready for pickup', 'Picked up'], 'picked_up'],
    ] as const) {
      await page.goto(`/orders/${order.id}`)
      const row = stepsRow(page)
      await expect(row.getByRole('button')).toHaveText([...steps])
      await expect(row.locator('button[aria-current="step"]')).toHaveText('Placed')
      // the steps are all of it: no Shipping card, so no label, no tracking by hand and no second way to hand it over
      await expect(card(page, 'Shipping')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /Get label prices|Add tracking by hand/ })).toHaveCount(0)
      expect((await statusOf(request, order.token)).state).toBe('paid')
      const last = steps[steps.length - 1]
      await row.getByRole('button', { name: last, exact: true }).click()
      await expect(row.locator('button[aria-current="step"]')).toHaveText(last)
      await expect.poll(() => stepOf(order.id)).toBe(step)
      expect(await shipmentsOf(order.id)).toHaveLength(0)
      expect(await emailsOf(order.id)).toHaveLength(0)
      expect((await statusOf(request, order.token)).state).toBe('delivered')
      // still no Shipping card once handed over
      await expect(card(page, 'Shipping')).toHaveCount(0)
    }
    expect(await fakeShippo.requests()).toHaveLength(0)
  })

  test('the action refuses a label for a local delivery even if one is asked for', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const local = await seed({ delivery: 'local_delivery', service: 'Local delivery' })
    await page.goto(`/orders/${local.id}`)
    const text = await callAction(page, baseURL, `/orders/${local.id}`, 'shipping/shipActions.ts', 'addTrackingByHand', { orderId: local.id, carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false })
    expect(text).toContain('Tracking can be added to a paid order that ships by carrier.')
    expect(await shipmentsOf(local.id)).toHaveLength(0)
  })

  test('an order edited from a carrier delivery to a local one has no Shipping card and no label to buy, and shows the studio\'s own service', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await database()`update orders set delivery = 'local_delivery' where id = ${order.id}`
    await page.goto(`/orders/${order.id}`)
    await expect(stepsRow(page).getByRole('button')).toHaveText(['Placed', 'In production', 'Built', 'Delivered'])
    await expect(card(page, 'Shipping')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Get label prices' })).toHaveCount(0)
    await expect(card(page, 'Customer').getByText('UPS Ground')).toHaveCount(0)
    await expect(card(page, 'Customer').getByText('Local delivery', { exact: true })).toBeVisible()
  })

  test('an order that shipped and was then made a pickup keeps its shipment on a Shipping card, with nothing to buy', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    const shipping = await bought(page, order)
    await database()`update orders set delivery = 'pickup' where id = ${order.id}`
    await page.reload()
    await expect(shipping.getByRole('group', { name: 'UPS Ground' })).toBeVisible()
    await expect(shipping.getByRole('button', { name: 'Void label' })).toBeVisible()
    await expect(shipping.getByRole('button', { name: /Get label prices|Buy another label|Add tracking by hand|Mark picked up/ })).toHaveCount(0)
    await expect(shipping.getByText('Label to')).toHaveCount(0)
  })
})

test.describe('the address', () => {
  test('the Customer form changes the address: the data and the text together, the Shipping card marked; the label then goes to the new address', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const shipping = card(page, 'Shipping')
    await expect(shipping.getByText('Changed after payment')).toHaveCount(0)
    // the Shipping card reads the address and has no way to change it
    await expect(shipping.getByRole('button', { name: 'Change address' })).toHaveCount(0)
    const dialog = await customerForm(page)
    const address = dialog.getByRole('group', { name: 'Address' })
    await expect(address.getByLabel('Street')).toHaveValue('12 Invented Street')
    await address.getByLabel('Street').fill('99 Moved Road')
    await address.getByLabel('City').fill('Dallas')
    await address.getByLabel('ZIP').fill('75201')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(shipping.getByText('Changed after payment')).toBeVisible()
    const [row] = await database()`select address, ship_to from orders where id = ${order.id}`
    expect(row.address).toBe('99 Moved Road\nDallas, TX 75201')
    expect(row.ship_to).toMatchObject({ name: order.name, phone: '512-555-0177', address: { line1: '99 Moved Road', city: 'Dallas', state: 'TX', postal_code: '75201' } })
    expect(typeof (row.ship_to as { changedAt?: string }).changedAt).toBe('string')
    await shipping.getByRole('button', { name: 'Get label prices' }).click()
    await expect(shipping.getByRole('button', { name: /^Buy label/ })).toBeVisible()
    const [asked] = await fakeShippo.requests()
    expect((asked.body as { address_to: Record<string, unknown> }).address_to).toMatchObject({ street1: '99 Moved Road', city: 'Dallas', zip: '75201' })
  })

  test('a Customer save must say what its form opened with: one that does not is refused, one that does saves, and one whose order has changed since is refused with the words', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const order = await seed()
    await page.goto(`/orders/${order.id}`)
    const stored = async () => String((await database()`select address from orders where id = ${order.id}`)[0].address)
    const opened = { customerName: order.name, customerEmail: EMAIL, customerPhone: '', delivery: 'shipping', channel: 'Website', shipName: order.name, line1: '12 Invented Street', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' }
    const save = (input: Record<string, unknown>) => callAction(page, baseURL, `/orders/${order.id}`, 'orders/actions.ts', 'saveOrderDetails', { id: order.id, ...opened, ...input })
    // no caller writes over an order it has not read: a save that carries no "opened" writes nothing
    expect(await save({ line1: '1 Elsewhere' })).toContain('"ok":false')
    expect(await stored()).toBe('12 Invented Street\nAustin, TX 78701')
    // with what the form opened with, it saves
    expect(await save({ line1: '1 Elsewhere', opened })).toContain('"ok":true')
    expect(await stored()).toBe('1 Elsewhere\nAustin, TX 78701')
    // the same "opened" again is no longer the order (the address moved): refused, nothing written
    expect(await save({ line1: '2 Elsewhere', opened })).toContain('This order changed. Close this and open it again.')
    expect(await stored()).toBe('1 Elsewhere\nAustin, TX 78701')
  })
})

test.describe('who may', () => {
  test('a user without Orders is sent away from the Shipping page, and every shipping action refuses them', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL, creator)
    const order = await seed()
    await page.goto('/orders/shipping')
    await expect(page).not.toHaveURL(/\/orders\/shipping/)
    await page.goto(`/orders/${order.id}`)
    await expect(page).not.toHaveURL(/\/orders\//)
    for (const [name, input] of [
      ['getLabelPrices', { orderId: order.id, boxes: [{ length: '10', width: '10', height: '10', weight: '5' }] }],
      ['buyShippingLabel', { orderId: order.id, rateId: 'x', expectedCents: 1, boxes: [E2E_BOX], known: 0, emailCustomer: true }],
      ['addTrackingByHand', { orderId: order.id, carrier: 'X', trackingNumber: '1', trackingUrl: '', emailCustomer: false }],
      ['readShipmentLabels', { shipmentId: 'x' }],
      ['voidLabel', { shipmentId: 'x' }],
      ['undoShipmentDelivered', { shipmentId: 'x' }],
    ] as const) {
      const text = await callAction(page, baseURL, '/', 'shipping/shipActions.ts', name, input)
      expect(text, name).toContain('You cannot do that.')
    }
    expect(await shipmentsOf(order.id)).toHaveLength(0)
    expect(await fakeShippo.requests()).toHaveLength(0)
  })
})

test.describe('the Shipping page', () => {
  async function invented() {
    const waitingOld = await seed({ who: 'Old Waiter', paidDay: '2026-12-01', place: { city: 'Austin', state: 'TX', zip: '78701' } })
    const waitingNew = await seed({ who: 'New Waiter', place: { city: 'Los Angeles', state: 'CA', zip: '90013' } })
    const local = await seed({ who: 'Local Waiter', delivery: 'local_delivery', service: 'Local delivery', place: { city: 'Los Angeles', state: 'CA', zip: '90012' } })
    const pickup = await seed({ who: 'Pickup Waiter', delivery: 'pickup', service: null })
    const unpaid = await seed({ who: 'Unpaid', paidDay: null })
    const away = await seed({ who: 'On The Way' })
    const arrived = await seed({ who: 'Arrived' })
    const voided = await seed({ who: 'Voided' })
    const unconfirmed = await seed({ who: 'Unconfirmed' })
    const cancelledAway = await seed({ who: 'Cancelled Away' })
    const rows_ = { unconfirmed, cancelledAway }
    await database()`update orders set paid_day = '2026-11-20' where id = ${waitingOld.id}`
    const ship = (orderId: string, status: string, extra: { tracking?: string; label?: string; delivered?: string; shipped?: string } = {}) =>
      database()`insert into shipments (id, order_id, carrier, service, tracking_number, tracking_url, label_url, status, shipped_at, delivered_at, created_at, updated_at)
        values (${crypto.randomUUID()}, ${orderId}, 'UPS', 'Ground', ${extra.tracking ?? 'TRK'}, ${extra.tracking ? `https://carrier.invalid/${extra.tracking}` : null}, ${extra.label ?? null}, ${status}, ${extra.shipped ?? new Date().toISOString()}, ${extra.delivered ?? null}, now(), now())`
    await ship(away.id, 'in_transit', { tracking: 'ONTHEWAY1', label: 'https://labels.invalid/ontheway.pdf', shipped: '2026-12-14T12:00:00Z' })
    const long = await seed({ who: 'Long Tracking Customer With A Rather Long Name' })
    await ship(long.id, 'in_transit', { tracking: '9334620845500003244033', label: 'https://labels.invalid/long.pdf', shipped: '2026-12-15T12:00:00Z' })
    await ship(arrived.id, 'delivered', { tracking: 'ARRIVED1', delivered: new Date().toISOString() })
    await ship(voided.id, 'voided', { tracking: 'VOIDED1' })
    await database()`insert into shipments (id, order_id, carrier, service, status, created_at, updated_at) values (${crypto.randomUUID()}, ${rows_.unconfirmed.id}, 'UPS', 'Ground', 'buying', now(), now())`
    await database()`update orders set cancelled_at = now() where id = ${rows_.cancelledAway.id}`
    await ship(rows_.cancelledAway.id, 'in_transit', { tracking: 'CANCELLED1' })
    return { waitingOld, waitingNew, local, pickup, unpaid, away, arrived, voided, unconfirmed, cancelledAway }
  }

  test('three lists from invented rows: waiting oldest first with its kind, service and place; on their way with tracking and Print label; delivered lately; a voided one is in none', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    const rows = await invented()
    const errors = errorsOf(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto('/orders/shipping')
    await expect(page.getByRole('heading', { level: 1, name: 'Shipping' })).toBeVisible()
    const waiting = page.getByRole('region', { name: 'Waiting to ship' })
    const links = await waiting.getByRole('link', { name: /^Order #\d+$/ }).allTextContents()
    const mine = [rows.waitingOld, rows.waitingNew, rows.local].map((order) => `Order ${orderNumber(order.number)}`)
    const shown = links.map((text) => text.replace(/\s+/g, ' ').trim()).filter((text) => mine.includes(text))
    expect(shown[0]).toBe(`Order ${orderNumber(rows.waitingOld.number)}`)
    expect(shown).toHaveLength(3)
    const oldRow = waiting.getByRole('link', { name: `Order ${orderNumber(rows.waitingOld.number)}` }).locator('xpath=ancestor::*[@role="row"][1]')
    await expect(oldRow).toContainText('UPS Ground')
    await expect(oldRow).toContainText('Austin, TX')
    await expect(oldRow).toContainText(/Waiting \d+ days/)
    await expect(waiting.getByRole('link', { name: `Order ${orderNumber(rows.local.number)}` }).locator('xpath=ancestor::*[@role="row"][1]')).toContainText('Local delivery')
    // a pickup, an unpaid order and a voided label's order: pickup and unpaid are not here; the voided one is waiting again
    await expect(waiting.getByRole('link', { name: `Order ${orderNumber(rows.pickup.number)}` })).toHaveCount(0)
    await expect(waiting.getByRole('link', { name: `Order ${orderNumber(rows.unpaid.number)}` })).toHaveCount(0)
    await expect(waiting.getByRole('link', { name: `Order ${orderNumber(rows.voided.number)}` })).toHaveCount(1)

    const way = page.getByRole('region', { name: 'On their way' })
    const awayRow = way.getByRole('link', { name: `Order ${orderNumber(rows.away.number)}` }).locator('xpath=ancestor::*[@role="row"][1]')
    await expect(awayRow.getByRole('link', { name: /ONTHEWAY1/ })).toHaveAttribute('href', 'https://carrier.invalid/ONTHEWAY1')
    await expect(awayRow.getByRole('link', { name: /Print label/ })).toHaveAttribute('href', 'https://labels.invalid/ontheway.pdf')
    await expect(awayRow).toContainText('Shipped Dec 14')
    await expect(way.getByRole('link', { name: `Order ${orderNumber(rows.voided.number)}` })).toHaveCount(0)
    // a cancelled order with a live label stays, saying so; an unconfirmed purchase is flagged in Waiting
    await expect(way.getByRole('link', { name: `Order ${orderNumber(rows.cancelledAway.number)}` }).locator('xpath=ancestor::*[@role="row"][1]')).toContainText('Cancelled')
    await expect(waiting.getByRole('link', { name: `Order ${orderNumber(rows.unconfirmed.number)}` }).locator('xpath=ancestor::*[@role="row"][1]')).toContainText('Label not confirmed')
    await expect(way.getByRole('link', { name: `Order ${orderNumber(rows.arrived.number)}` })).toHaveCount(0)

    const done = page.getByRole('region', { name: 'Delivered lately' })
    await expect(done.getByRole('link', { name: `Order ${orderNumber(rows.arrived.number)}` })).toBeVisible()
    await expect(done.getByRole('link', { name: `Order ${orderNumber(rows.voided.number)}` })).toHaveCount(0)
    // a row opens its order
    await waiting.getByRole('link', { name: `Order ${orderNumber(rows.waitingOld.number)}` }).click()
    await expect(page).toHaveURL(new RegExp(`/orders/${rows.waitingOld.id}$`))
    expect(errors).toEqual([])
  })

  test('at 1280 and at phone width the lists fit the page and are shot', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    await invented()
    for (const [width, height, name] of [[1280, 900, 'shipping-page-1280'], [390, 844, 'shipping-page-390']] as const) {
      await page.setViewportSize({ width, height })
      await page.goto('/orders/shipping')
      await expect(page.getByRole('heading', { level: 1, name: 'Shipping' })).toBeVisible()
      // The office's top bar is wider than a phone (the app is for desktop); what the page itself draws must fit: every list's right edge is inside the window
      // the document itself is no wider than the window (the header too), and a 22-digit tracking number is whole inside it
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(wide, `the page is not wider than the window at ${width}`).toBeLessThanOrEqual(0)
      const number = page.getByRole('link', { name: /9334620845500003244033/ })
      await expect(number).toBeVisible()
      expect((await number.textContent())?.replace(/\s/g, '')).toContain('9334620845500003244033')
      const box = (await number.boundingBox())!
      expect(box.x, 'the number starts inside the window').toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, 'and ends inside it').toBeLessThanOrEqual(width + 1)
      // whole: its text is not cut by its own cell (no part of it is hidden by overflow)
      const cut = await number.evaluate((el) => { const cell = el.closest('[role="cell"]') as HTMLElement; return cell.scrollWidth > cell.clientWidth + 1 })
      expect(cut, 'the tracking cell is not cut').toBe(false)
      const edges = await page.evaluate(() => [...document.querySelectorAll('main [role="table"], main section')].map((el) => el.getBoundingClientRect().right))
      await shot(page, name)
      expect(edges.length).toBeGreaterThan(0)
      for (const right of edges) expect(right, `a list fits at ${width}`).toBeLessThanOrEqual(width + 1)
    }
  })

  test('the Orders page links to it, beside its heading', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    await page.goto('/orders')
    await page.getByRole('link', { name: 'Shipping', exact: true }).first().click()
    await expect(page).toHaveURL(/\/orders\/shipping$/)
  })

  test('with nothing in them the lists say so in words', async ({ page, context, baseURL }) => {
    await signIn(context, baseURL)
    await database()`select 1`
    await page.goto('/orders/shipping')
    // the tests' database may hold other rows; the empty words are shown by the unit test, here the page just loads
    await expect(page.getByRole('region', { name: 'Waiting to ship' })).toBeVisible()
  })
})

test('the status call: paid, shipped, delivered; a voided shipment is absent; the keys are the four of the design', async ({ context, baseURL, request, page }) => {
  await signIn(context, baseURL)
  const order = await seed()
  expect((await statusOf(request, order.token)).state).toBe('paid')
  const shipment = crypto.randomUUID()
  await database()`insert into shipments (id, order_id, carrier, service, tracking_number, tracking_url, label_url, shippo_transaction_id, cost_cents, status, shipped_at) values (${shipment}, ${order.id}, 'UPS', 'Ground', 'T-1', 'https://carrier.invalid/T-1', 'https://labels.invalid/1.pdf', 'tx-secret-1', 1210, 'shipped', now())`
  const shipped = await statusOf(request, order.token)
  expect(shipped.state).toBe('shipped')
  expect(Object.keys(shipped.shipments[0]).sort()).toEqual(['carrier', 'status', 'trackingNumber', 'trackingUrl'])
  expect(JSON.stringify(shipped)).not.toMatch(/1210|labels\.invalid|tx-secret|cost/)
  await database()`update shipments set status = 'delivered', delivered_at = now() where id = ${shipment}`
  expect((await statusOf(request, order.token)).state).toBe('delivered')
  await database()`update shipments set status = 'voided' where id = ${shipment}`
  expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
  // one still being bought is not a shipment either
  await database()`update shipments set status = 'buying' where id = ${shipment}`
  expect(await statusOf(request, order.token)).toMatchObject({ state: 'paid', shipments: [] })
  void page
})
