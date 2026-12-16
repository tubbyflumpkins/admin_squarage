// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { eventReader, testSignatureHeader } from '@/payments/stripe'
import { handleWebhook, type WebhookDeps } from '@/payments/webhook'
import type { Offer } from '@/shipping/rates'
import type { CheckoutRow } from './checkoutRows'
import { CHANGED } from './paidStatements'
import type { CheckoutRead } from './paidWebhook'

// The webhook's path for a website checkout, with every dependency stood in: the row the reader answers, and a
// `send` that records the batches. The SQL itself runs on the tests' database (tests/e2e/paidCheckout.spec.ts).

vi.mock('@/lib/revalidate', () => ({ revalidateOffice: vi.fn() }))

const SECRET = 'whsec_unit_paid_checkout_invented'
const EMAIL = 'invented.buyer@example.com'
const STREET = '12 Invented Street'
const TOKEN = 'tokenTokenTokenTokenTokenToken12'
const dialect = new PgDialect()
const textOf = (statement: SQL) => dialect.sqlToQuery(statement)
const STANDARD: Offer = { id: 'shr_unit', kind: 'carrier', label: 'Standard', amountCents: 1500 }

const row = (over: Partial<CheckoutRow> = {}): CheckoutRow => ({
  id: 'checkout-unit', kind: 'cart', status: 'open', orderId: 'order-unit', statusToken: TOKEN, sessionId: 'cs_test_unitPaid',
  lines: [{ variantId: 'v1', productId: 'p1', title: 'Shelf', variantTitle: 'Oak', collection: 'Tiled', quantity: 2, unitCents: 25_000, fromStock: false, imageSrc: null }],
  subtotalCents: 50_000, delivery: 'ship', contact: { name: null, email: null, phone: null },
  shipTo: { name: 'Pat Invented', address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } },
  offers: { options: [STANDARD], selectedId: STANDARD.id, totals: { subtotalCents: 50_000, shippingCents: 1500, taxCents: 0, totalCents: 51_500 } },
  expiresAt: new Date('2026-12-16T20:00:00Z'), marker: '2026-12-16 15:00:00.123456+00',
  ...over,
})

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_unitPaid', object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', client_reference_id: 'order-unit',
  metadata: { order_id: 'order-unit', checkout_id: 'checkout-unit' }, payment_intent: 'pi_unitPaid', amount_subtotal: 50_000, amount_total: 51_500,
  total_details: { amount_tax: 0, amount_shipping: 1500 },
  shipping_cost: { amount_subtotal: 1500, amount_tax: 0, amount_total: 1500, shipping_rate: STANDARD.id },
  customer_details: { email: EMAIL, name: 'Invented' },
  collected_information: { shipping_details: { name: 'Pat Invented', address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } },
  ...over,
})
const body = (type = 'checkout.session.completed', object: unknown = session()) =>
  JSON.stringify({ id: 'evt_unitPaid654321', object: 'event', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object } })
const reader = () => eventReader({ STRIPE_WEBHOOK_SECRET: SECRET })!
const post = (deps: WebhookDeps, payload = body()) => handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), deps)

function stand(read: (id: string) => CheckoutRead | Promise<CheckoutRead>, answer: (statements: SQL[], at: number) => unknown[][] | Promise<unknown[][]> = (statements) => statements.map((_, i) => (i === 2 ? [{ outcome: 'paid' }] : i === statements.length - 1 ? [{ number: 41 }] : []))) {
  const sent: SQL[][] = []
  const reads: string[] = []
  const deps: WebhookDeps = {
    send: vi.fn(async (statements: SQL[]) => {
      sent.push(statements)
      return (await answer(statements, sent.length)) as never
    }),
    buildOwnerId: vi.fn(async () => 'user-builder'),
    leadTimeDays: vi.fn(async () => 30),
    chargeOrder: vi.fn(async () => ({ held: true, named: null, paying: false })),
    now: () => new Date('2026-12-16T15:00:00Z'),
    production: false,
    readCheckout: vi.fn(async (id: string) => {
      reads.push(id)
      return read(id)
    }),
  }
  return { deps, sent, reads }
}

let logs: string[]
beforeEach(() => {
  logs = []
  vi.spyOn(console, 'log').mockImplementation((...args) => void logs.push(args.join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args) => void logs.push(args.join(' ')))
})
afterEach(() => vi.restoreAllMocks())

const cleanLogs = () => {
  const said = logs.join('\n')
  for (const secret of [EMAIL, STREET, TOKEN, 'Pat Invented', 'pi_unitPaid', 'cs_test_unitPaid', 'checkout-unit', 'order-unit', SECRET]) expect(said).not.toContain(secret)
}

test('a paid session naming a checkout: the row is locked, guarded by its marker, the event recorded, then the order; one batch', async () => {
  const { deps, sent, reads } = stand(() => ({ row: row(), projectId: 'project-unit' }))
  expect(await post(deps)).toEqual({ status: 200 })
  expect(reads).toEqual(['checkout-unit'])
  expect(sent).toHaveLength(1)
  const [lock, guard, record, project, order] = sent[0].map(textOf)
  expect(lock.sql).toContain('for update')
  expect(lock.params).toEqual(['checkout-unit'])
  expect(guard.params).toEqual(['2026-12-16 15:00:00.123456+00', 'checkout-unit'])
  expect(record.sql).toContain('insert into stripe_events')
  expect(record.params.slice(0, 3)).toEqual(['evt_unitPaid654321', 'checkout.session.completed', 'cs_test_unitPaid'])
  expect(record.params).toContain('pi_unitPaid')
  expect(project.sql).toContain('insert into projects')
  expect(order.sql).toContain('insert into orders')
  expect(order.params).toEqual(expect.arrayContaining(['order-unit', 'Pat Invented', EMAIL, 'shipping', 1500, 0, 51_500, 'pi_unitPaid']))
  expect(order.sql).toContain("'stripe'")
  expect(order.sql).toContain("'Website'")
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #41'])
  cleanLogs()
})

test('nothing in the batch sends an email: no statement but an order_emails row mentions mail, and it is queued', async () => {
  const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
  await post(deps)
  const email = sent[0].map(textOf).find((statement) => statement.sql.includes('order_emails'))!
  expect(email.sql).toContain("'confirmation'")
  expect(email.sql).toContain("'queued'")
  expect(email.sql).not.toContain("'sent'")
})

test('the row changed between the read and the batch (the guard\'s code): read again and sent again, then 200', async () => {
  let calls = 0
  const { deps, sent, reads } = stand(
    () => ({ row: row({ marker: `marker-${++calls}` }), projectId: 'project-unit' }),
    (statements, at) => {
      if (at === 1) throw Object.assign(new Error(`failed query with params ${EMAIL}`), { code: CHANGED })
      return statements.map((_, i) => (i === 2 ? [{ outcome: 'paid' }] : i === statements.length - 1 ? [{ number: 7 }] : []))
    },
  )
  expect(await post(deps)).toEqual({ status: 200 })
  expect(reads).toHaveLength(2)
  expect(textOf(sent[0][1]).params[0]).toBe('marker-1')
  expect(textOf(sent[1][1]).params[0]).toBe('marker-2')
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #7'])
  cleanLogs()
})

test('a row that keeps changing: tried three times, then 500 so Stripe sends it again; nothing leaks', async () => {
  const { deps, reads } = stand(() => ({ row: row(), projectId: null }), () => {
    throw Object.assign(new Error(`failed query with params ${EMAIL} ${STREET}`), { code: CHANGED })
  })
  expect(await post(deps)).toEqual({ status: 500 })
  expect(reads).toHaveLength(3)
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): the write failed: Error'])
  cleanLogs()
})

test('any other failed write: 500 after one try', async () => {
  const { deps, reads } = stand(() => ({ row: row(), projectId: null }), () => {
    throw Object.assign(new Error('boom'), { code: '53300' })
  })
  expect(await post(deps)).toEqual({ status: 500 })
  expect(reads).toHaveLength(1)
})

test('the event recorded already (division by zero): 200, said, and nothing else', async () => {
  const { deps } = stand(() => ({ row: row(), projectId: null }), () => {
    throw Object.assign(new Error('x'), { code: '22012' })
  })
  expect(await post(deps)).toEqual({ status: 200 })
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): duplicate'])
})

test('a row this code cannot read, or one of another kind: 500, nothing sent, the money is not guessed at', async () => {
  const unreadable = stand(() => 'unreadable')
  expect(await post(unreadable.deps)).toEqual({ status: 500 })
  expect(unreadable.sent).toHaveLength(0)
  const link = stand(() => ({ row: row({ kind: 'link' }), projectId: null }))
  expect(await post(link.deps)).toEqual({ status: 500 })
  expect(link.sent).toHaveLength(0)
  const orderless = stand(() => ({ row: row({ orderId: null }), projectId: null }))
  expect(await post(orderless.deps)).toEqual({ status: 500 })
  cleanLogs()
})

test('a checkout that does not exist: the event recorded no_checkout with a task naming the payment by its last six characters', async () => {
  const { deps, sent } = stand(() => 'none', (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'no_checkout' }] : [])))
  expect(await post(deps)).toEqual({ status: 200 })
  const [guard, record, task] = sent[0].map(textOf)
  expect(guard.params).toEqual(['checkout-unit'])
  expect(record.sql).toContain("'no_checkout'")
  expect(task.params).toEqual(expect.arrayContaining(['A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …itPaid.']))
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): no_checkout'])
  cleanLogs()
})

test('a session event with no checkout_id takes the old path: the checkout is never read and the statements are the old ones', async () => {
  const { deps, sent, reads } = stand(() => 'none', (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'paid', number: 12 }] : [])))
  const old = body('checkout.session.completed', session({ metadata: { order_id: 'order-unit' } }))
  expect(await post(deps, old)).toEqual({ status: 200 })
  expect(reads).toEqual([])
  const [lock, record, set, task, pay] = sent[0].map(textOf)
  expect(lock.sql).toContain('select id from orders where id =')
  expect(record.sql).toContain('insert into stripe_events')
  expect(set.sql).toContain('stripe_payment_intent_id')
  expect(task.sql).toContain('insert into tasks')
  expect(pay.sql).toContain('paid_via')
  expect(sent[0]).toHaveLength(7)
})

test('an expiry names no read of the row: one batch that locks the checkout, records the event and closes it only for the current session', async () => {
  const { deps, sent, reads } = stand(() => 'none', (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'expired' }] : [])))
  const payload = body('checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null, amount_total: null }))
  expect(await post(deps, payload)).toEqual({ status: 200 })
  expect(reads).toEqual([])
  const [lock, record, close] = sent[0].map(textOf)
  expect(lock.sql).toContain('for update')
  expect(record.sql).toContain('insert into stripe_events')
  expect(close.sql).toContain("set status = 'expired'")
  expect(close.sql).toContain("c.status = 'open'")
  expect(close.params).toContain('cs_test_unitPaid')
})

test('an unpaid completion, an async failure and an unreadable paid session are recorded ignored, and nothing else', async () => {
  for (const payload of [
    body('checkout.session.completed', session({ payment_status: 'unpaid' })),
    body('checkout.session.async_payment_failed', session({ payment_status: 'unpaid' })),
    body('checkout.session.completed', session({ payment_intent: null })),
  ]) {
    const { deps, sent, reads } = stand(() => 'none', (statements) => statements.map(() => [{ outcome: 'ignored' }]))
    expect(await post(deps, payload)).toEqual({ status: 200 })
    expect(reads).toEqual([])
    expect(sent[0]).toHaveLength(1)
    expect(textOf(sent[0][0]).params).toContain('ignored')
  }
})
