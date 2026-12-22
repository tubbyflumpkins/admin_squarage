import { expect, test } from '@playwright/test'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { orderLabel, orderNumber } from '@/orders/order'
import { newStatusToken } from '@/store/checkout'
import { CHANGED, rowUnchanged } from '@/store/paidStatements'
import { checkoutRowOf, readStatement } from '@/store/checkoutRowParse'
import { fulfilCheckoutEvent } from '@/store/paidFulfil'
import { linesHash } from '@/store/linesHash'
import type { EventBatch } from '@/payments/statements'
import { unreadablePaymentTitle, unusableCheckoutTitle } from '@/store/paidCheckout'
import { REFUND_AHEAD_PREFIX, orphanDisputeTitle, personTaskTitle, refundAheadId, refundAheadNotes, refundAheadTitle } from '@/payments/payment'
import { taskTitle, unknownCheckoutTitle, type Flag } from '@/store/paidCheckout'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { fakeStripe } from './fakeStripe'
import { deliver, eventBody as eventBodyOf, unique } from './stripeEvents'

// A website checkout's paid session becomes an order (src/store/paidStatements.ts), on the tests' own database
// and through the run's server: the checkout rows are inserted here, the events are signed with the run's
// invented secret and posted to the webhook. Names are "E2E paid: …" (the orders are deleted by them), event ids
// "evt_e2ePaid…", payment intents "pi_e2ePaid…"; ids, emails and addresses are invented. The tasks without a
// project (a payment for a checkout that does not exist, a dispute with no order) are deleted by the exact
// title of the payments this spec made.

const PREFIX = 'E2E paid: '
const EVENT_PREFIX = 'evt_e2ePaid'
const EMAIL = 'invented.paid.customer@example.com'
const ADDRESS = { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
const STANDARD = { id: 'shr_e2eStandard', kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1500 }
const LOCAL = { id: 'shr_e2eLocal', kind: 'local_delivery', label: 'Local delivery', amountCents: 500 }
const OFFERS = { options: [STANDARD, LOCAL], selectedId: STANDARD.id, totals: { subtotalCents: 70_000, shippingCents: 1500, taxCents: 0, totalCents: 71_500 } }

const intents: string[] = []
/** Every checkout row a test here made, deleted by id after each test (pass or fail): a malformed row must never outlive its test, the tests' database is shared. */
const madeIds: string[] = []

/** What the row of a refund kept ahead of its order starts with, for this spec's invented payments (payment.ts, refundAheadId). */
const AHEAD = `${REFUND_AHEAD_PREFIX}pi_e2ePaid`

test.afterEach(async () => {
  const sql = database()
  await sql`delete from checkouts where id = any(${madeIds.splice(0)}::text[])`
  await deleteOrdersNamed(PREFIX)
  await sql`delete from checkouts c where exists (select 1 from jsonb_array_elements(case when jsonb_typeof(c.lines) = 'array' then c.lines else '[]'::jsonb end) line where left(line->>'title', length(${PREFIX})) = ${PREFIX})`
  await sql`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX} or left(id, length(${AHEAD})) = ${AHEAD}`
  for (const intent of intents.splice(0)) {
    await sql`delete from tasks where title in (${unknownCheckoutTitle(intent)}, ${orphanDisputeTitle(intent)}, ${unusableCheckoutTitle(intent)}, ${unreadablePaymentTitle({ kind: 'Payment', id: intent })})`
    await sql`delete from tasks where project_id is null and title = ${refundAheadTitle(intent)} and notes = ${refundAheadNotes(intent)}`
  }
  await sql`delete from catalog_products where left(title, length(${PREFIX})) = ${PREFIX}`
})

const eventId = () => `${EVENT_PREFIX}${unique()}`
const eventBody = (type: string, object: Record<string, unknown>, over: { id?: string; created?: number } = {}) => {
  const made = eventBodyOf(type, object, { id: over.id ?? eventId() })
  if (over.created === undefined) return made
  return { id: made.id, body: JSON.stringify({ ...JSON.parse(made.body), created: over.created }) }
}

type Line = { variantId: string | null; productId: string | null; title: string; variantTitle: string; collection: string; quantity: number; unitCents: number; fromStock: boolean; imageSrc: string | null }
const line = (over: Partial<Line> = {}): Line => ({ variantId: null, productId: null, title: `${PREFIX}Shelf`, variantTitle: 'Oak', collection: 'Tiled', quantity: 2, unitCents: 30_000, fromStock: false, imageSrc: 'https://photos.invalid/a.jpg', ...over })

type Made = { id: string; orderId: string; projectId: string; token: string; session: string; intent: string; subtotal: number; delivery: 'ship' | 'pickup' }

/** A checkout row as the start and shipping calls leave one, with its session. `over` changes the row. */
async function checkout(over: { status?: string; delivery?: 'ship' | 'pickup'; lines?: Line[]; offers?: unknown; shipTo?: unknown; expiresInMinutes?: number; contact?: { name: string | null; email: string | null; phone: string | null } } = {}): Promise<Made> {
  const delivery = over.delivery ?? 'ship'
  const lines = over.lines ?? [line(), line({ title: `${PREFIX}Stool`, variantTitle: 'Default Title', quantity: 1, unitCents: 10_000 })]
  const subtotal = lines.reduce((sum, one) => sum + one.quantity * one.unitCents, 0)
  const made: Made = { id: crypto.randomUUID(), orderId: crypto.randomUUID(), projectId: crypto.randomUUID(), token: newStatusToken(), session: `cs_test_e2ePaid${unique()}`, intent: `pi_e2ePaid${unique()}`, subtotal, delivery }
  intents.push(made.intent)
  madeIds.push(made.id)
  const contact = over.contact ?? { name: `${PREFIX}Contact Person`, email: null, phone: '512-555-0199' }
  const shipTo = over.shipTo === undefined ? (delivery === 'ship' ? { name: `${PREFIX}Invented Customer`, phone: '512-555-0100', address: ADDRESS } : null) : over.shipTo
  const offers = over.offers === undefined ? (delivery === 'ship' ? OFFERS : null) : over.offers
  await database()`
    insert into checkouts (id, kind, status, order_id, project_id, status_token, stripe_session_id, lines, subtotal_cents, delivery, customer_name, customer_email, customer_phone, ship_to, offers, expires_at)
    values (${made.id}, 'cart', ${over.status ?? 'open'}, ${made.orderId}, ${made.projectId}, ${made.token}, ${made.session}, ${JSON.stringify(lines)}::jsonb, ${subtotal}, ${delivery},
      ${contact.name}, ${contact.email}, ${contact.phone}, ${shipTo === null ? null : JSON.stringify(shipTo)}::jsonb, ${offers === null ? null : JSON.stringify(offers)}::jsonb,
      now() + ${over.expiresInMinutes ?? 240} * interval '1 minute')`
  return made
}

/** The paid session as Stripe's event carries it. A delivery: the standard offer, the stored address; a pickup: the pickup rate at 0. */
function sessionOf(made: Made, over: Record<string, unknown> = {}, extra: { shipping?: number; tax?: number; rate?: string | null; address?: Record<string, unknown> | null; sessionId?: string; intent?: string } = {}) {
  const pickup = made.delivery === 'pickup'
  const shipping = extra.shipping ?? (pickup ? 0 : 1500)
  const tax = extra.tax ?? 0
  const rate = extra.rate === undefined ? (pickup ? 'shr_e2ePickup' : STANDARD.id) : extra.rate
  return {
    id: extra.sessionId ?? made.session,
    object: 'checkout.session',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    currency: 'usd',
    client_reference_id: made.orderId,
    metadata: { order_id: made.orderId, checkout_id: made.id },
    payment_intent: extra.intent ?? made.intent,
    amount_subtotal: made.subtotal,
    amount_total: made.subtotal + shipping + tax,
    total_details: { amount_discount: 0, amount_shipping: shipping, amount_tax: tax },
    shipping_cost: rate === null ? null : { amount_subtotal: shipping, amount_tax: 0, amount_total: shipping, shipping_rate: rate },
    customer_details: { email: EMAIL, name: 'Invented Person' },
    collected_information: pickup || extra.address === null ? null : { shipping_details: { name: `${PREFIX}Invented Customer`, address: extra.address ?? { ...ADDRESS, line2: null } } },
    ...over,
  }
}

const completed = (made: Made, over?: Record<string, unknown>, extra?: Parameters<typeof sessionOf>[2]) => eventBody('checkout.session.completed', sessionOf(made, over, extra))
const succeeded = (made: Made, extra?: Parameters<typeof sessionOf>[2]) => eventBody('checkout.session.async_payment_succeeded', sessionOf(made, {}, extra))
const expired = (made: Made, sessionId = made.session) => eventBody('checkout.session.expired', { ...sessionOf(made, { payment_status: 'unpaid', status: 'expired', payment_intent: null, amount_total: null }, { sessionId }) })

const eventRow = async (id: string) => (await database()`select type, object_id as object, order_id as "order", outcome from stripe_events where id = ${id}`)[0]
const rowOf = async (id: string) => (await database()`select status, completed_at is not null as done, stripe_payment_intent_id as intent from checkouts where id = ${id}`)[0]
const orderOf = async (made: Made) =>
  (
    await database()`
      select o.number, o.source, o.customer_name as name, o.customer_email as email, o.customer_phone as phone, o.delivery, o.address, o.channel, o.shipping_cents as shipping, o.tax_cents as tax,
        o.paid_day is not null as paid, o.paid_via as via, o.due_day is not null as due, o.status_token as token, o.checkout_id as checkout, o.ship_to as ship_to, o.shipping_service as service,
        o.stripe_payment_intent_id as intent, o.stripe_paid_cents as took, o.stripe_paid_at is not null as took_at, o.project_id as project, o.stripe_session_id as session
      from orders o where o.id = ${made.orderId}`
  )[0]
const itemsOf = async (made: Made) =>
  database()`select position, title, collection, quantity, unit_cents as unit, from_stock as stock, state, product_id as product, variant_id as variant, task_id is not null as task from order_items where order_id = ${made.orderId} order by position`
const tasksOf = async (made: Made) => (await database()`select t.title from tasks t where t.project_id = ${made.projectId}`).map((row) => String(row.title)).sort()
const buildTasks = async (made: Made) => (await tasksOf(made)).filter((title) => title.startsWith('Build')).length
const emailsOf = async (made: Made) => database()`select kind, to_email as "to", status, sent_at is not null as sent from order_emails where order_id = ${made.orderId}`
const count = async (table: string, where: string, value: string) => Number((await database().query(`select count(*)::int as n from ${table} where ${where} = $1`, [value]))[0].n)

/** The order's number. */
const numberOf = async (made: Made) => Number((await orderOf(made)).number)

test('a paid checkout: one order with its lines, build tasks, a queued confirmation, the checkout completed, the event recorded; Stripe\'s amounts', async ({ request }) => {
  const made = await checkout()
  const paid = completed(made, {}, { tax: 321 })
  expect(await deliver(request, paid.body)).toBe(200)

  const order = await orderOf(made)
  expect(order).toMatchObject({
    source: 'stripe', name: `${PREFIX}Invented Customer`, email: EMAIL, phone: '512-555-0199', delivery: 'shipping', address: '12 Invented Street\nAustin, TX 78701', channel: 'Website',
    shipping: 1500, tax: 321, paid: true, via: 'stripe', due: true, token: made.token, checkout: made.id, service: STANDARD.label, intent: made.intent, took: made.subtotal + 1500 + 321, took_at: true, project: made.projectId, session: null,
  })
  expect(order.ship_to).toEqual({ name: `${PREFIX}Invented Customer`, phone: '512-555-0100', address: ADDRESS })
  const items = await itemsOf(made)
  expect(items.map((item) => ({ position: item.position, title: item.title, collection: item.collection, quantity: item.quantity, unit: item.unit, stock: item.stock, task: item.task }))).toEqual([
    { position: 0, title: `${PREFIX}Shelf, Oak`, collection: 'Tiled', quantity: 2, unit: 30_000, stock: false, task: true },
    { position: 1, title: `${PREFIX}Stool`, collection: 'Tiled', quantity: 1, unit: 10_000, stock: false, task: true },
  ])
  expect(await tasksOf(made)).toEqual([`Build 2 × ${PREFIX}Shelf, Oak`, `Build ${PREFIX}Stool`])
  expect(await rowOf(made.id)).toEqual({ status: 'completed', done: true, intent: made.intent })
  expect(await emailsOf(made)).toEqual([{ kind: 'confirmation', to: EMAIL, status: 'queued', sent: false }])
  expect(await eventRow(paid.id)).toEqual({ type: 'checkout.session.completed', object: made.session, order: made.orderId, outcome: 'paid' })
  const [project] = await database()`select name from projects where id = ${made.projectId}`
  expect(project.name).toBe(orderLabel(order.number, `${PREFIX}Invented Customer`))
})

test('the same event twice: 200 each time, nothing made twice, and its sister event is already_paid', async ({ request }) => {
  const made = await checkout()
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  const before = [await orderOf(made), await itemsOf(made), await tasksOf(made), await emailsOf(made)]
  expect(await deliver(request, paid.body)).toBe(200)
  const sister = succeeded(made)
  expect(await deliver(request, sister.body)).toBe(200)
  expect([await orderOf(made), await itemsOf(made), await tasksOf(made), await emailsOf(made)]).toEqual(before)
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
  expect(await eventRow(sister.id)).toMatchObject({ outcome: 'already_paid', order: made.orderId })
  expect(await count('stripe_events', 'id', paid.id)).toBe(1)
})

test('completed and async_payment_succeeded for one session at once, and one event twice at once: one order, one set of lines and tasks', async ({ request }) => {
  const made = await checkout()
  const [first, second] = [completed(made), succeeded(made)]
  expect(await Promise.all([deliver(request, first.body), deliver(request, second.body), deliver(request, first.body)])).toEqual([200, 200, 200])
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
  expect(await itemsOf(made)).toHaveLength(2)
  expect(await buildTasks(made)).toBe(2)
  expect(await emailsOf(made)).toHaveLength(1)
  expect([(await eventRow(first.id))?.outcome, (await eventRow(second.id))?.outcome].sort()).toEqual(['already_paid', 'paid'])
})

test('a line whose variant was deleted still lands, ids null; one still in the catalog keeps its ids; a line from stock makes no build task', async ({ request }) => {
  const sql = database()
  const [product, variant] = [crypto.randomUUID(), crypto.randomUUID()]
  await sql`insert into catalog_products (id, handle, title) values (${product}, ${`e2e-paid-${unique()}`}, ${`${PREFIX}Real product`})`
  await sql`insert into catalog_variants (id, product_id, price_cents) values (${variant}, ${product}, 30000)`
  const made = await checkout({
    lines: [
      line({ variantId: variant, productId: product, quantity: 1 }),
      line({ title: `${PREFIX}Gone`, variantId: crypto.randomUUID(), productId: crypto.randomUUID(), quantity: 1, unitCents: 20_000 }),
      line({ title: `${PREFIX}Stocked`, quantity: 1, unitCents: 5_000, fromStock: true }),
    ],
  })
  expect(await deliver(request, completed(made).body)).toBe(200)
  const items = await itemsOf(made)
  expect(items.map((item) => [item.title, item.product, item.variant, item.task, item.state])).toEqual([
    [`${PREFIX}Shelf, Oak`, product, variant, true, 'to_build'],
    [`${PREFIX}Gone, Oak`, null, null, true, 'to_build'],
    [`${PREFIX}Stocked, Oak`, null, null, false, 'ready'],
  ])
  expect(await buildTasks(made)).toBe(2)
  expect((await sql`select outcome from stripe_events where object_id = ${made.session}`)[0].outcome).toBe('paid')
})

const FLAG_CASES: { name: string; flag: Flag[]; make: () => Promise<Made>; event: (made: Made) => { id: string; body: string }; outcome: 'paid' | 'paid_differs' }[] = [
  { name: 'an amount that is not the checkout\'s', flag: ['amount'], make: () => checkout(), event: (made) => eventBody('checkout.session.completed', sessionOf(made, { amount_total: made.subtotal + 1500 + 1 })), outcome: 'paid_differs' },
  { name: 'a currency other than US dollars', flag: ['amount'], make: () => checkout(), event: (made) => eventBody('checkout.session.completed', sessionOf(made, { currency: 'eur' })), outcome: 'paid_differs' },
  { name: 'a shipping amount other than the offer\'s', flag: ['amount', 'delivery_choice'], make: () => checkout(), event: (made) => completed(made, {}, { shipping: 1400 }), outcome: 'paid_differs' },
  { name: 'a rate that is none of the stored offers', flag: ['amount', 'delivery'], make: () => checkout(), event: (made) => completed(made, {}, { rate: 'shr_e2eOlder' }), outcome: 'paid_differs' },
  { name: 'no shipping taken on a delivery', flag: ['amount', 'delivery'], make: () => checkout(), event: (made) => completed(made, {}, { rate: null, shipping: 0 }), outcome: 'paid_differs' },
  { name: 'an address other than the row\'s', flag: ['delivery'], make: () => checkout(), event: (made) => completed(made, {}, { address: { ...ADDRESS, line2: null, line1: '99 Other Road', city: 'Dallas' } }), outcome: 'paid_differs' },
  { name: 'the address in flight (offers not stored)', flag: ['amount', 'delivery'], make: () => checkout({ offers: null }), event: (made) => completed(made), outcome: 'paid_differs' },
  { name: 'lines that are not the checkout\'s', flag: ['amount', 'lines'], make: () => checkout(), event: (made) => eventBody('checkout.session.completed', sessionOf(made, { amount_subtotal: made.subtotal - 100, amount_total: made.subtotal - 100 + 1500 })), outcome: 'paid_differs' },
  { name: 'a payment after the checkout ended', flag: ['late'], make: () => checkout({ status: 'expired' }), event: (made) => completed(made), outcome: 'paid' },
  { name: 'a payment through an old session', flag: ['old_session'], make: () => checkout(), event: (made) => completed(made, {}, { sessionId: `cs_test_e2eOlder${unique()}` }), outcome: 'paid' },
]

for (const found of FLAG_CASES) {
  test(`a check: ${found.name} makes the order AND its task`, async ({ request }) => {
    const made = await found.make()
    const paid = found.event(made)
    expect(await deliver(request, paid.body)).toBe(200)
    const number = await numberOf(made)
    expect(await tasksOf(made)).toEqual([...found.flag.map((flag) => taskTitle(flag, number)), `Build 2 × ${PREFIX}Shelf, Oak`, `Build ${PREFIX}Stool`].sort())
    expect(await eventRow(paid.id)).toMatchObject({ outcome: found.outcome, order: made.orderId })
    expect(await rowOf(made.id)).toMatchObject({ status: 'completed', done: true })
    expect((await orderOf(made)).paid).toBe(true)
    // The same event again adds no second task
    expect(await deliver(request, paid.body)).toBe(200)
    expect((await tasksOf(made)).length).toBe(found.flag.length + 2)
  })
}

test('a cart paid through an OLD session of its row: the row\'s current session is expired after the payment (it would stay payable for its four hours), and again when the event is delivered again', async ({ request }) => {
  await fakeStripe.reset()
  const made = await checkout()
  await fakeStripe.session(made.session, 'open')
  const expireCalls = async () => (await fakeStripe.calls()).filter((call) => call.path.endsWith('/expire')).map((call) => call.path)
  const paid = completed(made, {}, { sessionId: `cs_test_e2eOlder${unique()}` })
  expect(await deliver(request, paid.body)).toBe(200)
  await expect.poll(expireCalls).toEqual([`/v1/checkout/sessions/${made.session}/expire`])
  expect((await fakeStripe.sessions()).find((one) => one.id === made.session)?.status).toBe('expired')
  // The first delivery's after-work may never have run: a second delivery does it again
  await fakeStripe.reset()
  await fakeStripe.session(made.session, 'open')
  expect(await deliver(request, paid.body)).toBe(200)
  await expect.poll(expireCalls).toEqual([`/v1/checkout/sessions/${made.session}/expire`])
  expect(await rowOf(made.id)).toMatchObject({ status: 'completed', done: true })
  await fakeStripe.reset()
})

test('what the order shows from Stripe when the delivery does not match: its address, its shipping amount, its totals; the lines stay the row\'s', async ({ request }) => {
  const made = await checkout()
  const paid = completed(made, { amount_subtotal: made.subtotal - 100, amount_total: made.subtotal - 100 + 900 }, { shipping: 900, rate: 'shr_e2eOlder', address: { ...ADDRESS, line2: null, line1: '99 Other Road', city: 'Dallas' } })
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderOf(made)).toMatchObject({ shipping: 900, took: made.subtotal - 100 + 900, service: null, delivery: 'shipping' })
  expect((await orderOf(made)).address).toBe('99 Other Road\nDallas, TX 78701')
  expect((await orderOf(made)).ship_to).toMatchObject({ address: { line1: '99 Other Road', city: 'Dallas' } })
  expect((await itemsOf(made)).map((item) => item.unit)).toEqual([30_000, 10_000])
})

test('the customer picking the second offer passes; a pickup passes against 0 shipping and has no address', async ({ request }) => {
  const second = await checkout()
  expect(await deliver(request, completed(second, {}, { rate: LOCAL.id, shipping: 500 }).body)).toBe(200)
  expect(await tasksOf(second)).toHaveLength(2)
  expect(await orderOf(second)).toMatchObject({ delivery: 'local_delivery', shipping: 500, service: LOCAL.label })

  const pickup = await checkout({ delivery: 'pickup' })
  expect(await deliver(request, completed(pickup).body)).toBe(200)
  expect(await tasksOf(pickup)).toHaveLength(2)
  expect(await orderOf(pickup)).toMatchObject({ delivery: 'pickup', address: '', ship_to: null, service: null, shipping: 0, name: `${PREFIX}Contact Person` })
})

test('a payment on a checkout the clock had ended still makes its order, with the late task', async ({ request }) => {
  const made = await checkout({ status: 'expired', expiresInMinutes: -30 })
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await tasksOf(made)).toContain(taskTitle('late', await numberOf(made)))
  expect(await rowOf(made.id)).toMatchObject({ status: 'completed' })
})

test('a second payment for an order that exists, through another session: paid_twice with the refund task; the order is not touched', async ({ request }) => {
  const made = await checkout()
  expect(await deliver(request, completed(made).body)).toBe(200)
  const before = await orderOf(made)
  const again = completed(made, {}, { sessionId: `cs_test_e2eTwice${unique()}`, intent: `pi_e2ePaidTwice${unique()}` })
  expect(await deliver(request, again.body)).toBe(200)
  expect(await orderOf(made)).toEqual(before)
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
  expect(await eventRow(again.id)).toMatchObject({ outcome: 'paid_twice', order: made.orderId })
  expect(await tasksOf(made)).toContain(personTaskTitle('refund', Number(before.number)))
})

test('a payment naming a checkout that does not exist: recorded, no order, one task however many times; no project', async ({ request }) => {
  const intent = `pi_e2ePaidUnknown${unique()}`
  intents.push(intent)
  const made: Made = { id: crypto.randomUUID(), orderId: crypto.randomUUID(), projectId: crypto.randomUUID(), token: newStatusToken(), session: `cs_test_e2ePaid${unique()}`, intent, subtotal: 40_000, delivery: 'ship' }
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await eventRow(paid.id)).toEqual({ type: 'checkout.session.completed', object: made.session, order: null, outcome: 'no_checkout' })
  expect(await count('orders', 'id', made.orderId)).toBe(0)
  const other = completed(made)
  expect(await deliver(request, other.body)).toBe(200)
  expect(Number((await database()`select count(*)::int as n from tasks where title = ${unknownCheckoutTitle(intent)} and project_id is null`)[0].n)).toBe(1)
})

test('async payment failed and an unpaid completion for a checkout: recorded, nothing else', async ({ request }) => {
  const made = await checkout()
  const failed = eventBody('checkout.session.async_payment_failed', sessionOf(made, { payment_status: 'unpaid' }))
  const unpaid = eventBody('checkout.session.completed', sessionOf(made, { payment_status: 'unpaid' }))
  expect(await deliver(request, failed.body)).toBe(200)
  expect(await deliver(request, unpaid.body)).toBe(200)
  expect(await eventRow(failed.id)).toMatchObject({ outcome: 'ignored' })
  expect(await eventRow(unpaid.id)).toMatchObject({ outcome: 'ignored' })
  expect(await rowOf(made.id)).toMatchObject({ status: 'open', done: false })
  expect(await count('orders', 'checkout_id', made.id)).toBe(0)
})

test('an expiry: the current session closes an open row whose time is up; an old session\'s does not; one after completion changes nothing; one for a row whose time is not up (a replacement) does not', async ({ request }) => {
  const due = await checkout({ expiresInMinutes: -10 })
  const old = expired(due, `cs_test_e2eOlder${unique()}`)
  expect(await deliver(request, old.body)).toBe(200)
  expect(await rowOf(due.id)).toMatchObject({ status: 'open' })
  expect(await eventRow(old.id)).toMatchObject({ outcome: 'ignored' })
  const current = expired(due)
  expect(await deliver(request, current.body)).toBe(200)
  expect(await rowOf(due.id)).toMatchObject({ status: 'expired' })
  expect(await eventRow(current.id)).toMatchObject({ outcome: 'expired' })

  const replacing = await checkout({ expiresInMinutes: 240 })
  expect(await deliver(request, expired(replacing).body)).toBe(200)
  expect(await rowOf(replacing.id)).toMatchObject({ status: 'open' })

  const paid = await checkout({ expiresInMinutes: -10 })
  expect(await deliver(request, completed(paid).body)).toBe(200)
  const late = expired(paid)
  expect(await deliver(request, late.body)).toBe(200)
  expect(await rowOf(paid.id)).toMatchObject({ status: 'completed', done: true })
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'ignored' })
  expect((await orderOf(paid)).paid).toBe(true)
})

test('an expiry never touches an order, and one for a checkout that does not exist is recorded no_checkout', async ({ request }) => {
  const ghost: Made = { id: crypto.randomUUID(), orderId: crypto.randomUUID(), projectId: crypto.randomUUID(), token: newStatusToken(), session: `cs_test_e2ePaid${unique()}`, intent: 'pi_none', subtotal: 1, delivery: 'ship' }
  const gone = expired(ghost)
  expect(await deliver(request, gone.body)).toBe(200)
  expect(await eventRow(gone.id)).toMatchObject({ outcome: 'no_checkout' })
})

/** A refund event for a charge naming an order, `created` seconds ago. */
const refund = (intent: string, orderId: string | null, cents: number, ago = 0) =>
  eventBody('charge.refunded', { id: `ch_e2ePaid${unique()}`, object: 'charge', currency: 'usd', amount: 71_500, amount_refunded: cents, refunded: false, payment_intent: intent, metadata: orderId === null ? {} : { order_id: orderId } }, { created: Math.floor(Date.now() / 1000) - ago })
const dispute = (intent: string, ago = 0) =>
  eventBody('charge.dispute.created', { id: `du_e2ePaid${unique()}`, object: 'dispute', currency: 'usd', amount: 71_500, charge: 'ch_e2ePaidX', payment_intent: intent, status: 'needs_response' }, { created: Math.floor(Date.now() / 1000) - ago })

test('a refund that comes before the order exists waits (503, nothing recorded) and applies once the order is made', async ({ request }) => {
  const made = await checkout()
  const early = refund(made.intent, made.orderId, 5_000)
  expect(await deliver(request, early.body)).toBe(503)
  expect(await eventRow(early.id)).toBeUndefined()
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await deliver(request, early.body)).toBe(200)
  expect(await eventRow(early.id)).toMatchObject({ outcome: 'refunded', order: made.orderId })
  expect(Number((await database()`select refunded_cents as n from orders where id = ${made.orderId}`)[0].n)).toBe(5_000)
})

test('a refund naming a checkout that was ended waits too, and one naming nothing we know does not', async ({ request }) => {
  const ended = await checkout({ status: 'expired' })
  expect(await deliver(request, refund(ended.intent, ended.orderId, 100).body)).toBe(503)
  const unknown = refund(`pi_e2ePaid${unique()}`, crypto.randomUUID(), 100)
  expect(await deliver(request, unknown.body)).toBe(200)
  expect(await eventRow(unknown.id)).toMatchObject({ outcome: 'no_order' })
})

const looseAhead = async (intent: string) => (await database()`select completed_at is not null as done, title from tasks where title = ${refundAheadTitle(intent)} and notes = ${refundAheadNotes(intent)} and project_id is null`).map((row) => Boolean(row.done))
const keptAhead = async (intent: string) => (await database()`select type, object_id as cents, order_id as "order", outcome from stripe_events where id = ${refundAheadId(intent)}`)[0]
const moneyOf = async (made: Made) => (await database()`select paid_day is not null as paid, paid_via as via, stripe_paid_cents as took, refunded_cents as refunded, cancelled_at is not null as cancelled from orders where id = ${made.orderId}`)[0]

test('a refund in full recorded more than an hour before the checkout\'s paid event: kept with one task; the order is then MADE refunded in full, never paid in full, and its confirmation is one the send refuses', async ({ request }) => {
  const made = await checkout()
  const total = made.subtotal + 1500
  // After the hour nothing waits: the refund is recorded, kept for the payment, and the owner told once (sent twice at once, then again)
  const early = refund(made.intent, made.orderId, total, 2 * 60 * 60)
  expect(await Promise.all([deliver(request, early.body), deliver(request, early.body)])).toEqual([200, 200])
  expect(await deliver(request, refund(made.intent, made.orderId, 5_000, 2 * 60 * 60).body)).toBe(200)
  expect(await eventRow(early.id)).toMatchObject({ outcome: 'refund_ahead', order: null })
  expect(await keptAhead(made.intent)).toEqual({ type: 'refund_ahead', cents: String(total), order: null, outcome: 'refund_ahead' })
  expect(await looseAhead(made.intent)).toEqual([false])
  expect(await count('orders', 'id', made.orderId)).toBe(0)
  // The title names the payment by its last characters only; the notes hold its whole id, which the task is found by
  const [loose] = await database()`select title, notes from tasks where title = ${refundAheadTitle(made.intent)} and notes = ${refundAheadNotes(made.intent)}`
  expect(String(loose.title)).not.toContain(made.intent)
  expect(String(loose.notes)).toContain(made.intent)

  // The paid event's retry makes the order, twice at once with its sister event: one order, refunded from its first row
  const paid = completed(made)
  expect(await Promise.all([deliver(request, paid.body), deliver(request, paid.body), deliver(request, succeeded(made).body)])).toEqual([200, 200, 200])
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
  const money = await moneyOf(made)
  expect(money).toEqual({ paid: true, via: 'stripe', took: total, refunded: total, cancelled: false })
  // Paid by Stripe and all of it refunded: the state the order page and the website's order page show as Refunded (orderStateOf, its own unit tests)
  // Its build tasks as an order refunded in full after its payment keeps them, one task saying what happened, the loose one finished
  const number = await numberOf(made)
  expect(await tasksOf(made)).toEqual([`Build 2 × ${PREFIX}Shelf, Oak`, `Build ${PREFIX}Stool`, personTaskTitle('refunded_ahead', number)].sort())
  expect(await looseAhead(made.intent)).toEqual([true])
  expect(await keptAhead(made.intent)).toEqual({ type: 'refund_ahead', cents: String(total), order: made.orderId, outcome: 'refunded' })
  // The confirmation row is queued as always (the batch sends nothing). The send refuses it for an order refunded in full: buildOrderEmail,
  // proven in src/mail/orderMail.test.ts (its module cannot be loaded by a browser spec)
  expect(await emailsOf(made)).toEqual([{ kind: 'confirmation', to: EMAIL, status: 'queued', sent: false }])

  // The refund again, now that the order exists: stale, nothing more
  const again = refund(made.intent, made.orderId, total)
  expect(await deliver(request, again.body)).toBe(200)
  expect(await eventRow(again.id)).toMatchObject({ outcome: 'stale', order: made.orderId })
  expect(await moneyOf(made)).toEqual(money)
  expect((await tasksOf(made)).filter((title) => title === personTaskTitle('refunded_ahead', number))).toHaveLength(1)
})

test('a part refund ahead of a checkout\'s order is on the order when it is made; a refund ahead naming a checkout that was ended is kept too; one naming nothing we know keeps nothing', async ({ request }) => {
  const made = await checkout()
  expect(await deliver(request, refund(made.intent, made.orderId, 5_000, 2 * 60 * 60).body)).toBe(200)
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await moneyOf(made)).toMatchObject({ paid: true, took: made.subtotal + 1500, refunded: 5_000 })
  expect(await looseAhead(made.intent)).toEqual([true])

  const ended = await checkout({ status: 'expired' })
  const late = refund(ended.intent, ended.orderId, 100, 2 * 60 * 60)
  expect(await deliver(request, late.body)).toBe(200)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'refund_ahead', order: null })
  expect(await looseAhead(ended.intent)).toEqual([false])

  const unknownIntent = `pi_e2ePaid${unique()}`
  intents.push(unknownIntent)
  const unknown = refund(unknownIntent, crypto.randomUUID(), 100, 2 * 60 * 60)
  expect(await deliver(request, unknown.body)).toBe(200)
  expect(await eventRow(unknown.id)).toMatchObject({ outcome: 'no_order', order: null })
  expect(await keptAhead(unknownIntent)).toBeUndefined()
  expect(await looseAhead(unknownIntent)).toEqual([])
  // A refund of a second payment for an order that exists (its checkout completed): as before, matching no order, nothing kept
  const second = `pi_e2ePaidTwice${unique()}`
  intents.push(second)
  const duplicate = refund(second, made.orderId, 100, 2 * 60 * 60)
  expect(await deliver(request, duplicate.body)).toBe(200)
  expect(await eventRow(duplicate.id)).toMatchObject({ outcome: 'no_order', order: null })
  expect(await keptAhead(second)).toBeUndefined()
})

test('a second payment for a checkout\'s order that was refunded before it was recorded: paid_twice with no task to refund it, its loose task finished and its kept refund closed', async ({ request }) => {
  const made = await checkout()
  const total = made.subtotal + 1500
  const second = { sessionId: `cs_test_e2eTwice${unique()}`, intent: `pi_e2ePaidTwice${unique()}` }
  intents.push(second.intent)
  // The second payment's refund comes first, while the checkout has no order yet: kept ahead
  expect(await deliver(request, refund(second.intent, made.orderId, total, 2 * 60 * 60).body)).toBe(200)
  expect(await looseAhead(second.intent)).toEqual([false])
  // The checkout's own payment makes the order, untouched by another payment's refund
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await moneyOf(made)).toMatchObject({ paid: true, took: total, refunded: null })
  expect(await keptAhead(second.intent)).toMatchObject({ outcome: 'refund_ahead', order: null })
  // The second payment's event: recorded, nothing to refund, the kept refund closed with the order
  const again = completed(made, {}, second)
  expect(await deliver(request, again.body)).toBe(200)
  expect(await eventRow(again.id)).toMatchObject({ outcome: 'paid_twice', order: made.orderId })
  expect(await tasksOf(made)).not.toContain(personTaskTitle('refund', Number(await numberOf(made))))
  expect(await looseAhead(second.intent)).toEqual([true])
  expect(await keptAhead(second.intent)).toEqual({ type: 'refund_ahead', cents: String(total), order: made.orderId, outcome: 'paid_twice' })
  expect(await moneyOf(made)).toMatchObject({ paid: true, took: total, refunded: null })
})

test('a checkout\'s refund and its paid event sent together after an outage, in either order: the order always ends refunded in full', async ({ request }) => {
  for (let round = 0; round < 4; round++) {
    const made = await checkout()
    const total = made.subtotal + 1500
    const sends = [refund(made.intent, made.orderId, total, 2 * 60 * 60), completed(made)]
    if (round % 2 === 1) sends.reverse()
    expect(await Promise.all(sends.map((one) => deliver(request, one.body)))).toEqual([200, 200])
    expect(await moneyOf(made)).toMatchObject({ paid: true, took: total, refunded: total })
    expect((await keptAhead(made.intent))?.outcome ?? 'refunded').toBe('refunded')
  }
})

test('a dispute that finds no order: recorded, and one task for the owner naming the payment by its last characters', async ({ request }) => {
  const intent = `pi_e2ePaidOrphan${unique()}`
  intents.push(intent)
  const first = dispute(intent, 2 * 60 * 60)
  expect(await deliver(request, first.body)).toBe(200)
  expect(await eventRow(first.id)).toMatchObject({ outcome: 'no_order', order: null })
  expect(await deliver(request, dispute(intent, 2 * 60 * 60).body)).toBe(200)
  const tasks = await database()`select title, project_id from tasks where title = ${orphanDisputeTitle(intent)}`
  expect(tasks).toHaveLength(1)
  expect(tasks[0].project_id).toBeNull()
  expect(String(tasks[0].title)).not.toContain(intent)
})

test('a dispute that comes while a checkout is open and unpaid waits for its payment, then lands on the order', async ({ request }) => {
  const made = await checkout()
  const early = dispute(made.intent)
  expect(await deliver(request, early.body)).toBe(503)
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await deliver(request, early.body)).toBe(200)
  expect(await eventRow(early.id)).toMatchObject({ outcome: 'disputed', order: made.orderId })
  expect(await tasksOf(made)).toContain(personTaskTitle('dispute', Number(await numberOf(made))))
})

test('the batch never sends anything: no email is sent or marked sent', async ({ request }) => {
  const made = await checkout()
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await emailsOf(made)).toEqual([{ kind: 'confirmation', to: EMAIL, status: 'queued', sent: false }])
})

/** Runs one statement of the batch on its own, and the Postgres code it fails with (null: it did not fail). */
async function codeOf(statement: SQL): Promise<string | null> {
  const { sql: text, params } = new PgDialect().sqlToQuery(statement)
  try {
    await database().query(text, params)
    return null
  } catch (error) {
    return (error as { code?: string }).code ?? 'no code'
  }
}

test('the guard: passes while the row is as it was read, and fails with the code the handler reads again on once it is not (or is gone, or has appeared)', async () => {
  const made = await checkout()
  const [row] = await database()`select updated_at::text as marker from checkouts where id = ${made.id}`
  expect(await codeOf(rowUnchanged(made.id, row.marker as string))).toBeNull()
  expect(await codeOf(rowUnchanged(made.id, '2000-01-01 00:00:00+00'))).toBe(CHANGED)
  expect(await codeOf(rowUnchanged(crypto.randomUUID(), row.marker as string))).toBe(CHANGED)
  // A row that was not there when read must not be there now
  expect(await codeOf(rowUnchanged(crypto.randomUUID(), null))).toBeNull()
  expect(await codeOf(rowUnchanged(made.id, null))).toBe(CHANGED)
  // And a change that moves the marker (every writer's rule) makes the old one fail
  await database()`update checkouts set updated_at = updated_at + interval '1 microsecond' where id = ${made.id}`
  expect(await codeOf(rowUnchanged(made.id, row.marker as string))).toBe(CHANGED)
})

const dialect = new PgDialect()
/** What the tasks without a project say, by the exact title. */
const looseTasks = async (title: string) => Number((await database()`select count(*)::int as n from tasks where title = ${title} and project_id is null`)[0].n)

test('the guard in place: the row changes between the handler\'s read and its batch, the batch fails closed, the handler reads again and makes exactly one correct order', async () => {
  const made = await checkout()
  const paid = JSON.parse(completed(made).body) as { id: string; type: string; created: number; livemode: boolean; data: { object: unknown } }
  const sql = database()
  let reads = 0
  let attempts = 0
  const readCheckout = async (id: string) => {
    const read = dialect.sqlToQuery(readStatement(id))
    const [found] = await sql.query(read.sql, read.params)
    reads += 1
    // Another writer of the row, after the first read (every writer moves the marker)
    if (reads === 1) await sql`update checkouts set updated_at = clock_timestamp() where id = ${id}`
    const row = checkoutRowOf(found)
    return row === null ? ('unreadable' as const) : { row, projectId: made.projectId }
  }
  const run = async (batch: EventBatch) => {
    attempts += 1
    const answers = await sql.transaction((txn) => batch.statements.map((one) => { const q = dialect.sqlToQuery(one); return txn.query(q.sql, q.params) }))
    return { handled: String(answers[batch.recordAt][0].outcome) as 'paid', number: Number(answers[batch.numberAt!][0].number) }
  }
  const result = await fulfilCheckoutEvent(paid, made.id, { buildOwnerId: async () => null, leadTimeDays: async () => 30, now: () => new Date(), readCheckout, isChanged: (error) => (error as { code?: string }).code === CHANGED }, run, { id: paid.id, type: paid.type, objectId: made.session })
  expect(reads).toBe(2)
  expect(attempts).toBe(2)
  expect(result.handled).toBe('paid')
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
  expect(await itemsOf(made)).toHaveLength(2)
  expect(await buildTasks(made)).toBe(2)
  expect(await emailsOf(made)).toHaveLength(1)
  expect(await count('stripe_events', 'id', paid.id)).toBe(1)
  expect(await rowOf(made.id)).toMatchObject({ status: 'completed', done: true })
})

test('a second payment, and the same payment\'s other event, leave the email rows and the checkout as the first left them', async ({ request }) => {
  const made = await checkout()
  expect(await deliver(request, completed(made).body)).toBe(200)
  const first = { row: await database()`select stripe_payment_intent_id as intent, completed_at::text as at, updated_at::text as marker from checkouts where id = ${made.id}`, emails: await emailsOf(made) }
  expect(first.emails).toHaveLength(1)
  for (const again of [succeeded(made), completed(made, {}, { sessionId: `cs_test_e2eTwice${unique()}`, intent: `pi_e2ePaidTwice${unique()}` })]) {
    expect(await deliver(request, again.body)).toBe(200)
    expect(await emailsOf(made)).toEqual(first.emails)
    expect(await count('order_emails', 'order_id', made.orderId)).toBe(1)
    expect(await database()`select stripe_payment_intent_id as intent, completed_at::text as at, updated_at::text as marker from checkouts where id = ${made.id}`).toEqual(first.row)
  }
})

test('the expiry\'s slack at its edges: four minutes before the row\'s time closes it, six does not, a row already past does', async ({ request }) => {
  for (const [minutes, closed] of [[4, true], [6, false], [-30, true]] as const) {
    const made = await checkout({ expiresInMinutes: minutes })
    const event = expired(made)
    expect(await deliver(request, event.body)).toBe(200)
    expect(await rowOf(made.id), `${minutes} minutes`).toMatchObject({ status: closed ? 'expired' : 'open' })
    expect(await eventRow(event.id)).toMatchObject({ outcome: closed ? 'expired' : 'ignored' })
  }
})

test('two events for one payment of a checkout that does not exist, at once: one task', async ({ request }) => {
  const intent = `pi_e2ePaidRace${unique()}`
  intents.push(intent)
  const made: Made = { id: crypto.randomUUID(), orderId: crypto.randomUUID(), projectId: crypto.randomUUID(), token: newStatusToken(), session: `cs_test_e2ePaid${unique()}`, intent, subtotal: 40_000, delivery: 'ship' }
  const events = [completed(made), succeeded(made), completed(made)]
  expect(await Promise.all(events.map((event) => deliver(request, event.body)))).toEqual([200, 200, 200])
  expect(await looseTasks(unknownCheckoutTitle(intent))).toBe(1)
})

test('two disputes for one payment with no order, at once: one task', async ({ request }) => {
  const intent = `pi_e2ePaidDisputes${unique()}`
  intents.push(intent)
  expect(await Promise.all([1, 2, 3].map(() => deliver(request, dispute(intent, 2 * 60 * 60).body)))).toEqual([200, 200, 200])
  expect(await looseTasks(orphanDisputeTitle(intent))).toBe(1)
})

const PARTS: { part: string; over: (made: Made) => Record<string, unknown>; flags: Flag[]; email?: boolean }[] = [
  { part: 'total_details', over: () => ({ total_details: 'broken' }), flags: ['amount'] },
  { part: 'amount_subtotal', over: () => ({ amount_subtotal: 'broken' }), flags: ['lines'] },
  { part: 'shipping_cost', over: () => ({ shipping_cost: 'broken' }), flags: ['amount', 'delivery'] },
  { part: 'collected_information', over: () => ({ collected_information: 'broken' }), flags: ['delivery'] },
  { part: 'customer_details', over: () => ({ customer_details: 'broken' }), flags: ['no_email'], email: false },
]
for (const { part, over, flags, email } of PARTS) {
  test(`a paid session whose ${part} cannot be read still makes its order, with the matching task${email === false ? ' and no confirmation' : ''}`, async ({ request }) => {
    const made = await checkout()
    const paid = completed(made, over(made))
    expect(await deliver(request, paid.body)).toBe(200)
    const number = await numberOf(made)
    expect(await tasksOf(made)).toEqual([...flags.map((flag) => taskTitle(flag, number)), `Build 2 × ${PREFIX}Shelf, Oak`, `Build ${PREFIX}Stool`].sort())
    expect((await eventRow(paid.id))?.outcome).toBe(flags.includes('no_email') ? 'paid' : 'paid_differs')
    expect((await orderOf(made)).paid).toBe(true)
    expect(await emailsOf(made)).toHaveLength(email === false ? 0 : 1)
  })
}

test('a paid session whose core cannot be read is recorded unreadable with a task naming its payment, makes no order and is never ignored', async ({ request }) => {
  const made = await checkout()
  const broken = completed(made, { amount_total: null })
  expect(await deliver(request, broken.body)).toBe(200)
  expect(await eventRow(broken.id)).toMatchObject({ outcome: 'unreadable', order: made.orderId })
  expect(await count('orders', 'checkout_id', made.id)).toBe(0)
  expect(await rowOf(made.id)).toMatchObject({ status: 'open', done: false })
  expect(await looseTasks(unreadablePaymentTitle({ kind: 'Payment', id: made.intent }))).toBe(1)
  // The same payment's other event, readable, still makes its order
  expect(await deliver(request, succeeded(made).body)).toBe(200)
  expect(await count('orders', 'checkout_id', made.id)).toBe(1)
})

test('a session paid for other lines of the SAME price than the row holds (only the hash in its metadata says so): the order is made and paid, with one task; the row\'s own hash, or none, raises nothing', async ({ request }) => {
  const rowLines = [line(), line({ title: `${PREFIX}Stool`, variantTitle: 'Default Title', quantity: 1, unitCents: 10_000 })]
  // The same shelf in another finish: every amount Stripe took is the row's
  const otherLines = [line({ variantTitle: 'Walnut' }), rowLines[1]]
  const naming = (made: Made, hash: string | undefined) => ({ metadata: { order_id: made.orderId, checkout_id: made.id, ...(hash === undefined ? {} : { lines_hash: hash }) } })

  const other = await checkout({ lines: rowLines })
  const paid = completed(other, naming(other, linesHash(otherLines)))
  expect(await deliver(request, paid.body)).toBe(200)
  // Never a dropped payment, and the money is the order's: paid, not paid_differs
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid', order: other.orderId })
  expect(await orderOf(other)).toMatchObject({ paid: true, via: 'stripe', took: other.subtotal + 1500 })
  expect(await buildTasks(other)).toBe(2)
  const title = taskTitle('other_lines', await numberOf(other))
  expect(title).toBe(`Order ${orderNumber(await numberOf(other))}: the lines paid for in Stripe are not the order's lines. The amounts match. Check them in Stripe before building.`)
  expect((await tasksOf(other)).filter((one) => !one.startsWith('Build'))).toEqual([title])
  // Stripe's second event for the same payment adds no second task
  expect(await deliver(request, succeeded(other).body)).toBe(200)
  expect((await tasksOf(other)).filter((one) => one === title)).toHaveLength(1)

  // The row's own hash: nothing to say
  const same = await checkout({ lines: rowLines })
  expect(await deliver(request, completed(same, naming(same, linesHash(rowLines))).body)).toBe(200)
  expect((await tasksOf(same)).filter((one) => !one.startsWith('Build'))).toEqual([])
  // No hash (a session made before it was written), or something that is not one: judged by the subtotal, as before
  for (const hash of [undefined, 'not a hash']) {
    const before = await checkout({ lines: rowLines })
    const event = completed(before, naming(before, hash))
    expect(await deliver(request, event.body)).toBe(200)
    expect(await eventRow(event.id)).toMatchObject({ outcome: 'paid' })
    expect((await tasksOf(before)).filter((one) => !one.startsWith('Build'))).toEqual([])
  }
})

test('a checkout completed with no payment required ($0) is never ignored: recorded unreadable with a task naming its session, no order, the row left open', async ({ request }) => {
  const made = await checkout()
  const free = completed(made, { payment_status: 'no_payment_required', payment_intent: null, amount_total: 0 })
  const title = unreadablePaymentTitle({ kind: 'Checkout session', id: made.session })
  try {
    expect(await deliver(request, free.body)).toBe(200)
    expect(await eventRow(free.id)).toMatchObject({ outcome: 'unreadable', order: made.orderId })
    expect(await count('orders', 'checkout_id', made.id)).toBe(0)
    expect(await rowOf(made.id)).toMatchObject({ status: 'open', done: false })
    expect(await looseTasks(title)).toBe(1)
    // Stripe sending it again raises no second task
    expect(await deliver(request, free.body)).toBe(200)
    expect(await looseTasks(title)).toBe(1)
  } finally {
    await database()`delete from tasks where title = ${title} and project_id is null`
  }
})

test('a payment for a row the webhook cannot use (a link\'s, no lines, lines it cannot read): recorded unreadable_checkout with a task, 200, no order', async ({ request }) => {
  const sql = database()
  const rows = [
    await checkout(),
    await checkout(),
    await checkout(),
  ]
  await sql`update checkouts set kind = 'link' where id = ${rows[0].id}`
  await sql`update checkouts set lines = '[]'::jsonb where id = ${rows[1].id}`
  await sql`update checkouts set lines = '{"not":"lines"}'::jsonb where id = ${rows[2].id}`
  for (const made of rows) {
    const paid = completed(made)
    expect(await deliver(request, paid.body)).toBe(200)
    expect(await eventRow(paid.id)).toMatchObject({ outcome: 'unreadable_checkout', order: made.orderId })
    expect(await count('orders', 'checkout_id', made.id)).toBe(0)
    expect(await looseTasks(unusableCheckoutTitle(made.intent))).toBe(1)
    expect((await rowOf(made.id)).status).toBe('open')
  }
})

test('a row whose offers it cannot read, or whose offer has keys it does not know, is still a checkout: the first fails the delivery check, the second passes it', async ({ request }) => {
  const unknownKeys = await checkout({ offers: { ...OFFERS, options: [{ ...STANDARD, carrier: 'UPS', serviceToken: 'ups_ground' }, LOCAL] } })
  expect(await deliver(request, completed(unknownKeys).body)).toBe(200)
  expect(await tasksOf(unknownKeys)).toHaveLength(2)
  // The stored offers are as they were: the webhook never writes them
  expect((await database()`select offers from checkouts where id = ${unknownKeys.id}`)[0].offers).toEqual({ ...OFFERS, options: [{ ...STANDARD, carrier: 'UPS', serviceToken: 'ups_ground' }, LOCAL] })
  const unreadable = await checkout({ offers: { options: 'x' } })
  expect(await deliver(request, completed(unreadable).body)).toBe(200)
  expect(await tasksOf(unreadable)).toContain(taskTitle('delivery', await numberOf(unreadable)))
})

test('the recipient is the name Stripe holds from the shipping details, with no task for a name alone', async ({ request }) => {
  const made = await checkout()
  const paid = completed(made, { collected_information: { shipping_details: { name: `${PREFIX}Renamed At Stripe`, address: { ...ADDRESS, line2: null } } } })
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderOf(made)).toMatchObject({ name: `${PREFIX}Renamed At Stripe` })
  expect((await orderOf(made)).ship_to).toMatchObject({ name: `${PREFIX}Renamed At Stripe`, phone: '512-555-0100' })
  expect(await tasksOf(made)).toHaveLength(2)
})
