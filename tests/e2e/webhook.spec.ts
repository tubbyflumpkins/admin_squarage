import { expect, test } from '@playwright/test'
import { addDays, todayInStudio } from '@/kit/days'
import { orderLabel } from '@/orders/order'
import { cancelOrderRow, deleteOrderRows, orderWrite, payOrder, unpayOrder } from '@/orders/statements'
import { PAY_CLEARING } from '@/payments/payWords'
import { PERSON_TASKS, REFUND_AHEAD_PREFIX, apiVersionTitle, disputeLostNotes, orphanDisputeLostTitle, orphanDisputeTitle, personTaskTitle, refundAheadId, refundAheadNotes, refundAheadTitle } from '@/payments/payment'
import { stopWaiting, storeSession } from '@/payments/statements'
import { leadTimeDaysOf } from '@/settings/values'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { card, errorsOf, makeOrder, send } from './orders'
import { sessionCookie } from './session'
import { PINNED_API_VERSION, deliver, eventBody as eventBodyOf, sessionObject as sessionObjectOf, signed, unique, type Payment } from './stripeEvents'
import { admin } from './users'

// Stripe's webhook on the run's server, against the tests' database: every event is signed with the run's
// invented secret (stripeEvents.ts) and the server verifies each with the SDK. Orders, lines and
// tasks are "E2E webhook: …", event ids "evt_e2eWebhook…"; both are deleted after each test. Ids, emails and
// addresses are invented.

const PREFIX = 'E2E webhook: '
const NAME = `${PREFIX}Invented Customer`
const EVENT_PREFIX = 'evt_e2eWebhook'
const EMAIL = 'invented.webhook.customer@example.com'
const STREET = '7 Invented Lane'
/** Two lines: 1 × $450 and 4 × $200, $1,250 in all. */
const TOTAL = 125_000

/** The id a wrong-mode event is recorded under (webhook.ts), so it never stands in for the right mode's delivery. */
const WRONG_MODE = 'wrong-mode:'

/** What the row of a refund kept ahead of its order starts with, for this spec's invented payments (payment.ts, refundAheadId). */
const AHEAD = `${REFUND_AHEAD_PREFIX}pi_e2eWebhook`

test.afterEach(async () => {
  await deleteOrdersNamed(PREFIX)
  await database()`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}
    or left(id, length(${WRONG_MODE + EVENT_PREFIX})) = ${WRONG_MODE + EVENT_PREFIX}
    or left(id, length(${AHEAD})) = ${AHEAD}`
})

const eventId = () => `${EVENT_PREFIX}${unique()}`

/** An event's body as Stripe sends it, with an id of this spec's own when none is given. */
const eventBody = (type: string, object: Record<string, unknown>, over: { id?: string; livemode?: boolean; apiVersion?: string | null } = {}) => eventBodyOf(type, object, { ...over, id: over.id ?? eventId() })

/** A Checkout Session as its events carry it. */
const sessionObject = (pay: Payment, paymentStatus: 'paid' | 'unpaid', status = 'complete') => sessionObjectOf(pay, paymentStatus, { email: EMAIL, street: STREET }, status)

const completed = (pay: Payment, paymentStatus: 'paid' | 'unpaid' = 'paid', id?: string) => eventBody('checkout.session.completed', sessionObject(pay, paymentStatus), { id })
const succeeded = (pay: Payment) => eventBody('checkout.session.async_payment_succeeded', sessionObject(pay, 'paid'))
const failed = (pay: Payment) => eventBody('checkout.session.async_payment_failed', sessionObject(pay, 'unpaid'))
const expired = (pay: Payment) => eventBody('checkout.session.expired', { ...sessionObject(pay, 'unpaid', 'expired'), payment_intent: null })
const refunded = (intent: string, cents: number) =>
  eventBody('charge.refunded', { id: `ch_e2eWebhook${unique()}`, object: 'charge', currency: 'usd', amount: TOTAL, amount_refunded: cents, refunded: cents >= TOTAL, payment_intent: intent })
const disputed = (intent: string) => eventBody('charge.dispute.created', { id: `du_e2eWebhook${unique()}`, object: 'dispute', currency: 'usd', amount: TOTAL, charge: 'ch_e2eWebhookX', payment_intent: intent, status: 'needs_response' })

/** An order with two lines to make, and a payment for it (invented session and payment ids). */
async function orderToPay(over: { email?: string; address?: string; token?: string } = {}, made?: { id: string; projectId: string; number: number }) {
  const order = made ?? (await makeOrder(NAME))
  const sql = database()
  await sql`update orders set customer_email = ${over.email ?? ''}, address = ${over.address ?? ''}, pay_token = ${over.token ?? null} where id = ${order.id}`
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values
    (${crypto.randomUUID()}, ${order.id}, 0, ${`${PREFIX}Chuck`}, 1, 45000), (${crypto.randomUUID()}, ${order.id}, 1, ${`${PREFIX}Mateo chair`}, 4, 20000)`
  const pay: Payment = { orderId: order.id, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}`, amount: TOTAL }
  return { ...order, pay }
}

type OrderRow = {
  paid: string | null; via: string | null; due: string | null; cancelled: boolean; email: string; address: string; tax: number
  session: string | null; intent: string | null; took: number | null; tookAt: boolean; pending: boolean; refunded: number | null; marker: string
}
async function orderRow(orderId: string): Promise<OrderRow> {
  const [row] = await database()`
    select paid_day::text as paid, paid_via as via, due_day::text as due, cancelled_at is not null as cancelled, customer_email as email, address,
      tax_cents as tax, stripe_session_id as session, stripe_payment_intent_id as intent, stripe_paid_cents as took,
      stripe_paid_at is not null as "tookAt", payment_pending_at is not null as pending, refunded_cents as refunded, updated_at::text as marker
    from orders where id = ${orderId}`
  return row as OrderRow
}
/** How many build tasks the order's lines point at. */
const buildTasks = async (orderId: string) => Number((await database()`select count(t.id)::int as n from order_items i join tasks t on t.id = i.task_id where i.order_id = ${orderId}`)[0].n)
/** The titles of the order's project's tasks that no line points at: the person's tasks. */
const personTasks = async (projectId: string) =>
  (await database()`select title from tasks t where t.project_id = ${projectId} and not exists (select 1 from order_items i where i.task_id = t.id) order by title`).map((row) => String(row.title))
/** The event's row, or undefined. */
const eventRow = async (id: string) => (await database()`select type, object_id as object, order_id as "order", outcome from stripe_events where id = ${id}`)[0]

async function leadDays(): Promise<number> {
  const [row] = await database()`select value from settings where key = 'lead_time_days'`
  return leadTimeDaysOf(row?.value as string | undefined)
}

test('a paid session pays the order once, via Stripe, today, with its build tasks; the same event again changes nothing (Review Focus 1)', async ({ request }) => {
  const order = await orderToPay({ email: 'typed.by.hand@example.com' })
  const paid = completed(order.pay)
  expect(await deliver(request, paid.body)).toBe(200)
  const today = todayInStudio()
  const after = await orderRow(order.id)
  expect(after).toMatchObject({ paid: today, via: 'stripe', due: addDays(today, await leadDays()), cancelled: false, took: TOTAL, tookAt: true, intent: order.pay.intent, session: null, pending: false, tax: 0 })
  // The typed email stays; the empty address is filled from Stripe's
  expect(after.email).toBe('typed.by.hand@example.com')
  expect(after.address).toBe(`${STREET}\nTestville, NY 10001`)
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([])
  expect(await eventRow(paid.id)).toEqual({ type: 'checkout.session.completed', object: order.pay.session, order: order.id, outcome: 'paid' })

  // Delivered again: 200, and nothing moves
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderRow(order.id)).toEqual(after)
  expect(await buildTasks(order.id)).toBe(2)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid' })

  // The same payment as another event (async_payment_succeeded): recorded, nothing changed, no refund task
  const again = succeeded(order.pay)
  expect(await deliver(request, again.body)).toBe(200)
  expect(await orderRow(order.id)).toEqual(after)
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([])
  expect(await eventRow(again.id)).toMatchObject({ outcome: 'already_paid', order: order.id })
})

test('two deliveries of one event at once, and completed and async_payment_succeeded at once: paid once, one set of build tasks (Review Focus 1)', async ({ request }) => {
  const order = await orderToPay()
  const paid = completed(order.pay)
  expect(await Promise.all([deliver(request, paid.body), deliver(request, paid.body)])).toEqual([200, 200])
  expect(await orderRow(order.id)).toMatchObject({ via: 'stripe', took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
  expect(Number((await database()`select count(*)::int as n from stripe_events where id = ${paid.id}`)[0].n)).toBe(1)

  const other = await orderToPay()
  const [first, second] = [completed(other.pay), succeeded(other.pay)]
  expect(await Promise.all([deliver(request, first.body), deliver(request, second.body)])).toEqual([200, 200])
  expect(await orderRow(other.id)).toMatchObject({ via: 'stripe', took: TOTAL })
  expect(await buildTasks(other.id)).toBe(2)
  expect(await personTasks(other.projectId)).toEqual([])
  expect([(await eventRow(first.id))?.outcome, (await eventRow(second.id))?.outcome].sort()).toEqual(['already_paid', 'paid'])
})

test('a forged, changed, unsigned or stale event is refused with 400, and nothing is written (Review Focus 2)', async ({ request }) => {
  const order = await orderToPay()
  const before = await orderRow(order.id)
  const paid = completed(order.pay)
  const stale = Math.floor(Date.now() / 1000) - 301 // past the SDK's 300-second tolerance
  const attempts: [string, string][] = [
    [paid.body, signed(paid.body, undefined, 'whsec_someone_else_entirely')],
    [paid.body.replace(String(TOTAL), '1'), signed(paid.body)],
    [paid.body, ''],
    [paid.body, 'v1=not-a-signature'],
    [paid.body, signed(paid.body, stale)],
  ]
  for (const [body, signature] of attempts) expect(await deliver(request, body, signature)).toBe(400)
  expect(await orderRow(order.id)).toEqual(before)
  expect(await buildTasks(order.id)).toBe(0)
  expect(await eventRow(paid.id)).toBeUndefined()
})

test('Stripe took other than the total: the order is paid all the same, records what was taken, and says both (Review Focus 3)', async ({ request, context, page, baseURL }) => {
  const order = await orderToPay()
  const paid = completed({ ...order.pay, amount: TOTAL - 10_000 })
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL - 10_000 })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid_differs' })

  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto(`/orders/${order.id}`)
  await expect(card(page, 'Receipt').getByText("Stripe took $1,150.00. The order's total is $1,250.00.")).toBeVisible()
  expect(errors).toEqual([])
})

test('with Stripe Tax: the tax becomes what Stripe worked out, and the total is reckoned with it (Review Focus 3)', async ({ request }) => {
  const order = await orderToPay()
  await database()`update orders set tax_cents = 999 where id = ${order.id}`
  const paid = completed({ ...order.pay, amount: TOTAL + 11_094, tax: 11_094 })
  expect(await deliver(request, paid.body)).toBe(200)
  // The order had no email: Stripe's fills it
  expect(await orderRow(order.id)).toMatchObject({ via: 'stripe', tax: 11_094, took: TOTAL + 11_094, email: EMAIL })
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid' })
})

test('a bank payment that fails after completed leaves the order unpaid with a working link, and one task (Review Focus 5)', async ({ request, page }) => {
  const token = 'e2eWebhookInventedTok1'
  const order = await orderToPay({ token })
  await database()`update orders set stripe_session_id = ${order.pay.session} where id = ${order.id}`

  const started = completed(order.pay, 'unpaid')
  expect(await deliver(request, started.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, via: null, pending: true, intent: order.pay.intent, session: null, took: null })
  expect(await buildTasks(order.id)).toBe(0)
  expect(await eventRow(started.id)).toMatchObject({ outcome: 'pending' })
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `e2e-${crypto.randomUUID()}` })
  await page.goto(`/pay/${token}`)
  await expect(page.getByText(PAY_CLEARING)).toBeVisible()

  const fail = failed(order.pay)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: false, intent: null, session: null, took: null })
  expect(await buildTasks(order.id)).toBe(0)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('failed', order.number)])
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'failed' })
  await page.goto(`/pay/${token}`)
  // The payment form is back (the run's stand-in for Stripe's frame)
  await expect(page.locator('[data-pay-form="stand-in"]')).toBeVisible()

  // A completed event for that session arriving late does not put it back to clearing; a second failure adds no task
  const late = completed(order.pay, 'unpaid')
  expect(await deliver(request, late.body)).toBe(200)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'stale' })
  expect(await deliver(request, failed(order.pay).body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: false })
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('failed', order.number)])
})

test('a bank payment: completed unpaid, then its success pays the order once; its success first, then completed, changes nothing', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  const success = succeeded(order.pay)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'paid' })

  const other = await orderToPay()
  expect(await deliver(request, succeeded(other.pay).body)).toBe(200)
  const late = completed(other.pay, 'unpaid')
  expect(await deliver(request, late.body)).toBe(200)
  expect(await orderRow(other.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, took: TOTAL })
  expect(await buildTasks(other.id)).toBe(2)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'already_paid' })
})

test('Stripe money on a cancelled order: it stays cancelled and unpaid, records what was taken, one refund task', async ({ request }) => {
  const order = await orderToPay()
  await database()`update orders set cancelled_at = now() where id = ${order.id}`
  const paid = completed(order.pay)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, cancelled: true, took: TOTAL, intent: order.pay.intent })
  expect(await buildTasks(order.id)).toBe(0)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'cancelled', order: order.id })
  // The same payment's other event: no second task
  expect(await deliver(request, succeeded(order.pay).body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
})

test('Stripe money on an order paid by hand: it stays paid in cash, records what was taken, one refund task', async ({ request }) => {
  const order = await orderToPay()
  const today = todayInStudio()
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  const paid = completed(order.pay)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: today, via: 'cash', took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid_by_hand' })
})

test('a payment for a deleted order, or one naming none: recorded as matching no order', async ({ request }) => {
  const order = await orderToPay()
  await deleteOrdersNamed(PREFIX)
  const paid = completed(order.pay)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await eventRow(paid.id)).toEqual({ type: 'checkout.session.completed', object: order.pay.session, order: null, outcome: 'no_order' })
  const nameless = completed({ ...order.pay, orderId: null, session: `cs_test_e2eWebhook${unique()}` })
  expect(await deliver(request, nameless.body)).toBe(200)
  expect(await eventRow(nameless.id)).toMatchObject({ order: null, outcome: 'no_order' })
})

test('refunds: one for an unknown payment matches no order; a part then all; an older one late never lowers it', async ({ request }) => {
  const unknown = refunded(`pi_e2eWebhook${unique()}`, 5_000)
  expect(await deliver(request, unknown.body)).toBe(200)
  expect(await eventRow(unknown.id)).toMatchObject({ type: 'charge.refunded', order: null, outcome: 'no_order' })
  expect((await eventRow(unknown.id))?.object).toMatch(/^ch_e2eWebhook/)

  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const part = refunded(order.pay.intent, 25_000)
  expect(await deliver(request, part.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ refunded: 25_000, via: 'stripe', paid: todayInStudio() })
  expect(await eventRow(part.id)).toMatchObject({ outcome: 'refunded', order: order.id })
  const all = refunded(order.pay.intent, TOTAL)
  expect(await deliver(request, all.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ refunded: TOTAL })
  const older = refunded(order.pay.intent, 25_000)
  expect(await deliver(request, older.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ refunded: TOTAL })
  expect(await eventRow(older.id)).toMatchObject({ outcome: 'stale' })
  // A refund is recorded, not acted on: the build tasks stay
  expect(await buildTasks(order.id)).toBe(2)
})

test('a dispute adds one task to the order it paid, however many times it comes', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const first = disputed(order.pay.intent)
  expect(await deliver(request, first.body)).toBe(200)
  expect(await deliver(request, disputed(order.pay.intent).body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('dispute', order.number)])
  expect(await eventRow(first.id)).toMatchObject({ outcome: 'disputed', order: order.id })
  // A dispute is a task, nothing more: the order stays paid by Stripe, with its build tasks
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL, refunded: null })
  expect(await buildTasks(order.id)).toBe(2)
})

const disputeObject = (intent: string, id: string, status: string) => ({ id, object: 'dispute', currency: 'usd', amount: TOTAL, charge: 'ch_e2eWebhookX', payment_intent: intent, status })
/** A dispute's two events, for one dispute id: its `created`, and its `closed` with how it ended (lost, won, warning_closed). */
const disputeOf = (intent: string) => {
  const id = `du_e2eWebhook${unique()}`
  return { id, created: () => eventBody('charge.dispute.created', disputeObject(intent, id, 'needs_response')), closed: (status: string) => eventBody('charge.dispute.closed', disputeObject(intent, id, status)) }
}
/** The order's project's tasks titled so: open or finished, with their notes. */
const tasksTitled = async (projectId: string, title: string) => (await database()`select completed_at is not null as done, notes from tasks where project_id = ${projectId} and title = ${title} order by created_at`).map((row) => ({ done: Boolean(row.done), notes: String(row.notes) }))

test('a dispute lost: the open dispute task is finished and one task says what Stripe took back; the order and its money are as they were; sent again, nothing moves', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const dispute = disputeOf(order.pay.intent)
  expect(await deliver(request, dispute.created().body)).toBe(200)
  const number = order.number
  expect(await tasksTitled(order.projectId, personTaskTitle('dispute', number))).toEqual([{ done: false, notes: '' }])
  const before = await orderRow(order.id)

  const lost = dispute.closed('lost')
  expect(await deliver(request, lost.body)).toBe(200)
  expect(await eventRow(lost.id)).toEqual({ type: 'charge.dispute.closed', object: dispute.id, order: order.id, outcome: 'dispute_lost' })
  expect(await tasksTitled(order.projectId, personTaskTitle('dispute', number))).toEqual([{ done: true, notes: '' }])
  expect(await tasksTitled(order.projectId, personTaskTitle('dispute_lost', number))).toEqual([{ done: false, notes: disputeLostNotes(TOTAL) }])
  // A lost dispute is no refund: the order's own columns do not move (its marker too)
  expect(await orderRow(order.id)).toEqual(before)
  expect(await buildTasks(order.id)).toBe(2)

  // The same event again, and Stripe's second event for the same closing: no second task
  expect(await deliver(request, lost.body)).toBe(200)
  expect(await deliver(request, dispute.closed('lost').body)).toBe(200)
  expect(await tasksTitled(order.projectId, personTaskTitle('dispute_lost', number))).toHaveLength(1)
})

test('a to-do titled the old way (the number bare, before #0102) still counts: the dispute raises no second one beside it, its closing finishes it, and the next is titled the new way', async ({ request }) => {
  const sql = database()
  // A number under 1000, given by hand: the tests' database counts far past it, where both ways of writing a number are one
  const [free] = await sql`select n from generate_series(1, 999) n where not exists (select 1 from orders where number = n) order by n limit 1`
  const made = { id: crypto.randomUUID(), projectId: crypto.randomUUID(), number: Number(free.n) }
  await sql.transaction([
    sql`insert into projects (id, name) values (${made.projectId}, ${orderLabel(made.number, NAME)})`,
    sql`insert into orders (id, number, source, customer_name, placed_day, project_id) overriding system value values (${made.id}, ${made.number}, 'manual', ${NAME}, ${todayInStudio()}, ${made.projectId})`,
  ])
  const order = await orderToPay({}, made)
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const old = `${PERSON_TASKS.dispute}${order.number}`
  const written = personTaskTitle('dispute', order.number)
  expect(old).not.toBe(written)
  await sql`insert into tasks (id, title, project_id) values (${crypto.randomUUID()}, ${old}, ${order.projectId})`

  // The dispute comes: the open to-do is the old one, and no second is raised beside it
  const dispute = disputeOf(order.pay.intent)
  expect(await deliver(request, dispute.created().body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([old])
  // Its closing finishes the old one
  expect(await deliver(request, dispute.closed('won').body)).toBe(200)
  expect(await tasksTitled(order.projectId, old)).toEqual([{ done: true, notes: '' }])
  // The next dispute's to-do is written as the number is now
  expect(await deliver(request, disputeOf(order.pay.intent).created().body)).toBe(200)
  expect(await tasksTitled(order.projectId, written)).toEqual([{ done: false, notes: '' }])
})

test('a dispute won, and an inquiry closed: the dispute task is finished and no task is raised', async ({ request }) => {
  for (const [status, outcome] of [['won', 'dispute_won'], ['warning_closed', 'dispute_closed']] as const) {
    const order = await orderToPay()
    expect(await deliver(request, completed(order.pay).body)).toBe(200)
    const dispute = disputeOf(order.pay.intent)
    expect(await deliver(request, dispute.created().body)).toBe(200)
    const closed = dispute.closed(status)
    expect(await deliver(request, closed.body)).toBe(200)
    expect(await eventRow(closed.id)).toMatchObject({ outcome, order: order.id })
    expect(await tasksTitled(order.projectId, personTaskTitle('dispute', order.number))).toEqual([{ done: true, notes: '' }])
    expect(await personTasks(order.projectId)).toEqual([personTaskTitle('dispute', order.number)])
  }
})

test('a dispute closed before its created event arrives: the late created is stale and raises no dispute task; a lost one still has its task', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const dispute = disputeOf(order.pay.intent)
  expect(await deliver(request, dispute.closed('lost').body)).toBe(200)
  const late = dispute.created()
  expect(await deliver(request, late.body)).toBe(200)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'stale', order: order.id })
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('dispute_lost', order.number)])
})

test('two disputes on one order: closing one leaves the mark while the other is open; closing the other clears it', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const [one, other] = [disputeOf(order.pay.intent), disputeOf(order.pay.intent)]
  expect(await deliver(request, one.created().body)).toBe(200)
  expect(await deliver(request, other.created().body)).toBe(200)
  const mark = personTaskTitle('dispute', order.number)
  expect(await tasksTitled(order.projectId, mark)).toEqual([{ done: false, notes: '' }])
  expect(await deliver(request, one.closed('won').body)).toBe(200)
  expect(await tasksTitled(order.projectId, mark)).toEqual([{ done: false, notes: '' }])
  expect(await deliver(request, other.closed('won').body)).toBe(200)
  expect(await tasksTitled(order.projectId, mark)).toEqual([{ done: true, notes: '' }])
})

test('a dispute with no order, then closed: lost finishes its task and raises one for the loss; won only finishes it; a status that closes nothing is ignored', async ({ request }) => {
  const loose = async (title: string) => (await database()`select completed_at is not null as done, notes from tasks where title = ${title} and project_id is null`).map((row) => ({ done: Boolean(row.done), notes: String(row.notes) }))
  const intents = [`pi_e2eWebhookLost${unique()}`, `pi_e2eWebhookWon${unique()}`]
  try {
    const [lost, won] = intents.map((intent) => ({ intent, dispute: disputeOf(intent) }))
    for (const one of [lost, won]) {
      // Old enough never to wait for a payment
      expect(await deliver(request, madeAgo(one.dispute.created(), 2 * 60 * 60).body)).toBe(200)
      expect(await loose(orphanDisputeTitle(one.intent))).toEqual([{ done: false, notes: '' }])
    }
    const open = lost.dispute.closed('needs_response')
    expect(await deliver(request, open.body)).toBe(200)
    expect(await eventRow(open.id)).toMatchObject({ outcome: 'ignored' })
    expect(await loose(orphanDisputeTitle(lost.intent))).toEqual([{ done: false, notes: '' }])

    const closedLost = lost.dispute.closed('lost')
    expect(await Promise.all([deliver(request, closedLost.body), deliver(request, closedLost.body), deliver(request, lost.dispute.closed('lost').body)])).toEqual([200, 200, 200])
    expect(await eventRow(closedLost.id)).toMatchObject({ outcome: 'no_order', order: null })
    expect(await loose(orphanDisputeTitle(lost.intent))).toEqual([{ done: true, notes: '' }])
    expect(await loose(orphanDisputeLostTitle(lost.intent))).toEqual([{ done: false, notes: disputeLostNotes(TOTAL) }])

    expect(await deliver(request, won.dispute.closed('won').body)).toBe(200)
    expect(await loose(orphanDisputeTitle(won.intent))).toEqual([{ done: true, notes: '' }])
    expect(await loose(orphanDisputeLostTitle(won.intent))).toEqual([])
  } finally {
    await database()`delete from tasks where project_id is null and title = any(${intents.flatMap((intent) => [orphanDisputeTitle(intent), orphanDisputeLostTitle(intent)])}::text[])`
  }
})

/** An event's body made `secondsAgo` before now (its `created`, which the server compares with its own clock); signed now. */
const madeAgo = (event: { id: string; body: string }, secondsAgo: number) => {
  const parsed = JSON.parse(event.body) as { created: number }
  return { id: event.id, body: JSON.stringify({ ...parsed, created: Math.floor(Date.now() / 1000) - secondsAgo }) }
}
/** charge.refunded as Stripe sends it for a payment of ours: the charge carries the order's id in its metadata. */
const refundedNaming = (intent: string, cents: number, orderId: string) =>
  eventBody('charge.refunded', { id: `ch_e2eWebhook${unique()}`, object: 'charge', currency: 'usd', amount: TOTAL, amount_refunded: cents, refunded: cents >= TOTAL, payment_intent: intent, metadata: { order_id: orderId } })

test('a dispute and a refund that come before their payment: 503 and no row, so Stripe sends them again; after the payment they land', async ({ request }) => {
  const order = await orderToPay()
  // The order is being paid: it holds its open session and no payment yet, as once its pay page has opened
  await database()`update orders set stripe_session_id = ${order.pay.session} where id = ${order.id}`
  const dispute = disputed(order.pay.intent)
  const refund = refundedNaming(order.pay.intent, 25_000, order.id)
  expect(await deliver(request, dispute.body)).toBe(503)
  expect(await deliver(request, refund.body)).toBe(503)
  expect(await eventRow(dispute.id)).toBeUndefined()
  expect(await eventRow(refund.id)).toBeUndefined()
  expect(await personTasks(order.projectId)).toEqual([])
  expect(await orderRow(order.id)).toMatchObject({ paid: null, refunded: null })

  // The payment lands, then Stripe sends the same two again
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL })
  expect(await deliver(request, dispute.body)).toBe(200)
  expect(await deliver(request, refund.body)).toBe(200)
  expect(await eventRow(dispute.id)).toMatchObject({ outcome: 'disputed', order: order.id })
  expect(await eventRow(refund.id)).toMatchObject({ outcome: 'refunded', order: order.id })
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('dispute', order.number)])
  expect(await orderRow(order.id)).toMatchObject({ refunded: 25_000 })
})

test('a young dispute while no order is being paid (none holds an open session without a payment): matching no order at once', async ({ request }) => {
  // The rule reads every order: this spec's own leave none paying, and nothing else on the tests' database may
  const [{ paying }] = await database()`select count(*)::int as paying from orders where stripe_session_id is not null and stripe_payment_intent_id is null`
  expect(paying, 'an order on the tests database holds an open session and no payment').toBe(0)
  const order = await orderToPay()
  const dispute = disputed(order.pay.intent)
  expect(await deliver(request, dispute.body)).toBe(200)
  expect(await eventRow(dispute.id)).toMatchObject({ outcome: 'no_order', order: null })
  expect(await personTasks(order.projectId)).toEqual([])
})

test('a refund of a second payment on an order paid by another: matching no order at once, never a wait', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  // The duplicate payment's charge names the order (its metadata), but the order holds its own payment: not waiting for anything
  const duplicate = refundedNaming(`pi_e2eWebhook${unique()}`, TOTAL, order.id)
  expect(await deliver(request, duplicate.body)).toBe(200)
  expect(await eventRow(duplicate.id)).toMatchObject({ outcome: 'no_order', order: null })
  expect(await orderRow(order.id)).toMatchObject({ refunded: null, intent: order.pay.intent, took: TOTAL })
})

/** The task in no project a refund ahead of its order raises for a payment, and the row its amount is kept in. */
const looseAhead = async (intent: string) => (await database()`select completed_at is not null as done from tasks where title = ${refundAheadTitle(intent)} and notes = ${refundAheadNotes(intent)} and project_id is null`).map((row) => Boolean(row.done))
const keptAhead = async (intent: string) => (await database()`select type, object_id as cents, order_id as "order", outcome from stripe_events where id = ${refundAheadId(intent)}`)[0]
const forgetAhead = async (intents: string[]) => database()`delete from tasks where project_id is null and title = any(${intents.map(refundAheadTitle)}::text[]) and notes = any(${intents.map(refundAheadNotes)}::text[])`

test('an early refund or dispute stops waiting after an hour: the dispute matches no order, the refund is kept ahead with a task; a refund naming an order that is gone never waits and keeps nothing', async ({ request }) => {
  const order = await orderToPay()
  const goneIntent = `pi_e2eWebhook${unique()}`
  try {
    const oldRefund = madeAgo(refundedNaming(order.pay.intent, 25_000, order.id), 61 * 60)
    const oldDispute = madeAgo(disputed(order.pay.intent), 61 * 60)
    expect(await deliver(request, oldRefund.body)).toBe(200)
    expect(await deliver(request, oldDispute.body)).toBe(200)
    expect(await eventRow(oldRefund.id)).toMatchObject({ outcome: 'refund_ahead', order: null })
    expect(await eventRow(oldDispute.id)).toMatchObject({ outcome: 'no_order', order: null })
    expect(await keptAhead(order.pay.intent)).toEqual({ type: 'refund_ahead', cents: '25000', order: null, outcome: 'refund_ahead' })
    expect(await looseAhead(order.pay.intent)).toEqual([false])
    // Nothing on the order yet: it holds no payment
    expect(await personTasks(order.projectId)).toEqual([])
    expect(await orderRow(order.id)).toMatchObject({ paid: null, refunded: null, intent: null })

    const gone = refundedNaming(goneIntent, 25_000, crypto.randomUUID())
    expect(await deliver(request, gone.body)).toBe(200)
    expect(await eventRow(gone.id)).toMatchObject({ outcome: 'no_order', order: null })
    expect(await keptAhead(goneIntent)).toBeUndefined()
    expect(await looseAhead(goneIntent)).toEqual([])
  } finally {
    await forgetAhead([order.pay.intent, goneIntent])
  }
})

test('a refund in full recorded before its payment (after the hour): one task while it waits, the amount never lowered; the payment then lands on an order refunded in full, told once; any event again changes nothing', async ({ request }) => {
  const order = await orderToPay()
  const intent = order.pay.intent
  try {
    // A part, then all of it, each sent twice at once, then the older part again, late: one kept row at the most refunded, one task
    const part = madeAgo(refundedNaming(intent, 25_000, order.id), 2 * 60 * 60)
    const all = madeAgo(refundedNaming(intent, TOTAL, order.id), 2 * 60 * 60)
    expect(await Promise.all([deliver(request, part.body), deliver(request, part.body)])).toEqual([200, 200])
    expect(await keptAhead(intent)).toMatchObject({ cents: '25000', outcome: 'refund_ahead' })
    expect(await Promise.all([deliver(request, all.body), deliver(request, all.body)])).toEqual([200, 200])
    expect(await deliver(request, madeAgo(refundedNaming(intent, 25_000, order.id), 2 * 60 * 60).body)).toBe(200)
    expect(await keptAhead(intent)).toEqual({ type: 'refund_ahead', cents: String(TOTAL), order: null, outcome: 'refund_ahead' })
    expect(await looseAhead(intent)).toEqual([false])
    expect(await orderRow(order.id)).toMatchObject({ paid: null, refunded: null, intent: null })
    expect(await buildTasks(order.id)).toBe(0)

    // The paid event's retry arrives at last, twice at once: paid by Stripe AND refunded in full from the same batch, never "paid in full"
    const paid = completed(order.pay)
    expect(await Promise.all([deliver(request, paid.body), deliver(request, paid.body)])).toEqual([200, 200])
    expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid', order: order.id })
    expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', intent, took: TOTAL, refunded: TOTAL })
    // Its build tasks as any order refunded in full after its payment keeps them (a person decides), and one task saying what happened
    expect(await buildTasks(order.id)).toBe(2)
    expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refunded_ahead', order.number)])
    expect(await looseAhead(intent)).toEqual([true])
    expect(await keptAhead(intent)).toEqual({ type: 'refund_ahead', cents: String(TOTAL), order: order.id, outcome: 'refunded' })

    // The payment's other event, and the refund again: nothing changes, no second task
    expect(await deliver(request, succeeded(order.pay).body)).toBe(200)
    const again = refundedNaming(intent, TOTAL, order.id)
    expect(await deliver(request, again.body)).toBe(200)
    expect(await eventRow(again.id)).toMatchObject({ outcome: 'stale', order: order.id })
    expect(await orderRow(order.id)).toMatchObject({ took: TOTAL, refunded: TOTAL })
    expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refunded_ahead', order.number)])
    expect(await looseAhead(intent)).toEqual([true])
  } finally {
    await forgetAhead([intent])
  }
})

test('a part refund recorded before its payment lands on the order with it: paid, part refunded; a later refund of more raises it as any refund does', async ({ request }) => {
  const order = await orderToPay()
  const intent = order.pay.intent
  try {
    expect(await deliver(request, madeAgo(refundedNaming(intent, 25_000, order.id), 2 * 60 * 60).body)).toBe(200)
    expect(await deliver(request, completed(order.pay).body)).toBe(200)
    expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL, refunded: 25_000 })
    expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refunded_ahead', order.number)])
    expect(await looseAhead(intent)).toEqual([true])
    const more = refundedNaming(intent, 40_000, order.id)
    expect(await deliver(request, more.body)).toBe(200)
    expect(await eventRow(more.id)).toMatchObject({ outcome: 'refunded', order: order.id })
    expect(await orderRow(order.id)).toMatchObject({ refunded: 40_000 })
    // The kept row was applied once: it is not read again, whatever comes
    expect(await keptAhead(intent)).toMatchObject({ cents: '25000', outcome: 'refunded', order: order.id })
  } finally {
    await forgetAhead([intent])
  }
})

test('a stray payment refunded in full before it was recorded (the order was cancelled): it lands refunded, with no task to refund it again', async ({ request }) => {
  const order = await orderToPay()
  const intent = order.pay.intent
  try {
    await database()`update orders set cancelled_at = now() where id = ${order.id}`
    expect(await deliver(request, madeAgo(refundedNaming(intent, TOTAL, order.id), 2 * 60 * 60).body)).toBe(200)
    expect(await looseAhead(intent)).toEqual([false])
    const paid = completed(order.pay)
    expect(await deliver(request, paid.body)).toBe(200)
    expect(await eventRow(paid.id)).toMatchObject({ outcome: 'cancelled', order: order.id })
    expect(await orderRow(order.id)).toMatchObject({ paid: null, cancelled: true, intent, took: TOTAL, refunded: TOTAL })
    expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refunded_ahead', order.number)])
    expect(await looseAhead(intent)).toEqual([true])
  } finally {
    await forgetAhead([intent])
  }
})

test('the customer pays again after the first payment was refunded ahead: the first one\'s event lands as a second payment with no task to refund it, its loose task finished and its kept refund closed; a part refund still leaves the refund task', async ({ request }) => {
  const [whole, part] = [await orderToPay(), await orderToPay()]
  try {
    for (const [order, cents] of [[whole, TOTAL], [part, 25_000]] as const) {
      // P1's paid event is stuck; the owner refunds P1 in Stripe (kept ahead: the order holds no payment yet)
      expect(await deliver(request, madeAgo(refundedNaming(order.pay.intent, cents, order.id), 2 * 60 * 60).body)).toBe(200)
      expect(await looseAhead(order.pay.intent)).toEqual([false])
      // The customer pays again, with P2: the order is paid by it, and holds none of P1's refund
      const again: Payment = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
      expect(await deliver(request, completed(again).body)).toBe(200)
      expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', intent: again.intent, took: TOTAL, refunded: null })
      // P1's event arrives at last: a second payment
      const late = completed(order.pay)
      expect(await deliver(request, late.body)).toBe(200)
      expect(await eventRow(late.id)).toMatchObject({ outcome: 'paid_twice', order: order.id })
      expect(await orderRow(order.id)).toMatchObject({ intent: again.intent, took: TOTAL, refunded: null })
      // Refunded in full already: nothing to refund. Part refunded: the rest is still Stripe's to give back
      expect(await personTasks(order.projectId)).toEqual(cents >= TOTAL ? [] : [personTaskTitle('refund', order.number)])
      expect(await looseAhead(order.pay.intent)).toEqual([true])
      expect(await keptAhead(order.pay.intent)).toEqual({ type: 'refund_ahead', cents: String(cents), order: order.id, outcome: 'paid_twice' })
    }
  } finally {
    await forgetAhead([whole.pay.intent, part.pay.intent])
  }
})

test('two payments whose ids end in the same six characters, both refunded ahead: each has its own task, and one landing on its order finishes only its own', async ({ request }) => {
  const [first, second] = [await orderToPay(), await orderToPay()]
  const end = unique().slice(-6)
  // The same last six characters, so the same title; only the whole id (the task's notes) tells them apart
  first.pay = { ...first.pay, intent: `pi_e2eWebhookOne${end}` }
  second.pay = { ...second.pay, intent: `pi_e2eWebhookTwo${end}` }
  expect(refundAheadTitle(first.pay.intent)).toBe(refundAheadTitle(second.pay.intent))
  try {
    for (const order of [first, second]) expect(await deliver(request, madeAgo(refundedNaming(order.pay.intent, TOTAL, order.id), 2 * 60 * 60).body)).toBe(200)
    expect(await looseAhead(first.pay.intent)).toEqual([false])
    expect(await looseAhead(second.pay.intent)).toEqual([false])
    expect(Number((await database()`select count(*)::int as n from tasks where title = ${refundAheadTitle(first.pay.intent)} and project_id is null`)[0].n)).toBe(2)

    expect(await deliver(request, completed(first.pay).body)).toBe(200)
    expect(await orderRow(first.id)).toMatchObject({ took: TOTAL, refunded: TOTAL })
    expect(await looseAhead(first.pay.intent)).toEqual([true])
    // The other payment's refund still waits, and so does its task
    expect(await looseAhead(second.pay.intent)).toEqual([false])
    expect(await keptAhead(second.pay.intent)).toMatchObject({ outcome: 'refund_ahead', order: null })
    expect(await orderRow(second.id)).toMatchObject({ paid: null, refunded: null })

    expect(await deliver(request, completed(second.pay).body)).toBe(200)
    expect(await orderRow(second.id)).toMatchObject({ took: TOTAL, refunded: TOTAL })
    expect(await looseAhead(second.pay.intent)).toEqual([true])
  } finally {
    await forgetAhead([first.pay.intent, second.pay.intent])
  }
})

test('a refund and its payment sent together after an outage, in either order: the order always ends refunded, never paid in full', async ({ request }) => {
  const intents: string[] = []
  try {
    for (let round = 0; round < 4; round++) {
      const order = await orderToPay()
      intents.push(order.pay.intent)
      const refund = madeAgo(refundedNaming(order.pay.intent, TOTAL, order.id), 2 * 60 * 60)
      const paid = completed(order.pay)
      const sends = round % 2 === 0 ? [refund, paid] : [paid, refund]
      expect(await Promise.all(sends.map((one) => deliver(request, one.body)))).toEqual([200, 200])
      // Whichever batch took the payment's lock first: the refund found the order, or the payment found the refund kept for it
      expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL, refunded: TOTAL })
      expect(['refunded', 'refund_ahead']).toContain((await eventRow(refund.id))?.outcome)
      expect((await keptAhead(order.pay.intent))?.outcome ?? 'refunded').toBe('refunded')
    }
  } finally {
    await forgetAhead(intents)
  }
})

test('an expired session is forgotten only if it is the one the order holds', async ({ request }) => {
  const order = await orderToPay()
  await database()`update orders set stripe_session_id = ${order.pay.session} where id = ${order.id}`
  const other = expired({ ...order.pay, session: `cs_test_e2eWebhook${unique()}` })
  expect(await deliver(request, other.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ session: order.pay.session })
  expect(await eventRow(other.id)).toMatchObject({ outcome: 'ignored' })
  const own = expired(order.pay)
  expect(await deliver(request, own.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ session: null, paid: null })
  expect(await eventRow(own.id)).toMatchObject({ outcome: 'expired' })
  expect(await buildTasks(order.id)).toBe(0)
  expect(await personTasks(order.projectId)).toEqual([])
})

test('a live event outside production is recorded with its own outcome and touches no order', async ({ request }) => {
  const order = await orderToPay()
  const before = await orderRow(order.id)
  const live = eventBody('checkout.session.completed', sessionObject(order.pay, 'paid'), { livemode: true })
  expect(await deliver(request, live.body)).toBe(200)
  expect(await orderRow(order.id)).toEqual(before)
  expect(await buildTasks(order.id)).toBe(0)
  // Recorded under a prefixed id, never under the event's own
  expect(await eventRow(live.id)).toBeUndefined()
  expect(await eventRow(`${WRONG_MODE}${live.id}`)).toMatchObject({ outcome: 'live_outside_production', order: null })
})

test('a wrong-mode delivery first, then the same event in the right mode: the right one still pays the order', async ({ request }) => {
  const order = await orderToPay()
  const id = eventId()
  const wrong = eventBody('checkout.session.completed', sessionObject(order.pay, 'paid'), { id, livemode: true })
  expect(await deliver(request, wrong.body)).toBe(200)
  // Again: the prefixed row is there, so nothing more is written
  expect(await deliver(request, wrong.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, took: null })
  const right = eventBody('checkout.session.completed', sessionObject(order.pay, 'paid'), { id })
  expect(await deliver(request, right.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await eventRow(id)).toMatchObject({ outcome: 'paid', order: order.id })
  expect(await eventRow(`${WRONG_MODE}${id}`)).toMatchObject({ outcome: 'live_outside_production' })
})

test('events at another API version than the pinned one are handled all the same, and raise one owner task however many come', async ({ request }) => {
  const title = apiVersionTitle(false, PINNED_API_VERSION)
  const loose = async () => Number((await database()`select count(*)::int as n from tasks where title = ${title} and project_id is null`)[0].n)
  const sql = database()
  // Serial with nothing else that sends such events; a task left by an aborted run is cleared first
  await sql`delete from tasks where title = ${title} and project_id is null`
  try {
    const [first, second] = [await orderToPay(), await orderToPay()]
    const paid = [first, second].map((order) => eventBody('checkout.session.completed', sessionObject(order.pay, 'paid'), { apiVersion: '2020-08-27' }))
    expect(await Promise.all(paid.map((event) => deliver(request, event.body)))).toEqual([200, 200])
    for (const [at, order] of [first, second].entries()) {
      expect(await orderRow(order.id)).toMatchObject({ via: 'stripe', took: TOTAL })
      expect(await eventRow(paid[at].id)).toMatchObject({ outcome: 'paid' })
    }
    expect(await loose()).toBe(1)
    // Ticked today: still none the same day
    await sql`update tasks set completed_at = now() where title = ${title} and project_id is null`
    const third = await orderToPay()
    expect(await deliver(request, eventBody('checkout.session.completed', sessionObject(third.pay, 'paid'), { apiVersion: '2020-08-27' }).body)).toBe(200)
    expect(await loose()).toBe(1)
    // Ticked more than a day ago: the same trouble again is said again
    await sql`update tasks set created_at = now() - interval '2 days' where title = ${title} and project_id is null`
    const fourth = await orderToPay()
    expect(await deliver(request, eventBody('checkout.session.completed', sessionObject(fourth.pay, 'paid'), { apiVersion: '2020-08-27' }).body)).toBe(200)
    expect(await loose()).toBe(2)
    // The pinned version, and an event naming none, say nothing
    const fifth = await orderToPay()
    await sql`delete from tasks where title = ${title} and project_id is null`
    expect(await deliver(request, completed(fifth.pay).body)).toBe(200)
    expect(await deliver(request, eventBody('checkout.session.async_payment_succeeded', sessionObject(fifth.pay, 'paid'), { apiVersion: null }).body)).toBe(200)
    expect(await loose()).toBe(0)
  } finally {
    await sql`delete from tasks where title = ${title} and project_id is null`
  }
})

test('a body over 64 KB is refused before it is read further, and nothing is written', async ({ request }) => {
  const order = await orderToPay()
  const paid = eventBody('checkout.session.completed', { ...sessionObject(order.pay, 'paid'), padding: 'x'.repeat(64 * 1024) })
  expect(await deliver(request, paid.body)).toBe(413)
  expect(await eventRow(paid.id)).toBeUndefined()
  expect(await orderRow(order.id)).toMatchObject({ paid: null, took: null })
  expect(await buildTasks(order.id)).toBe(0)
})

test('after the paid batch commits, a checkout that read the order before it keeps no session', async ({ request }) => {
  const token = 'e2eWebhookInventedTok2'
  const order = await orderToPay({ token })
  const read = await orderRow(order.id)
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect((await orderRow(order.id)).marker).not.toBe(read.marker)
  const [kept] = await send([storeSession(order.id, { token, marker: read.marker, read: null }, `cs_test_e2eWebhookLate${unique()}`)])
  expect(kept).toEqual([])
  expect(await orderRow(order.id)).toMatchObject({ session: null, via: 'stripe' })
  // The control: from a read taken after it, the same keep takes (the moved marker alone stopped the first)
  const now = await orderRow(order.id)
  expect((await send([storeSession(order.id, { token, marker: now.marker, read: null }, `cs_test_e2eWebhookAfter${unique()}`)]))[0]).toHaveLength(1)
})

test('the run has a signing secret: an unsigned GET is not a webhook', async ({ request }) => {
  expect((await request.get('/api/stripe/webhook')).status()).toBe(405)
  expect(await deliver(request, '{}', signed('{}'))).toBe(400)
})

/** Not paid after all, as the action sends it (the lock, unpayOrder, the reconcile): the order's id when it took. */
const unpay = async (orderId: string) => (await send(orderWrite(orderId, unpayOrder(orderId), null)))[1]

test('not paid after all is refused while Stripe holds the payment, after a part refund too; refunded in full, it is allowed', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([])
  expect(await deliver(request, refunded(order.pay.intent, 25_000).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([])
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe' })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await deliver(request, refunded(order.pay.intent, TOTAL).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([{ id: order.id }])
  // The refunded payment stays recorded on the order: a late event of it must find it (below)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, via: null, intent: order.pay.intent, took: TOTAL, tookAt: true, refunded: TOTAL })
  expect(await buildTasks(order.id)).toBe(0)
})

test('paid, refunded in full, not paid after all, then paid again by card: the new payment is recorded whole, and a late refund of the old one changes nothing', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect(await deliver(request, refunded(order.pay.intent, TOTAL).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([{ id: order.id }])

  const again = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  const paid = completed(again)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid', order: order.id })
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', intent: again.intent, took: TOTAL, tookAt: true, refunded: null, pending: false })
  expect(await buildTasks(order.id)).toBe(2)

  // The old payment's refund arriving late finds no order: it holds the new payment now
  const late = refunded(order.pay.intent, TOTAL)
  expect(await deliver(request, late.body)).toBe(200)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'no_order' })
  expect(await orderRow(order.id)).toMatchObject({ intent: again.intent, took: TOTAL, refunded: null })
  // A part refund of the new payment is the new payment's
  const part = refunded(again.intent, 25_000)
  expect(await deliver(request, part.body)).toBe(200)
  expect(await eventRow(part.id)).toMatchObject({ outcome: 'refunded' })
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', refunded: 25_000 })
})

test('paid, refunded in full, not paid after all, then paid again by bank: clearing, then its success pays; clearing, then its failure leaves it unpaid', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect(await deliver(request, refunded(order.pay.intent, TOTAL).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([{ id: order.id }])

  const bank = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  expect(await deliver(request, completed(bank, 'unpaid').body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: true, intent: bank.intent, took: null, tookAt: false, refunded: null })
  const success = succeeded(bank)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'paid' })
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, intent: bank.intent, took: TOTAL, tookAt: true, refunded: null })
  expect(await buildTasks(order.id)).toBe(2)

  // The same again on a second order, but the bank payment fails
  const other = await orderToPay()
  expect(await deliver(request, completed(other.pay).body)).toBe(200)
  expect(await deliver(request, refunded(other.pay.intent, TOTAL).body)).toBe(200)
  expect(await unpay(other.id)).toEqual([{ id: other.id }])
  const failing = { ...other.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  expect(await deliver(request, completed(failing, 'unpaid').body)).toBe(200)
  const fail = failed(failing)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'failed' })
  expect(await orderRow(other.id)).toMatchObject({ paid: null, pending: false, intent: null, took: null, tookAt: false, refunded: null })
  expect(await buildTasks(other.id)).toBe(0)
  expect(await personTasks(other.projectId)).toEqual([personTaskTitle('failed', other.number)])
})

test('paid by Stripe, refunded in full, then marked not paid after all: a late event of the same payment does not pay it again', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  expect(await buildTasks(order.id)).toBe(2)
  expect(await deliver(request, refunded(order.pay.intent, TOTAL).body)).toBe(200)
  expect(await unpay(order.id)).toEqual([{ id: order.id }])
  const before = await orderRow(order.id)
  expect(before).toMatchObject({ paid: null, via: null, took: TOTAL, refunded: TOTAL, intent: order.pay.intent })
  expect(await buildTasks(order.id)).toBe(0)

  const late = succeeded(order.pay)
  expect(await deliver(request, late.body)).toBe(200)
  expect(await orderRow(order.id)).toEqual(before)
  expect(await buildTasks(order.id)).toBe(0)
  expect(await personTasks(order.projectId)).toEqual([])
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'already_paid', order: order.id })
})

test('two different sessions both paid for one order: the second pays nothing, changes no Stripe column, and adds one refund task', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const before = await orderRow(order.id)
  expect(await buildTasks(order.id)).toBe(2)

  const second = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  const twice = completed(second)
  expect(await deliver(request, twice.body)).toBe(200)
  expect(await orderRow(order.id)).toEqual(before)
  expect(before).toMatchObject({ via: 'stripe', intent: order.pay.intent, took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
  expect(await eventRow(twice.id)).toMatchObject({ outcome: 'paid_twice', order: order.id, object: second.session })
  // Its other event: no second task
  expect(await deliver(request, succeeded(second).body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
})

test('a bank payment started and failed, then a new card session paid: the order is paid by the new payment', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  expect(await deliver(request, failed(order.pay).body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: false, intent: null })

  const card = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  const paid = completed(card)
  expect(await deliver(request, paid.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, intent: card.intent, took: TOTAL, session: null })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('failed', order.number)])
  expect(await eventRow(paid.id)).toMatchObject({ outcome: 'paid', order: order.id })
})

test('a clearing bank payment that fails on an order since paid by hand: no longer clearing, still paid by hand, one task', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ pending: true, intent: order.pay.intent })
  const today = todayInStudio()
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))

  const fail = failed(order.pay)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await orderRow(order.id)).toMatchObject({ pending: false, intent: null, paid: today, via: 'cash', took: null })
  expect(await buildTasks(order.id)).toBe(2)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('failed', order.number)])
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'failed', order: order.id })
  // The same failure's other delivery path (a second failed event): still one task
  expect(await deliver(request, failed(order.pay).body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('failed', order.number)])
})

test('an order is not deleted while a bank payment clears or Stripe holds its money; refunded in full, it is', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  expect((await send(deleteOrderRows(order.id, order.projectId)))[0]).toEqual([])
  expect(await orderRow(order.id)).toMatchObject({ pending: true })

  // A stray payment on a cancelled order: held until it is refunded in full
  const stray = await orderToPay()
  await database()`update orders set cancelled_at = now() where id = ${stray.id}`
  expect(await deliver(request, completed(stray.pay).body)).toBe(200)
  expect((await send(deleteOrderRows(stray.id, stray.projectId)))[0]).toEqual([])
  expect(await deliver(request, refunded(stray.pay.intent, 25_000).body)).toBe(200)
  expect((await send(deleteOrderRows(stray.id, stray.projectId)))[0]).toEqual([])
  expect(await deliver(request, refunded(stray.pay.intent, TOTAL).body)).toBe(200)
  expect((await send(deleteOrderRows(stray.id, stray.projectId)))[0]).toEqual([{ id: stray.id }])
})

test('a bank payment clearing, then the order cancelled: its later success is a stray payment with its refund task', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  await send(orderWrite(order.id, cancelOrderRow(order.id), null))
  const success = succeeded(order.pay)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'cancelled', order: order.id })
  expect(await orderRow(order.id)).toMatchObject({ paid: null, cancelled: true, pending: false, intent: order.pay.intent, took: TOTAL })
  expect(await buildTasks(order.id)).toBe(0)
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])
})

test('a clearing order marked paid by hand is no longer clearing, so not paid after all leaves it unpaid; its later success lands as a stray payment', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  const today = todayInStudio()
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  expect(await orderRow(order.id)).toMatchObject({ paid: today, via: 'cash', pending: false, intent: order.pay.intent })
  const success = succeeded(order.pay)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'paid_by_hand' })
  expect(await orderRow(order.id)).toMatchObject({ paid: today, via: 'cash', pending: false, took: TOTAL })
  expect(await personTasks(order.projectId)).toEqual([personTaskTitle('refund', order.number)])

  // Paid by hand while clearing, then not paid after all: it does not read clearing again
  const other = await orderToPay()
  expect(await deliver(request, completed(other.pay, 'unpaid').body)).toBe(200)
  await send(orderWrite(other.id, payOrder({ id: other.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  expect(await unpay(other.id)).toEqual([{ id: other.id }])
  expect(await orderRow(other.id)).toMatchObject({ paid: null, pending: false })
})

test('a person task finished, then the same trouble again: a second task; the same event again adds none', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  const fail = failed(order.pay)
  expect(await deliver(request, fail.body)).toBe(200)
  const title = personTaskTitle('failed', order.number)
  expect(await personTasks(order.projectId)).toEqual([title])
  await database()`update tasks set completed_at = now() where project_id = ${order.projectId} and title = ${title}`

  const again = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
  expect(await deliver(request, completed(again, 'unpaid').body)).toBe(200)
  const second = failed(again)
  expect(await deliver(request, second.body)).toBe(200)
  const open = async () => (await database()`select count(*)::int as n from tasks where project_id = ${order.projectId} and title = ${title} and completed_at is null`)[0].n
  expect(await personTasks(order.projectId)).toEqual([title, title])
  expect(await open()).toBe(1)
  // The same event delivered again: a duplicate, nothing written
  expect(await deliver(request, second.body)).toBe(200)
  expect(await personTasks(order.projectId)).toEqual([title, title])
})

test('a failure of the payment a cancelled order holds as a stray: stale, the payment and its money stay recorded', async ({ request }) => {
  const order = await orderToPay()
  await database()`update orders set cancelled_at = now() where id = ${order.id}`
  expect(await deliver(request, completed(order.pay).body)).toBe(200)
  const before = await orderRow(order.id)
  expect(before).toMatchObject({ intent: order.pay.intent, took: TOTAL })
  const fail = failed(order.pay)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'stale' })
  expect(await orderRow(order.id)).toEqual(before)
})

test('Stop waiting: the order no longer reads clearing, and the payment stays; a late success still pays it, a late failure is still recorded', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  expect((await send(orderWrite(order.id, stopWaiting(order.id), null)))[1]).toEqual([{ id: order.id }])
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: false, intent: order.pay.intent, took: null })
  const success = succeeded(order.pay)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'paid' })
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, intent: order.pay.intent, took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)

  const other = await orderToPay()
  expect(await deliver(request, completed(other.pay, 'unpaid').body)).toBe(200)
  expect((await send(orderWrite(other.id, stopWaiting(other.id), null)))[1]).toEqual([{ id: other.id }])
  // Again: not clearing, so it takes nothing
  expect((await send(orderWrite(other.id, stopWaiting(other.id), null)))[1]).toEqual([])
  const fail = failed(other.pay)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'failed' })
  expect(await orderRow(other.id)).toMatchObject({ paid: null, pending: false, intent: null })
  expect(await personTasks(other.projectId)).toEqual([personTaskTitle('failed', other.number)])
})

test('a bank payment clearing, then Stop waiting: Delete is still refused, and the late success pays the order', async ({ request }) => {
  const order = await orderToPay()
  expect(await deliver(request, completed(order.pay, 'unpaid').body)).toBe(200)
  expect((await send(orderWrite(order.id, stopWaiting(order.id), null)))[1]).toEqual([{ id: order.id }])
  expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: false, intent: order.pay.intent, took: null })
  // Not clearing any more, but Stripe still holds a payment that has taken nothing yet
  expect((await send(deleteOrderRows(order.id, order.projectId)))[0]).toEqual([])
  const success = succeeded(order.pay)
  expect(await deliver(request, success.body)).toBe(200)
  expect(await eventRow(success.id)).toMatchObject({ outcome: 'paid', order: order.id })
  expect(await orderRow(order.id)).toMatchObject({ paid: todayInStudio(), via: 'stripe', pending: false, intent: order.pay.intent, took: TOTAL })
  expect(await buildTasks(order.id)).toBe(2)
})

test('a failed bank payment, an expired session and a card decline leave no Stripe payment on the order: it can be deleted', async ({ request }) => {
  // A bank payment that failed: the payment is forgotten
  const failedOne = await orderToPay()
  expect(await deliver(request, completed(failedOne.pay, 'unpaid').body)).toBe(200)
  expect(await deliver(request, failed(failedOne.pay).body)).toBe(200)
  expect(await orderRow(failedOne.id)).toMatchObject({ paid: null, pending: false, intent: null, took: null })
  expect((await send(deleteOrderRows(failedOne.id, failedOne.projectId)))[0]).toEqual([{ id: failedOne.id }])

  // A session that expired unpaid (a card decline sends no checkout event at all: the session stays stored, no payment)
  const lapsed = await orderToPay()
  await database()`update orders set stripe_session_id = ${lapsed.pay.session} where id = ${lapsed.id}`
  expect(await orderRow(lapsed.id)).toMatchObject({ intent: null, session: lapsed.pay.session })
  expect(await deliver(request, expired(lapsed.pay).body)).toBe(200)
  expect(await orderRow(lapsed.id)).toMatchObject({ paid: null, pending: false, intent: null, took: null, session: null })
  expect((await send(deleteOrderRows(lapsed.id, lapsed.projectId)))[0]).toEqual([{ id: lapsed.id }])
})

test('a bank payment\'s own completed, arriving after its success, on an order since refunded, un-paid and moved on: stale, never clearing again', async ({ request }) => {
  /** P1 succeeded before its completed came; refunded in full; not paid after all; a second bank payment P2 started. */
  async function movedOn() {
    const order = await orderToPay()
    expect(await deliver(request, succeeded(order.pay).body)).toBe(200)
    expect(await deliver(request, refunded(order.pay.intent, TOTAL).body)).toBe(200)
    expect(await unpay(order.id)).toEqual([{ id: order.id }])
    const second = { ...order.pay, session: `cs_test_e2eWebhook${unique()}`, intent: `pi_e2eWebhook${unique()}` }
    expect(await deliver(request, completed(second, 'unpaid').body)).toBe(200)
    expect(await orderRow(order.id)).toMatchObject({ paid: null, pending: true, intent: second.intent })
    return { order, second }
  }

  // P2 failed: the order is unpaid, not clearing, holding no payment; P1's late completed leaves it so
  const one = await movedOn()
  expect(await deliver(request, failed(one.second).body)).toBe(200)
  const settled = await orderRow(one.order.id)
  expect(settled).toMatchObject({ paid: null, pending: false, intent: null })
  const late = completed(one.order.pay, 'unpaid')
  expect(await deliver(request, late.body)).toBe(200)
  expect(await eventRow(late.id)).toMatchObject({ outcome: 'stale', order: one.order.id })
  expect(await orderRow(one.order.id)).toEqual(settled)

  // P2 still clearing: P1's late completed does not take P2's place, and P2's own failure still lands
  const two = await movedOn()
  const clearing = await orderRow(two.order.id)
  const lateToo = completed(two.order.pay, 'unpaid')
  expect(await deliver(request, lateToo.body)).toBe(200)
  expect(await eventRow(lateToo.id)).toMatchObject({ outcome: 'stale', order: two.order.id })
  expect(await orderRow(two.order.id)).toEqual(clearing)
  const fail = failed(two.second)
  expect(await deliver(request, fail.body)).toBe(200)
  expect(await eventRow(fail.id)).toMatchObject({ outcome: 'failed' })
  expect(await orderRow(two.order.id)).toMatchObject({ paid: null, pending: false, intent: null })
})

test('Settings says when Stripe last wrote, and counts the messages from the wrong mode', async ({ request, context, page, baseURL }) => {
  const order = await orderToPay()
  const live = eventBody('checkout.session.completed', sessionObject(order.pay, 'paid'), { livemode: true })
  expect(await deliver(request, live.body)).toBe(200)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/settings')
  const payments = card(page, 'Payments')
  await expect(payments.getByText(/^Last message from Stripe: Today, \d{1,2}(:\d\d)?(am|pm)$/)).toBeVisible()
  await expect(payments.getByText(/^(1 message|\d+ messages) came from the wrong mode\.$/)).toBeVisible()
  expect(errors).toEqual([])
})
