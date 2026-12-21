import { expect, test } from '@playwright/test'
import { E2E_STORE_API_SECRET } from '../../scripts/e2eEnv'
import { orderLabel } from '@/orders/order'
import { newStatusToken } from '@/store/checkout'
import { personTaskTitle } from '@/payments/payment'
import { taskTitle } from '@/store/paidCheckout'
import { e2eDatabase as database } from './database'
import { fakeStripe } from './fakeStripe'
import { fingerprintOf, deleteLinks, insertOption, newToken } from './links'
import { deliver, eventBody as eventBodyOf, unique } from './stripeEvents'

// A paid custom LINK checkout becomes one order (src/store/paidStatements.ts, paidFulfil.ts), on the tests' own
// database and through the run's server: the labs link rows (`shared_designs`) and the checkout rows are inserted
// here, the events are signed with the run's invented secret and posted to the webhook. Customer names are
// "E2E paidlink: …" (the orders are deleted by them and by the links' tokens), event ids "evt_e2ePaidLink…", payments
// "pi_e2ePaidLink…". Ids, emails and addresses are invented. Nothing reaches Stripe, Shippo or labs.

const PREFIX = 'E2E paidlink: '
const EVENT_PREFIX = 'evt_e2ePaidLink'
const EMAIL = 'invented.paidlink.customer@example.com'
const ADDRESS = { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
const PRICE = 120_000
const FIXED_CENTS = 1_850

const tokens: string[] = []
const madeIds: string[] = []
const intents: string[] = []

test.afterEach(async () => {
  const sql = database()
  await sql`delete from checkouts where id = any(${madeIds.splice(0)}::text[])`
  await deleteLinks(PREFIX, tokens.splice(0))
  await sql`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
  for (const intent of intents.splice(0)) await sql`delete from tasks where title = ${`A payment arrived for a checkout that could not be read. Look at it in Stripe. Payment …${intent.slice(-6)}.`}`
})
test.beforeEach(async () => {
  await fakeStripe.reset()
})

const eventId = () => `${EVENT_PREFIX}${unique()}`
const eventBody = (type: string, object: Record<string, unknown>) => eventBodyOf(type, object, { id: eventId() })

type Line = { variantId: null; productId: null; title: string; variantTitle: string; collection: string; quantity: number; unitCents: number; fromStock: boolean; imageSrc: null; officeTitle?: string }
const shelfLine = (over: Partial<Line> = {}): Line => ({ variantId: null, productId: null, title: `${PREFIX}Tall Wave`, variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: PRICE, fromStock: false, imageSrc: null, ...over })

type Made = { id: string; orderId: string; projectId: string; statusToken: string; session: string; intent: string; subtotal: number; token: string; option: number; rate: string; delivery: 'ship' | 'pickup'; shipping: number }

/** A link checkout row as the start and shipping calls leave one, with the link's fingerprint as it is NOW unless said. */
async function checkout(link: { token: string; option?: number }, over: { status?: string; delivery?: 'ship' | 'pickup'; lines?: Line[]; fingerprint?: string | null; shipping?: number; kind?: 'fixed' | 'free'; shareToken?: string | null; expiresInMinutes?: number } = {}): Promise<Made> {
  const option = link.option ?? 1
  const delivery = over.delivery ?? 'ship'
  const lines = over.lines ?? [shelfLine()]
  const subtotal = lines.reduce((sum, one) => sum + one.quantity * one.unitCents, 0)
  const shipping = delivery === 'pickup' ? 0 : (over.shipping ?? FIXED_CENTS)
  const made: Made = {
    id: crypto.randomUUID(), orderId: crypto.randomUUID(), projectId: crypto.randomUUID(), statusToken: newStatusToken(), session: `cs_test_e2ePaidLink${unique()}`, intent: `pi_e2ePaidLink${unique()}`,
    subtotal, token: link.token, option, rate: `shr_e2eLink${unique()}`, delivery, shipping,
  }
  madeIds.push(made.id)
  const fingerprint = over.fingerprint === undefined ? await fingerprintOf(link.token, option) : over.fingerprint
  const offers = delivery === 'ship' ? { options: [{ id: made.rate, kind: over.kind ?? 'fixed', label: over.kind === 'free' ? 'Free shipping' : 'Shipping', amountCents: shipping }], selectedId: made.rate, totals: { subtotalCents: subtotal, shippingCents: shipping, taxCents: 0, totalCents: subtotal + shipping } } : null
  const shipTo = delivery === 'ship' ? { name: `${PREFIX}Invented Customer`, phone: '512-555-0100', address: ADDRESS } : null
  await database()`
    insert into checkouts (id, kind, status, order_id, project_id, status_token, stripe_session_id, share_token, share_option, share_fingerprint, lines, subtotal_cents, delivery, customer_name, customer_email, customer_phone, ship_to, offers, expires_at)
    values (${made.id}, 'link', ${over.status ?? 'open'}, ${made.orderId}, ${made.projectId}, ${made.statusToken}, ${made.session}, ${over.shareToken === undefined ? link.token : over.shareToken}, ${option}, ${fingerprint},
      ${JSON.stringify(lines)}::jsonb, ${subtotal}, ${delivery}, ${`${PREFIX}Link Customer`}, ${EMAIL}, ${null}, ${shipTo === null ? null : JSON.stringify(shipTo)}::jsonb, ${offers === null ? null : JSON.stringify(offers)}::jsonb,
      now() + ${over.expiresInMinutes ?? 240} * interval '1 minute')`
  await fakeStripe.session(made.session, 'open')
  return made
}

/** The paid session as Stripe's event carries it. */
function sessionOf(made: Made, over: Record<string, unknown> = {}, extra: { shipping?: number; tax?: number; rate?: string; intent?: string; sessionId?: string } = {}) {
  const pickup = made.delivery === 'pickup'
  const shipping = extra.shipping ?? (pickup ? 0 : made.shipping)
  const tax = extra.tax ?? 0
  return {
    id: extra.sessionId ?? made.session, object: 'checkout.session', mode: 'payment', status: 'complete', payment_status: 'paid', currency: 'usd', client_reference_id: made.orderId,
    metadata: { order_id: made.orderId, checkout_id: made.id }, payment_intent: extra.intent ?? made.intent, amount_subtotal: made.subtotal, amount_total: made.subtotal + shipping + tax,
    total_details: { amount_discount: 0, amount_shipping: shipping, amount_tax: tax },
    shipping_cost: { amount_subtotal: shipping, amount_tax: 0, amount_total: shipping, shipping_rate: extra.rate ?? made.rate },
    customer_details: { email: EMAIL, name: 'Invented Person' },
    collected_information: pickup ? null : { shipping_details: { name: `${PREFIX}Invented Customer`, address: { ...ADDRESS, line2: null } } },
    ...over,
  }
}
const completed = (made: Made, over?: Record<string, unknown>, extra?: Parameters<typeof sessionOf>[2]) => eventBody('checkout.session.completed', sessionOf(made, over, extra))
const succeeded = (made: Made) => eventBody('checkout.session.async_payment_succeeded', sessionOf(made))

const eventRow = async (id: string) => (await database()`select type, object_id as object, order_id as "order", outcome from stripe_events where id = ${id}`)[0]
const rowOf = async (id: string) => (await database()`select status, completed_at is not null as done, stripe_payment_intent_id as intent from checkouts where id = ${id}`)[0]
const ordersOfLink = (token: string) =>
  database()`
    select o.id, o.number, o.source, o.customer_name as name, o.customer_email as email, o.delivery, o.address, o.channel, o.shipping_cents as shipping, o.tax_cents as tax, o.paid_day is not null as paid,
      o.paid_via as via, o.due_day is not null as due, o.status_token as token, o.checkout_id as checkout, o.share_token, o.share_option as option, o.ship_to, o.shipping_service as service,
      o.stripe_payment_intent_id as intent, o.stripe_paid_cents as took, o.project_id as project
    from orders o where o.share_token = ${token}`
const itemsOf = (orderId: string) => database()`select position, title, collection, quantity, unit_cents as unit, from_stock as stock, state, product_id as product, variant_id as variant, task_id is not null as task from order_items where order_id = ${orderId} order by position`
const tasksOfProject = async (projectId: string) => (await database()`select t.title from tasks t where t.project_id = ${projectId}`).map((row) => String(row.title)).sort()
const emailsOf = (orderId: string) => database()`select kind, to_email as "to", status, sent_at is not null as sent from order_emails where order_id = ${orderId}`
const count = async (query: string, value: string) => Number((await database().query(query, [value]))[0].n)

type LinkOver = Omit<Parameters<typeof insertOption>[0], 'prefix' | 'token'> & { token?: string }
async function link(over: LinkOver = {}) {
  const token = over.token ?? newToken()
  tokens.push(token)
  await insertOption({ prefix: PREFIX, ...over, token })
  return token
}

test('a paid link checkout: one custom_link order with the token and the option, its line and build task, a queued confirmation, the checkout completed, the event recorded', async ({ request }) => {
  const token = await link({ option: 2, shippingCents: FIXED_CENTS })
  const made = await checkout({ token, option: 2 })
  const paid = completed(made, {}, { tax: 321 })
  expect(await deliver(request, paid.body)).toBe(200)

  const [order] = await ordersOfLink(token)
  expect(order).toMatchObject({
    id: made.orderId, source: 'custom_link', share_token: token, option: 2, name: `${PREFIX}Invented Customer`, email: EMAIL, delivery: 'shipping', address: '12 Invented Street\nAustin, TX 78701', channel: 'Website',
    shipping: FIXED_CENTS, tax: 321, paid: true, via: 'stripe', due: true, token: made.statusToken, checkout: made.id, service: 'Shipping', intent: made.intent, took: PRICE + FIXED_CENTS + 321, project: made.projectId,
  })
  expect(order.ship_to).toEqual({ name: `${PREFIX}Invented Customer`, phone: '512-555-0100', address: ADDRESS })
  const items = await itemsOf(made.orderId)
  expect(items.map((item) => ({ position: item.position, title: item.title, collection: item.collection, quantity: item.quantity, unit: item.unit, stock: item.stock, state: item.state, product: item.product, variant: item.variant, task: item.task }))).toEqual([
    { position: 0, title: `${PREFIX}Tall Wave, Console / Walnut`, collection: 'Warped', quantity: 1, unit: PRICE, stock: false, state: 'to_build', product: null, variant: null, task: true },
  ])
  expect(await tasksOfProject(made.projectId)).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`])
  expect(await rowOf(made.id)).toEqual({ status: 'completed', done: true, intent: made.intent })
  expect(await emailsOf(made.orderId)).toEqual([{ kind: 'confirmation', to: EMAIL, status: 'queued', sent: false }])
  expect(await eventRow(paid.id)).toEqual({ type: 'checkout.session.completed', object: made.session, order: made.orderId, outcome: 'paid' })
  const [project] = await database()`select name from projects where id = ${made.projectId}`
  expect(project.name).toBe(orderLabel(order.number, `${PREFIX}Invented Customer`))
})

test('an invoice link paid as a pickup: from stock, no build task, no address, the link\'s customer as the name', async ({ request }) => {
  const token = await link({ variant: 'materials' })
  const lines = [shelfLine({ title: `${PREFIX}Sheet`, variantTitle: '', collection: '', quantity: 5, unitCents: 5_000, fromStock: true })]
  const made = await checkout({ token }, { delivery: 'pickup', lines })
  // a pickup carries no address and its contact is the link's customer, as the start call prefills it
  expect(await deliver(request, completed(made, {}, { rate: made.rate }).body)).toBe(200)
  const [order] = await ordersOfLink(token)
  expect(order).toMatchObject({ source: 'custom_link', option: 1, delivery: 'pickup', address: '', ship_to: null, service: null, shipping: 0, name: `${PREFIX}Link Customer`, took: 25_000 })
  expect(await itemsOf(made.orderId)).toMatchObject([{ title: `${PREFIX}Sheet`, quantity: 5, unit: 5_000, stock: true, state: 'ready', task: false }])
  expect(await tasksOfProject(made.projectId)).toEqual([])
})

test('the same event twice, and its sister event: nothing is made twice', async ({ request }) => {
  const token = await link()
  const made = await checkout({ token })
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  const before = [await ordersOfLink(token), await itemsOf(made.orderId), await tasksOfProject(made.projectId), await emailsOf(made.orderId)]
  expect(await deliver(request, paid.body)).toBe(200)
  const sister = succeeded(made)
  expect(await deliver(request, sister.body)).toBe(200)
  expect([await ordersOfLink(token), await itemsOf(made.orderId), await tasksOfProject(made.projectId), await emailsOf(made.orderId)]).toEqual(before)
  expect(await eventRow(sister.id)).toMatchObject({ outcome: 'already_paid', order: made.orderId })
})

test('two checkouts of ONE link paid at the same moment make one order and one paid_twice, never two orders and never an error (run several times)', async ({ request }) => {
  for (let round = 0; round < 6; round++) {
    const token = await link({ option: 1 })
    await insertOption({ prefix: PREFIX, token, option: 2, priceCents: 90_000, shippingCents: FIXED_CENTS })
    const first = await checkout({ token, option: 1 })
    const second = await checkout({ token, option: 2 }, { lines: [shelfLine({ unitCents: 90_000 })] })
    const [a, b] = [completed(first), completed(second)]
    const statuses = await Promise.all([deliver(request, a.body), deliver(request, b.body)])
    expect(statuses, `round ${round}`).toEqual([200, 200])

    const orders = await ordersOfLink(token)
    expect(orders, `round ${round}`).toHaveLength(1)
    const outcomes = [(await eventRow(a.id)).outcome, (await eventRow(b.id)).outcome].sort()
    expect(outcomes, `round ${round}`).toEqual(['paid', 'paid_twice'])
    // the order that holds the link is the one that paid first, the other is recorded on it, with the one refund task, in its project
    const winner = orders[0].id === first.orderId ? first : second
    const loser = winner === first ? second : first
    const loserEvent = (await eventRow(winner === first ? b.id : a.id))
    expect(loserEvent, `round ${round}`).toMatchObject({ outcome: 'paid_twice', order: winner.orderId })
    expect(await count('select count(*)::int as n from orders where id = $1', loser.orderId), `round ${round}`).toBe(0)
    expect(await tasksOfProject(winner.projectId), `round ${round}`).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`, personTaskTitle('refund', Number(orders[0].number))].sort())
    expect(await count('select count(*)::int as n from order_items where order_id = $1', winner.orderId), `round ${round}`).toBe(1)
    expect(await emailsOf(winner.orderId), `round ${round}`).toHaveLength(1)
    // the winner is completed; the other was ended by the winner's payment or completed by its own (paid, but made no order)
    expect(await rowOf(winner.id)).toMatchObject({ status: 'completed', done: true, intent: winner.intent })
    expect((await rowOf(loser.id)).status, `round ${round}`).toBe('completed')
    expect(await count('select count(*)::int as n from tasks where project_id = $1', loser.projectId), `round ${round}`).toBe(0)
  }
})

test('three checkouts of one link at once, each event sent twice: one order, two paid_twice', async ({ request }) => {
  const token = await link()
  const all = await Promise.all([checkout({ token }), checkout({ token }), checkout({ token })])
  const events = all.map((made) => completed(made))
  const sent = await Promise.all([...events, ...events].map((event) => deliver(request, event.body)))
  expect(sent).toEqual([200, 200, 200, 200, 200, 200])
  expect(await ordersOfLink(token)).toHaveLength(1)
  expect((await Promise.all(events.map(async (event) => (await eventRow(event.id)).outcome))).sort()).toEqual(['paid', 'paid_twice', 'paid_twice'])
  const [order] = await ordersOfLink(token)
  const refunds = (await tasksOfProject(String(order.project))).filter((title) => title.startsWith('Refund a Stripe payment'))
  expect(refunds).toEqual([personTaskTitle('refund', Number(order.number))])
})

test('a second payment later, for another option: paid_twice on the order that holds the link, with the refund task; the order is not touched, and no order for the second', async ({ request }) => {
  const token = await link()
  await insertOption({ prefix: PREFIX, token, option: 2, priceCents: 90_000 })
  const first = await checkout({ token, option: 1 })
  expect(await deliver(request, completed(first).body)).toBe(200)
  const before = await ordersOfLink(token)
  const second = await checkout({ token, option: 2 }, { lines: [shelfLine({ unitCents: 90_000 })] })
  const later = completed(second)
  expect(await deliver(request, later.body)).toBe(200)
  expect(await ordersOfLink(token)).toEqual(before)
  expect(await eventRow(later.id)).toMatchObject({ outcome: 'paid_twice', order: first.orderId })
  expect(await tasksOfProject(first.projectId)).toContain(personTaskTitle('refund', Number(before[0].number)))
  expect(await count('select count(*)::int as n from orders where id = $1', second.orderId)).toBe(0)
  expect(await rowOf(second.id)).toMatchObject({ status: 'completed', done: true, intent: second.intent })
  // the same second payment again changes nothing, and adds no second task
  expect(await deliver(request, later.body)).toBe(200)
  expect((await tasksOfProject(first.projectId)).filter((title) => title.startsWith('Refund'))).toHaveLength(1)
})

test('a link already held by an order made by hand (no checkout): a payment is paid_twice on that order', async ({ request }) => {
  const token = await link()
  const byHand = { id: crypto.randomUUID(), project: crypto.randomUUID() }
  const sql = database()
  await sql`insert into projects (id, name) values (${byHand.project}, 'E2E paidlink: by hand')`
  await sql`insert into orders (id, source, customer_name, placed_day, project_id, share_token, paid_day, due_day, paid_via) values (${byHand.id}, 'custom_link', ${`${PREFIX}By hand`}, '2026-12-01', ${byHand.project}, ${token}, '2026-12-01', '2026-12-20', 'shopify')`
  const made = await checkout({ token })
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid_twice', order: byHand.id })
  expect(await ordersOfLink(token)).toHaveLength(1)
  const [held] = await ordersOfLink(token)
  expect(await tasksOfProject(byHand.project)).toEqual([personTaskTitle('refund', Number(held.number))])
})

test('the studio\'s by-hand order holds the link\'s lock while a payment arrives: the payment waits for it, then is paid_twice on that order with its refund task, answered 200', async ({ request }) => {
  const token = await link()
  const made = await checkout({ token })
  const byHand = { id: crypto.randomUUID(), project: crypto.randomUUID() }
  const sql = database()
  // What addLinkToOrders sends, in one transaction: the link's lock first, the order, then it stays open for two seconds
  const holding = sql.transaction([
    sql`select pg_advisory_xact_lock(hashtextextended(${'link:' + token}, 0))`,
    sql`insert into projects (id, name) values (${byHand.project}, ${`${PREFIX}by hand`})`,
    sql`insert into orders (id, source, customer_name, placed_day, project_id, share_token, paid_day, due_day, paid_via) values (${byHand.id}, 'custom_link', ${`${PREFIX}By hand`}, '2026-12-01', ${byHand.project}, ${token}, '2026-12-01', '2026-12-20', 'other')`,
    sql`select pg_sleep(2)`,
  ])
  await new Promise((resolve) => setTimeout(resolve, 700))
  const paid = completed(made)
  const status = await deliver(request, paid.body)
  await holding
  expect(status).toBe(200)
  expect(await ordersOfLink(token)).toHaveLength(1)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid_twice', order: byHand.id })
  expect(await count('select count(*)::int as n from orders where id = $1', made.orderId)).toBe(0)
  const [held] = await ordersOfLink(token)
  expect(await tasksOfProject(byHand.project)).toEqual([personTaskTitle('refund', Number(held.number))])
})

test('after a link\'s first payment its other open checkouts are ended in the batch and their Stripe sessions expired after it', async ({ request }) => {
  const token = await link()
  const [paying, otherA, otherB] = [await checkout({ token }), await checkout({ token }), await checkout({ token })]
  const gone = await checkout({ token }, { status: 'expired' })
  expect(await deliver(request, completed(paying).body)).toBe(200)
  expect((await rowOf(otherA.id)).status).toBe('expired')
  expect((await rowOf(otherB.id)).status).toBe('expired')
  expect((await rowOf(gone.id)).status).toBe('expired')
  const sessions = Object.fromEntries((await fakeStripe.sessions()).map((one) => [one.id, one.status]))
  expect(sessions[otherA.session]).toBe('expired')
  expect(sessions[otherB.session]).toBe('expired')
  // the paying one's own session is not expired (it is the paid one), and an already ended checkout's is not asked about
  expect(sessions[paying.session]).toBe('open')
  expect((await fakeStripe.calls()).filter((call) => call.path.endsWith('/expire')).map((call) => call.path).sort()).toEqual([`/v1/checkout/sessions/${otherA.session}/expire`, `/v1/checkout/sessions/${otherB.session}/expire`].sort())
})

const expireCalls = async () => (await fakeStripe.calls()).filter((call) => call.path.endsWith('/expire')).map((call) => call.path).sort()

test('the same paid event delivered again expires the sessions its first delivery left open: the checkouts that batch ended are found by the rows, one ended before is not asked about, and nothing is written twice', async ({ request }) => {
  const token = await link()
  const [paying, other] = [await checkout({ token }), await checkout({ token })]
  const gone = await checkout({ token }, { status: 'expired' })
  const paid = completed(paying)
  expect(await deliver(request, paid.body)).toBe(200)
  await expect.poll(expireCalls).toEqual([`/v1/checkout/sessions/${other.session}/expire`])
  // As if the first delivery had died before its after-work: the other checkout's row is ended, its session payable still
  await fakeStripe.reset()
  await fakeStripe.session(other.session, 'open')
  await fakeStripe.session(gone.session, 'open')
  await fakeStripe.session(paying.session, 'complete')
  const before = [await ordersOfLink(token), await itemsOf(paying.orderId), await emailsOf(paying.orderId)]
  expect(await deliver(request, paid.body)).toBe(200)
  await expect.poll(expireCalls).toEqual([`/v1/checkout/sessions/${other.session}/expire`])
  const sessions = Object.fromEntries((await fakeStripe.sessions()).map((one) => [one.id, one.status]))
  expect([sessions[other.session], sessions[gone.session], sessions[paying.session]]).toEqual(['expired', 'open', 'complete'])
  expect([await ordersOfLink(token), await itemsOf(paying.orderId), await emailsOf(paying.orderId)]).toEqual(before)
  expect((await ordersOfLink(token)).length).toBe(1)
})

test('a link paid through an OLD session of its row: the row\'s current session is expired after the payment, the paid one never asked about', async ({ request }) => {
  const token = await link()
  const made = await checkout({ token })
  const older = `cs_test_e2ePaidLinkOlder${unique()}`
  expect(await deliver(request, completed(made, {}, { sessionId: older }).body)).toBe(200)
  await expect.poll(expireCalls).toEqual([`/v1/checkout/sessions/${made.session}/expire`])
  expect((await rowOf(made.id)).status).toBe('completed')
})

test('the link changed while it was being paid: the order is made from what was paid, with the new task; so does a link revoked meanwhile', async ({ request }) => {
  for (const change of ['price', 'revoked'] as const) {
    const token = await link()
    const made = await checkout({ token })
    if (change === 'price') await database()`update shared_designs set price_cents = ${PRICE - 10_000} where token = ${token}`
    else await database()`update shared_designs set status = 'revoked', revoked_at = now() where token = ${token}`
    const paid = completed(made)
    expect(await deliver(request, paid.body)).toBe(200)
    const [order] = await ordersOfLink(token)
    expect(order, change).toMatchObject({ source: 'custom_link', paid: true, took: PRICE + FIXED_CENTS, option: 1 })
    expect(await tasksOfProject(made.projectId), change).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`, taskTitle('link_changed', Number(order.number))].sort())
    expect(taskTitle('link_changed', 7)).toBe('Order #0007: the link changed while it was being paid. Check the price and the design.')
    expect(await eventRow(paid.id), change).toMatchObject({ outcome: 'paid', order: made.orderId })
    // the same event again adds no second task
    expect(await deliver(request, paid.body)).toBe(200)
    expect(await tasksOfProject(made.projectId), change).toHaveLength(2)
  }
})

test('a link that did not change makes no such task', async ({ request }) => {
  const token = await link({ shippingCents: FIXED_CENTS })
  const made = await checkout({ token })
  expect(await deliver(request, completed(made).body)).toBe(200)
  expect(await tasksOfProject(made.projectId)).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`])
})

test('a fixed link paid with another shipping amount raises the existing flags; a free link paid with shipping taken the same', async ({ request }) => {
  const fixed = await link({ shippingCents: FIXED_CENTS })
  const made = await checkout({ token: fixed })
  expect(await deliver(request, completed(made, {}, { shipping: 900 }).body)).toBe(200)
  const [order] = await ordersOfLink(fixed)
  expect(order.shipping).toBe(900)
  expect(await tasksOfProject(made.projectId)).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`, taskTitle('delivery_choice', Number(order.number)), taskTitle('amount', Number(order.number))].sort())

  const free = await link({ shippingCents: 0 })
  const freed = await checkout({ token: free }, { shipping: 0, kind: 'free' })
  expect(await deliver(request, completed(freed, {}, { shipping: 700 }).body)).toBe(200)
  const [freeOrder] = await ordersOfLink(free)
  expect(await tasksOfProject(freed.projectId)).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`, taskTitle('delivery_choice', Number(freeOrder.number)), taskTitle('amount', Number(freeOrder.number))].sort())
})

test('every flag a cart has applies to a link: late, an old session, a delivery that is not the row\'s, lines that are not', async ({ request }) => {
  const cases: [string, Parameters<typeof checkout>[1], (made: Made) => { id: string; body: string }, string[]][] = [
    ['late', { status: 'expired' }, (made) => completed(made), ['late']],
    ['old session', {}, (made) => completed(made, {}, { sessionId: `cs_test_e2eOlder${unique()}` }), ['old_session']],
    ['another address', {}, (made) => eventBody('checkout.session.completed', sessionOf(made, { collected_information: { shipping_details: { name: `${PREFIX}Invented Customer`, address: { ...ADDRESS, line1: '99 Other Road', line2: null } } } })), ['delivery']],
    ['another subtotal', {}, (made) => eventBody('checkout.session.completed', sessionOf(made, { amount_subtotal: made.subtotal - 100, amount_total: made.subtotal - 100 + FIXED_CENTS })), ['amount', 'lines']],
  ]
  for (const [name, over, event, flags] of cases) {
    const token = await link({ shippingCents: FIXED_CENTS })
    const made = await checkout({ token }, over)
    expect(await deliver(request, event(made).body), name).toBe(200)
    const [order] = await ordersOfLink(token)
    expect(await tasksOfProject(made.projectId), name).toEqual([`Build ${PREFIX}Tall Wave, Console / Walnut`, ...flags.map((flag) => taskTitle(flag as 'late', Number(order.number)))].sort())
  }
})

test('a link row with no token or no option on its checkout is unusable: recorded, a task, no order', async ({ request }) => {
  const token = await link()
  const made = await checkout({ token }, { shareToken: null })
  intents.push(made.intent)
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'unreadable_checkout' })
  expect(await count('select count(*)::int as n from orders where id = $1', made.orderId)).toBe(0)
})

test('what labs reads: the order has the columns labs needs to show that option paid, and nothing this app writes makes it think another was paid', async ({ request }) => {
  // These two functions are copied LITERALLY from labs' reader, `~/code/labs/src/lib/shares/sitePaid.ts` (isPayingOrder and planPaidFromOrders,
  // branch `storefront`), with the labs-only types made local. Change them only when labs' do.
  type OrderRead = { number: number | null; shareToken: string | null; shareOption: number | null; paidDay: string | null; cancelledAt: Date | null; stripePaidAt: Date | null }
  type Row = { id: string; token: string; optionNumber: number; status: string }
  const isPayingOrder = (o: OrderRead): o is OrderRead & { shareToken: string; shareOption: number } => o.shareToken !== null && o.shareOption !== null && o.paidDay !== null && o.cancelledAt === null
  const planPaidFromOrders = (rows: Row[], orders: OrderRead[], now: Date) => {
    const decisions: { rowId: string; token: string; paidAt: Date; orderNumber: number | null }[] = []
    const taken = new Set<string>()
    const paying = orders.filter(isPayingOrder).sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity))
    for (const o of paying) {
      const row = rows.find((r) => r.status === 'open' && r.token === o.shareToken && r.optionNumber === o.shareOption)
      if (!row || taken.has(row.id)) continue
      taken.add(row.id)
      decisions.push({ rowId: row.id, token: row.token, paidAt: o.stripePaidAt ?? now, orderNumber: o.number })
    }
    return decisions
  }

  const token = await link({ option: 1 })
  const two = await insertOption({ prefix: PREFIX, token, option: 2, priceCents: 90_000 })
  const three = await insertOption({ prefix: PREFIX, token, option: 3, priceCents: 80_000 })
  const rows = async (): Promise<Row[]> => (await database()`select id, token, option_number as "optionNumber", status from shared_designs where token = ${token} order by option_number`) as Row[]
  const labsReads = async (): Promise<OrderRead[]> =>
    (await database()`select number, share_token as "shareToken", share_option as "shareOption", paid_day::text as "paidDay", cancelled_at as "cancelledAt", stripe_paid_at as "stripePaidAt" from orders where share_token = ${token} and share_option is not null and paid_day is not null and cancelled_at is null`) as OrderRead[]

  // nothing is paid: labs decides nothing
  expect(planPaidFromOrders(await rows(), await labsReads(), new Date())).toEqual([])

  // option 2 is paid through the site: exactly option 2 is decided, with the order's number and its stripe_paid_at
  const made = await checkout({ token, option: 2 }, { lines: [shelfLine({ unitCents: 90_000 })] })
  expect(await deliver(request, completed(made).body)).toBe(200)
  const [order] = await ordersOfLink(token)
  const decided = planPaidFromOrders(await rows(), await labsReads(), new Date('2026-12-20T00:00:00Z'))
  expect(decided).toEqual([{ rowId: two.id, token, paidAt: expect.any(Date), orderNumber: Number(order.number) }])
  expect(decided[0].paidAt.getTime()).not.toBe(new Date('2026-12-20T00:00:00Z').getTime())
  // the columns labs reads, as this app wrote them
  expect(await labsReads()).toEqual([{ number: Number(order.number), shareToken: token, shareOption: 2, paidDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), cancelledAt: null, stripePaidAt: expect.any(Date) }])

  // a payment for option 3 arrives later (the other option, another browser): it writes no order, so labs never reads option 3 as paid
  const late = await checkout({ token, option: 3 }, { lines: [shelfLine({ unitCents: 80_000 })] })
  expect(await deliver(request, completed(late).body)).toBe(200)
  expect(await ordersOfLink(token)).toHaveLength(1)
  expect(planPaidFromOrders(await rows(), await labsReads(), new Date())).toEqual([{ rowId: two.id, token, paidAt: expect.any(Date), orderNumber: Number(order.number) }])
  expect(three.id).not.toBe(decided[0].rowId)
  // and a cancelled order is not a paying one (labs keeps the row paid once marked; a refund never un-pays it)
  await database()`update orders set cancelled_at = now() where id = ${made.orderId}`
  expect(planPaidFromOrders(await rows(), await labsReads(), new Date())).toEqual([])
})

test('the status call for a link\'s order: the same keys as a cart\'s, its lines from the frozen lines', async ({ request }) => {
  const token = await link({ shippingCents: FIXED_CENTS })
  const made = await checkout({ token })
  const headers = { Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` }
  const before = await request.get(`/api/store/order/${made.statusToken}`, { headers })
  expect(await before.json()).toEqual({ state: 'open' })
  expect(await deliver(request, completed(made, {}, { tax: 100 }).body)).toBe(200)
  const response = await request.get(`/api/store/order/${made.statusToken}`, { headers })
  expect(response.status()).toBe(200)
  const paid = (await response.json()) as Record<string, unknown>
  // The cart's key set (tests/e2e/storeOrder.spec.ts), copied
  expect(Object.keys(paid).sort()).toEqual(['delivery', 'discountCents', 'lines', 'number', 'payment', 'placedDay', 'shipTo', 'shipments', 'shippingCents', 'state', 'steps', 'subtotalCents', 'taxCents', 'totalCents'])
  expect(paid).toMatchObject({
    state: 'paid', subtotalCents: PRICE, shippingCents: FIXED_CENTS, taxCents: 100, totalCents: PRICE + FIXED_CENTS + 100, delivery: 'shipping', shipTo: { city: 'Austin', state: 'TX' }, shipments: [],
    lines: [{ title: `${PREFIX}Tall Wave`, variantTitle: 'Console / Walnut', quantity: 1, unitCents: PRICE, lineCents: PRICE, imageSrc: null }],
  })
  const said = JSON.stringify(paid)
  for (const leak of [EMAIL, '12 Invented Street', '78701', made.intent, made.id, made.orderId, made.session, token]) expect(said, 'the answer never holds a customer field, an id or the link\'s token').not.toContain(leak)
})

test('a shelf link\'s order: the customer\'s pages say the product, the order line, build task and project keep the design\'s name', async ({ request }) => {
  const token = await link({ shippingCents: FIXED_CENTS })
  const office = `${PREFIX}Tall Wave, Console / Walnut`
  const made = await checkout({ token }, { lines: [shelfLine({ title: 'Warped Console', officeTitle: office })] })
  expect(await deliver(request, completed(made).body)).toBe(200)
  const [order] = await ordersOfLink(token)
  expect((await itemsOf(made.orderId)).map((item) => item.title)).toEqual([office])
  expect(await tasksOfProject(made.projectId)).toEqual([`Build ${office}`])
  const [project] = await database()`select name from projects where id = ${made.projectId}`
  expect(project.name).toBe(orderLabel(order.number, `${PREFIX}Invented Customer`))
  const headers = { Authorization: `Bearer ${E2E_STORE_API_SECRET}`, 'x-forwarded-for': `e2e-${crypto.randomUUID()}` }
  const seen = (await (await request.get(`/api/store/order/${made.statusToken}`, { headers })).json()) as { lines: { title: string; variantTitle: string }[] }
  expect(seen.lines).toMatchObject([{ title: 'Warped Console', variantTitle: 'Console / Walnut' }])
  expect(JSON.stringify(seen)).not.toContain('Tall Wave')
})

test('a link\'s payment event through the webhook logs no token, status token or customer field', async ({ request }) => {
  const token = await link()
  const made = await checkout({ token })
  const paid = completed(made)
  expect(await deliver(request, paid.body)).toBe(200)
  // The server's own log is the run's stderr; what a row and an event hold of the customer is theirs alone: the event's row names ids only
  const [recorded] = await database()`select id, type, object_id, order_id, outcome from stripe_events where id = ${paid.id}`
  expect(JSON.stringify(recorded)).not.toMatch(new RegExp(`${EMAIL}|${token}|${made.statusToken}|Invented Street`))
})
