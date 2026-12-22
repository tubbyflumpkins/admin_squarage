// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { eventReader, testSignatureHeader } from '@/payments/stripe'
import { handleWebhook, type WebhookDeps } from '@/payments/webhook'
import type { Offer } from '@/shipping/rates'
import type { CheckoutRow } from './checkoutRows'
import { CHANGED, looseOwnerTask } from './paidStatements'
import { raiseLooseTask, type CheckoutRead, type CodeWebhook } from './paidWebhook'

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
  id: 'checkout-unit', kind: 'cart', status: 'open', orderId: 'order-unit', statusToken: TOKEN, sessionId: 'cs_test_unitPaid', shareToken: null, shareOption: null, shareFingerprint: null,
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

/** Where a batch records its event: the one statement that divides by the rows it inserted. */
const recordAtOf = (statements: SQL[]) => statements.findIndex((one) => textOf(one).sql.includes('from recorded) as recorded'))
/** The database's answers for a paid checkout's batch: `paid` where the event is recorded, the order's number last. */
const paidAnswer = (statements: SQL[], number: number) => { const at = recordAtOf(statements); return statements.map((_, i) => (i === at ? [{ outcome: 'paid' }] : i === statements.length - 1 ? [{ number }] : [])) }

function stand(read: (id: string) => CheckoutRead | Promise<CheckoutRead>, answer: (statements: SQL[], at: number) => unknown[][] | Promise<unknown[][]> = (statements) => paidAnswer(statements, 41)) {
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
    // The website's order page is on, as it is wherever a website checkout exists (only an office order's payment asks: paidLink.test.ts runs a checkout's path with it off)
    siteUrl: 'https://www.site.test',
    readCheckout: vi.fn(async (id: string) => {
      reads.push(id)
      return read(id)
    }),
    // No subscriber holds any promotion code, unless a test hands in its own
    codes: { ownCode: async () => null, switchOff: async () => {}, raiseTask: async () => {}, pause: async () => {} },
    // An event recorded already finds no order, unless a test hands in its own reader
    orderNumber: async () => null,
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
  expect(await post(deps)).toEqual({ status: 200, paidOrderNumber: 41 })
  expect(reads).toEqual(['checkout-unit'])
  expect(sent).toHaveLength(1)
  const [payment, lock, guard, record, project, order] = sent[0].map(textOf)
  // The payment's lock first: a refund of this payment that found no order has then finished, or not begun
  expect(payment.sql).toContain('pg_advisory_xact_lock')
  expect(payment.params).toEqual(['payment:pi_unitPaid'])
  expect(recordAtOf(sent[0])).toBe(3)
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

test('a refund of this payment recorded before the order existed is on the order from its insert, and the order is told, in the same batch', async () => {
  const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
  await post(deps)
  const texts = sent[0].map(textOf).map((one) => ({ sql: one.sql.replace(/\s+/g, ' '), params: one.params }))
  const order = texts.find((one) => one.sql.includes('insert into orders'))!
  // refunded_cents is a column of the insert, its value the cents kept for this payment (null when none waits): never "paid in full" for money that went back
  expect(order.sql).toContain('stripe_payment_intent_id, stripe_paid_cents, stripe_paid_at, refunded_cents)')
  expect(order.sql).toContain("(select case when m.object_id ~ '^[0-9]{1,15}$' then least(m.object_id::bigint, 2147483647)::int end from stripe_events m where m.id = ")
  expect(order.sql).toContain("and m.type = 'refund_ahead' and m.outcome = 'refund_ahead')")
  expect(order.params).toContain('refund-ahead:pi_unitPaid')
  // Then: one task on the order, the task in no project finished, the kept row marked applied; all before the confirmation is queued
  const at = (mark: string) => texts.findIndex((one) => one.sql.includes(mark))
  const told = texts.findIndex((one) => one.params.includes('Refunded in Stripe before its payment was recorded: order #'))
  const loose = texts.findIndex((one) => one.params.includes('A Stripe refund came before its payment was recorded. Look at it in Stripe. Payment …itPaid.'))
  const applied = at("update stripe_events m set outcome = 'refunded', order_id = o.id")
  const email = at('insert into order_emails')
  expect(told).toBeGreaterThan(at('insert into orders'))
  expect([loose, applied]).toEqual([told + 1, told + 2])
  expect(email).toBeGreaterThan(applied)
  // Only for an event that pays: never the other event of the same payment, never a second payment
  for (const one of [texts[told], texts[loose], texts[applied]]) {
    expect(one.params).toEqual(expect.arrayContaining(['paid', 'paid_differs', 'order-unit', 'pi_unitPaid', 'refund-ahead:pi_unitPaid']))
    expect(one.params).not.toContain('paid_twice')
    expect(one.params).not.toContain('already_paid')
  }
  // One division in the whole batch
  expect(texts.filter((one) => one.sql.includes('1 /'))).toHaveLength(1)
})

test('a second payment for a checkout\'s order whose refund was kept ahead: the refund task is skipped when the refund covers it, and the kept refund is closed after it', async () => {
  const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
  await post(deps)
  const texts = sent[0].map(textOf).map((one) => ({ sql: one.sql.replace(/\s+/g, ' '), params: one.params }))
  const refundTask = texts.findIndex((one) => one.params.includes('Refund a Stripe payment: order #'))
  const closed = texts.findIndex((one) => one.sql.includes("update stripe_events m set outcome = 'paid_twice'"))
  expect(texts[refundTask].sql).toContain("and m.type = 'refund_ahead' and m.outcome = 'refund_ahead'), -1) < ")
  // against what this payment took, Stripe's own total
  expect(texts[refundTask].params).toEqual(expect.arrayContaining(['refund-ahead:pi_unitPaid', 51_500, 'paid_twice']))
  expect(closed).toBe(refundTask + 2)
  expect(texts[refundTask + 1].sql).toContain('update tasks t set completed_at = now(), updated_at = now() where t.title = ')
  expect(texts[refundTask + 1].params).toEqual(expect.arrayContaining(['The payment in Stripe: pi_unitPaid', 'paid_twice']))
  // the order's number is still the last statement
  expect(texts[texts.length - 1].sql).toContain('select o.number from orders o')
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
      return paidAnswer(statements, 7)
    },
  )
  expect(await post(deps)).toEqual({ status: 200, paidOrderNumber: 7 })
  expect(reads).toHaveLength(2)
  expect(textOf(sent[0][2]).params[0]).toBe('marker-1')
  expect(textOf(sent[1][2]).params[0]).toBe('marker-2')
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

const DUPLICATE = () => {
  throw Object.assign(new Error('x'), { code: '22012' })
}

test('the event recorded already (division by zero): 200, said, and nothing is written again', async () => {
  const { deps, sent } = stand(() => ({ row: row(), projectId: null }), DUPLICATE)
  expect(await post(deps)).toEqual({ status: 200 })
  expect(sent).toHaveLength(1)
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): duplicate'])
})

// The first delivery may have committed and lost its answer (or died before its after-work ran): Stripe sends the event
// again, and the work that is safe to do twice is done again
describe('a paid event recorded already still runs the after-work that is safe to run twice', () => {
  test('its order\'s number is read by the row\'s order id and handed to the route, which sends the confirmation only if it is still waiting', async () => {
    const asked: string[] = []
    const { deps } = stand(() => ({ row: row({ status: 'completed' }), projectId: 'project-unit' }), DUPLICATE)
    const answer = await post({ ...deps, orderNumber: async (orderId) => (asked.push(orderId), 41) })
    expect(answer).toEqual({ status: 200, paidOrderNumber: 41 })
    expect(asked).toEqual(['order-unit'])
    expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): duplicate, order #41'])
  })

  test('no order holds the row\'s order id (the first delivery made none): nothing is handed over', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: null }), DUPLICATE)
    expect(await post({ ...deps, orderNumber: async () => null })).toEqual({ status: 200 })
  })

  test('the read of the number failing never fails the event: 200, one line, and nothing of the error', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: null }), DUPLICATE)
    const answer = await post({ ...deps, orderNumber: async () => { throw new Error(`select … from orders where email = ${EMAIL}`) } })
    expect(answer).toEqual({ status: 200 })
    expect(logs).toEqual(['Stripe checkout …t-unit: its order could not be read for an event recorded already, so no confirmation is sent from here.', 'Stripe event …654321 (checkout.session.completed): duplicate'])
    cleanLogs()
  })

  test('a row that cannot be used, or none: no order is looked for', async () => {
    for (const found of ['none', 'unreadable', { row: row({ lines: [] }), projectId: null }] as CheckoutRead[]) {
      const orderNumber = vi.fn(async () => 41)
      const { deps } = stand(() => found, DUPLICATE)
      expect(await post({ ...deps, orderNumber })).toEqual({ status: 200 })
      expect(orderNumber).not.toHaveBeenCalled()
    }
  })

  test('an event that is not a payment (an expiry, an unpaid completion) recorded already: nothing', async () => {
    const orderNumber = vi.fn(async () => 41)
    for (const payload of [body('checkout.session.expired'), body('checkout.session.completed', session({ payment_status: 'unpaid' }))]) {
      const { deps } = stand(() => ({ row: row(), projectId: null }), DUPLICATE)
      expect(await post({ ...deps, orderNumber }, payload)).toEqual({ status: 200 })
    }
    expect(orderNumber).not.toHaveBeenCalled()
  })
})

test('a row the webhook cannot use (unreadable, a link\'s, no order id, no lines): recorded unreadable_checkout with a task, and 200: a retry would find the same row', async () => {
  const unusable: CheckoutRead[] = ['unreadable', { row: row({ kind: 'link' }), projectId: null }, { row: row({ orderId: null }), projectId: null }, { row: row({ lines: [] }), projectId: null }]
  for (const found of unusable) {
    logs.length = 0
    const { deps, sent } = stand(() => found, (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'unreadable_checkout' }] : [])))
    expect(await post(deps)).toEqual({ status: 200 })
    expect(sent).toHaveLength(1)
    const [lock, record, taskLock, task] = sent[0].map(textOf)
    expect(lock.sql).toContain('for update')
    expect(record.sql).toContain("'unreadable_checkout'")
    expect(taskLock.sql).toContain('pg_advisory_xact_lock')
    expect(task.params).toEqual(expect.arrayContaining(['A payment arrived for a checkout that could not be read. Look at it in Stripe. Payment …itPaid.']))
    expect(sent[0].map((statement) => textOf(statement).sql).join('')).not.toContain('insert into orders')
    expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): unreadable_checkout'])
    cleanLogs()
  }
})

test('a paid session whose core cannot be read: recorded unreadable with a task naming its payment (else its session, else the event); never ignored; 200', async () => {
  for (const [over, title] of [
    [{ amount_total: null }, 'A payment arrived that could not be read. Look at it in Stripe. Payment …itPaid.'],
    [{ amount_total: null, payment_intent: null }, 'A payment arrived that could not be read. Look at it in Stripe. Checkout session …itPaid.'],
    [{ payment_status: undefined }, 'A payment arrived that could not be read. Look at it in Stripe. Payment …itPaid.'],
    [{ payment_status: undefined, payment_intent: null }, 'A payment arrived that could not be read. Look at it in Stripe. Checkout session …itPaid.'],
    [{ amount_total: null, payment_intent: null, id: 5 }, 'A payment arrived that could not be read. Look at it in Stripe. Event …654321.'],
    // A checkout that came to $0 (no_payment_required): no order is made of it yet, so the owner is told, never nothing
    [{ payment_status: 'no_payment_required', payment_intent: null, amount_total: 0 }, 'A payment arrived that could not be read. Look at it in Stripe. Checkout session …itPaid.'],
    [{ payment_status: 'no_payment_required' }, 'A payment arrived that could not be read. Look at it in Stripe. Payment …itPaid.'],
  ] as const) {
    const { deps, sent, reads } = stand(() => 'none', (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'unreadable' }] : [])))
    expect(await post(deps, body('checkout.session.completed', session(over)))).toEqual({ status: 200 })
    expect(reads).toEqual([])
    expect(sent).toHaveLength(1)
    const statements = sent[0].map(textOf)
    expect(statements[1].sql).toContain("'unreadable'")
    expect(statements.some((statement) => statement.params.includes(title))).toBe(true)
    expect(statements.map((statement) => statement.sql).join('')).not.toContain("'ignored'")
  }
})

test('a paid session with a part that cannot be read still makes its order', async () => {
  for (const over of [{ total_details: 'x' }, { shipping_cost: 'x' }, { collected_information: 'x' }, { customer_details: 'x' }, { amount_subtotal: 'x' }]) {
    const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    expect(await post(deps, body('checkout.session.completed', session(over)))).toEqual({ status: 200, paidOrderNumber: 41 })
    expect(sent[0].map((statement) => textOf(statement).sql).some((text) => text.includes('insert into orders')), JSON.stringify(over)).toBe(true)
  }
})

test('a checkout that does not exist: the event recorded no_checkout with a task naming the payment by its last six characters', async () => {
  const { deps, sent } = stand(() => 'none', (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'no_checkout' }] : [])))
  expect(await post(deps)).toEqual({ status: 200 })
  const [guard, record, taskLock, task] = sent[0].map(textOf)
  expect(guard.params).toEqual(['checkout-unit'])
  expect(taskLock.sql).toContain('pg_advisory_xact_lock')
  expect(record.sql).toContain("'no_checkout'")
  expect(task.sql).toContain('not exists (select 1 from tasks t where t.title')
  expect(task.params).toEqual(expect.arrayContaining(['A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …itPaid.']))
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): no_checkout'])
  cleanLogs()
})

test('a session event with no checkout_id takes the old path: the checkout is never read and the statements are the old ones', async () => {
  const { deps, sent, reads } = stand(() => 'none', (statements) => { const at = recordAtOf(statements); return statements.map((_, i) => (i === at ? [{ outcome: 'paid', number: 12 }] : [])) })
  const old = body('checkout.session.completed', session({ metadata: { order_id: 'order-unit' } }))
  expect(await post(deps, old)).toEqual({ status: 200, paidOrderNumber: 12 })
  expect(reads).toEqual([])
  const [payment, lock, record, set, task, , , , , , pay] = sent[0].map(textOf)
  expect(payment.params).toEqual(['payment:pi_unitPaid'])
  expect(lock.sql).toContain('select id from orders where id =')
  expect(record.sql).toContain('insert into stripe_events')
  expect(set.sql).toContain('stripe_payment_intent_id')
  expect(task.sql).toContain('insert into tasks')
  expect(pay.sql).toContain('paid_via')
  // the payment's lock, the order's, the event, the session, the refund task, the three of a refund kept ahead applied, the two of one kept for a second payment, the pay, the two of the reconcile, and last the payer's confirmation queued (2026-12-21)
  expect(sent[0]).toHaveLength(14)
  expect(textOf(sent[0][13]).sql).toContain('insert into order_emails')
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

test('an unpaid completion and an async failure are recorded ignored, and nothing else', async () => {
  for (const payload of [
    body('checkout.session.completed', session({ payment_status: 'unpaid' })),
    body('checkout.session.async_payment_failed', session({ payment_status: 'unpaid' })),
  ]) {
    const { deps, sent, reads } = stand(() => 'none', (statements) => statements.map(() => [{ outcome: 'ignored' }]))
    expect(await post(deps, payload)).toEqual({ status: 200 })
    expect(reads).toEqual([])
    expect(sent[0]).toHaveLength(1)
    expect(textOf(sent[0][0]).params).toContain('ignored')
  }
})

// Discount codes: a cart's session takes a promotion code on the page. The order holds what Stripe took off and the
// code: its text when admin made the code (found by the promotion code's id beside a subscriber), else that id.
describe('a cart paid with a discount code', () => {
  const discounted = (over: Record<string, unknown> = {}) =>
    session({ amount_total: 46_500, total_details: { amount_discount: 5_000, amount_tax: 0, amount_shipping: 1500 }, discounts: [{ coupon: 'invented-coupon', promotion_code: 'promo_unitCart1' }], ...over })
  const flat = (statements: SQL[]) => statements.map(textOf).map((one) => ({ sql: one.sql.replace(/\s+/g, ' '), params: one.params }))

  test('10% off the lines: paid, no task; the order insert writes Stripe\'s discount and, for a code no subscriber holds, the promotion code\'s id', async () => {
    const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    expect(await post(deps, body('checkout.session.completed', discounted()))).toMatchObject({ status: 200, paidOrderNumber: 41 })
    const texts = flat(sent[0])
    const record = texts.find((one) => one.sql.includes('insert into stripe_events'))!
    // "differs" false: the outcome is paid, not paid_differs
    expect(record.params).toContain(false)
    expect(record.params).not.toContain(true)
    const order = texts.find((one) => one.sql.includes('insert into orders'))!
    expect(order.sql).toContain('discount_cents, discount_code')
    // The code is a plain value: the batch never reads the subscribers' table
    expect(texts.map((one) => one.sql).join(' ')).not.toContain('email_subscribers')
    expect(order.params).toEqual(expect.arrayContaining(['order-unit', 1500, 0, 5_000, 'promo_unitCart1', 46_500, 'pi_unitPaid']))
    // What Stripe took is the total after the discount
    expect(order.params).not.toContain(51_500)
    // No flag's task
    expect(texts.filter((one) => one.sql.includes('insert into tasks') && one.params.some((p) => typeof p === 'string' && p.includes('Check')))).toEqual([])
    expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #41'])
    cleanLogs()
    expect(logs.join(' ')).not.toContain('promo_unitCart1')
  })

  test('the batch is the one it was: the same statements in the same order, the event recorded at 3 and the number read last', async () => {
    const plain = stand(() => ({ row: row(), projectId: 'project-unit' }))
    await post(plain.deps)
    const off = stand(() => ({ row: row(), projectId: 'project-unit' }))
    await post(off.deps, body('checkout.session.completed', discounted()))
    const shape = (statements: SQL[]) => flat(statements).map((one) => one.sql.split(' ').slice(0, 4).join(' '))
    expect(shape(off.sent[0])).toEqual(shape(plain.sent[0]))
    expect(recordAtOf(off.sent[0])).toBe(3)
    expect(flat(off.sent[0]).at(-1)!.sql).toContain('select o.number from orders o')
  })

  test('no discount: 0 and null are written, and email_subscribers is not read at all (a paid order never waits on that table)', async () => {
    const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    await post(deps)
    const texts = flat(sent[0])
    const order = texts.find((one) => one.sql.includes('insert into orders'))!
    expect(order.sql).toContain('discount_cents, discount_code')
    expect(texts.map((one) => one.sql).join(' ')).not.toContain('email_subscribers')
    expect(order.params).not.toContain('promo_unitCart1')
  })

  test('a discount that is not what the checkout allows (above the lines, or with another subtotal) still makes the order from what Stripe took, with the amount task', async () => {
    for (const over of [{ amount_total: 1_000, total_details: { amount_discount: 50_500, amount_tax: 0, amount_shipping: 1500 } }, { amount_subtotal: 60_000, amount_total: 45_500, total_details: { amount_discount: 6_000, amount_tax: 0, amount_shipping: 1500 } }]) {
      const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
      expect((await post(deps, body('checkout.session.completed', discounted(over)))).status).toBe(200)
      const texts = flat(sent[0])
      expect(texts.find((one) => one.sql.includes('insert into stripe_events'))!.params).toContain(true)
      expect(texts.find((one) => one.sql.includes('insert into orders'))!.params).toContain(over.total_details.amount_discount)
      expect(texts.some((one) => one.params.includes(' was paid an amount that does not match its checkout. Check it before building.'))).toBe(true)
    }
  })
})

// The code's text is read BEFORE the batch and handed to it as a plain value: a paid event never fails, and never
// waits, on the subscribers' table. Whatever that read does, the order is made.
describe("the order's discount code: the text when a subscriber holds the promotion code, read before the batch", () => {
  const PROMO = 'promo_unitCart1'
  const discounted = () => session({ amount_total: 46_500, total_details: { amount_discount: 5_000, amount_tax: 0, amount_shipping: 1500 }, discounts: [{ coupon: null, promotion_code: PROMO }] })
  const flat = (statements: SQL[]) => statements.map(textOf).map((one) => ({ sql: one.sql.replace(/\s+/g, ' '), params: one.params }))
  const orderOf = (sent: SQL[][]) => flat(sent[0]).find((one) => one.sql.includes('insert into orders'))!
  const run = async (ownCode: CodeWebhook['ownCode']) => {
    const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const answer = await post({ ...deps, codes: { ownCode, switchOff: async () => {}, raiseTask: async () => {}, pause: async () => {} } }, body('checkout.session.completed', discounted()))
    return { answer, sent }
  }

  test("admin's own code: the order holds its text, and no statement of the batch names the subscribers' table", async () => {
    const asked: string[] = []
    const { answer, sent } = await run(async (id) => (asked.push(id), { code: 'WELCOME10-UNIT01' }))
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    expect(asked).toEqual([PROMO])
    expect(orderOf(sent).params).toContain('WELCOME10-UNIT01')
    expect(orderOf(sent).params).not.toContain(PROMO)
    expect(flat(sent[0]).map((one) => one.sql).join(' ')).not.toContain('email_subscribers')
    expect(logs.join(' ')).not.toContain('WELCOME10-UNIT01')
  })

  test('a code no subscriber holds, or a row whose code is empty: the promotion code\'s id', async () => {
    for (const found of [null, { code: null }, { code: '' }, { code: '   ' }]) {
      const { sent } = await run(async () => found)
      expect(orderOf(sent).params).toContain(PROMO)
    }
  })

  test("the read failing (the table missing a column, the database slow): the event is still answered 200 and the order is made, with the promotion code's id", async () => {
    const { answer, sent } = await run(async () => {
      throw Object.assign(new Error(`column s.stripe_promotion_code_id does not exist, ${EMAIL}`), { code: '42703' })
    })
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    expect(orderOf(sent).params).toContain(PROMO)
    expect(orderOf(sent).params).toEqual(expect.arrayContaining(['order-unit', 5_000, 46_500]))
    cleanLogs()
  })

  test('no promotion code on the session: nothing is read', async () => {
    const asked: string[] = []
    const { deps, sent } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    await post({ ...deps, codes: { ownCode: async (id) => (asked.push(id), null), switchOff: async () => {}, raiseTask: async () => {}, pause: async () => {} } })
    expect(asked).toEqual([])
    expect(orderOf(sent).params).not.toContain(PROMO)
  })

  test('the row changing while the payment is recorded reads the checkout again, and the code only once', async () => {
    const asked: string[] = []
    let sends = 0
    const { deps, reads } = stand(() => ({ row: row(), projectId: 'project-unit' }), (statements) => {
      sends += 1
      if (sends === 1) throw Object.assign(new Error('x'), { code: CHANGED })
      return paidAnswer(statements, 41)
    })
    const answer = await post({ ...deps, codes: { ownCode: async (id) => (asked.push(id), { code: 'WELCOME10-UNIT01' }), switchOff: async () => {}, raiseTask: async () => {}, pause: async () => {} } }, body('checkout.session.completed', discounted()))
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    expect(reads).toHaveLength(2)
    expect(asked).toEqual([PROMO])
  })
})

describe('the task for a code left on, written outside any event\'s batch', () => {
  const AT = { ownerId: 'user-builder', today: '2026-12-16' } as const

  test('two statements: the title locked first, then one insert, in no project, for the owner, due today, only while no open task has that title', () => {
    const [lock, insert] = looseOwnerTask('A title.', AT).map(textOf)
    expect(looseOwnerTask('A title.', AT)).toHaveLength(2)
    // The lock the batch's own no-project tasks take: two events at once take turns, and the second sees the first's task
    expect(lock.sql).toBe('select pg_advisory_xact_lock(hashtextextended($1, 0))')
    expect(lock.params).toEqual(['A title.'])
    const flat = insert.sql.replace(/\s+/g, ' ')
    expect(flat).toContain('insert into tasks (id, title, owner_id, due_day, project_id)')
    expect(flat).toContain('where not exists (select 1 from tasks t where t.title = $')
    expect(flat).toContain('t.completed_at is null')
    expect(insert.params).toEqual(['A title.', 'user-builder', '2026-12-16', 'A title.'])
  })

  test('sent as ONE batch (one transaction, so the lock holds over the insert), and the office is refreshed after it', async () => {
    const sent: SQL[][] = []
    const order: string[] = []
    await raiseLooseTask('A title.', AT, async (statements) => void (sent.push(statements), order.push('sent')), () => void order.push('refreshed'))
    expect(sent).toHaveLength(1)
    expect(sent[0].map((one) => textOf(one).sql.replace(/\s+/g, ' ').trim().slice(0, 30))).toEqual(['select pg_advisory_xact_lock(h', 'insert into tasks (id, title, '])
    expect(order).toEqual(['sent', 'refreshed'])
  })

  test('the write failing is thrown to the caller (who logs it), and the office is refreshed all the same: its answer may have been lost after it took', async () => {
    let refreshed = 0
    await expect(raiseLooseTask('A title.', AT, async () => { throw new Error('the batch failed') }, () => void refreshed++)).rejects.toThrow('the batch failed')
    expect(refreshed).toBe(1)
  })
})

// A welcome code carries no limit on its uses at Stripe (Stripe counts a use when Pay is pressed, paid or not), so
// admin switches its OWN code off once an order paid with it is recorded: after the answer, best effort, tried twice.
describe('a code admin made is switched off after its order is recorded', () => {
  const PROMO = 'promo_unitCart1'
  const discounted = (over: Record<string, unknown> = {}) =>
    session({ amount_total: 46_500, total_details: { amount_discount: 5_000, amount_tax: 0, amount_shipping: 1500 }, discounts: [{ coupon: null, promotion_code: PROMO }], ...over })
  /** The codes' world stood in: the subscriber's row that holds the id (or none), and a Stripe that fails the first `failures` switches. */
  function codesOf(options: { ours?: boolean; failures?: number; readFailures?: number; taskFails?: boolean } = {}) {
    const asked: string[] = []
    const off: string[] = []
    /** What happened at Stripe and between, in order: `off`, `pause 2000`. */
    const steps: string[] = []
    const tasks: [string, { ownerId: string | null; today: string }][] = []
    let failures = options.failures ?? 0
    let readFailures = options.readFailures ?? 0
    const codes: CodeWebhook = {
      raiseTask: async (title, at) => {
        tasks.push([title, at])
        if (options.taskFails) throw new Error(`insert into tasks failed for ${EMAIL}`)
      },
      pause: async (ms) => void steps.push(`pause ${ms}`),
      ownCode: async (id) => {
        asked.push(id)
        if (readFailures-- > 0) throw new Error(`select … from email_subscribers where email = ${EMAIL}`)
        return (options.ours ?? true) ? { code: 'WELCOME10-UNIT01' } : null
      },
      switchOff: async (id) => {
        off.push(id)
        steps.push('off')
        if (failures-- > 0) throw new Error(`Stripe said no about ${id} for ${EMAIL}`)
      },
    }
    return { asked, off, steps, tasks, codes }
  }
  const PAID_LINE = 'Stripe event …654321 (checkout.session.completed): paid, order #41'

  test('its own code: handed over to run after the answer, then switched off once, with no second read of the row; nothing is logged', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { asked, off, codes } = codesOf()
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    expect(answer.later).toHaveLength(1)
    // Before the answer: the one read, and no call to Stripe
    expect([asked, off]).toEqual([[PROMO], []])
    await answer.later![0]()
    expect([asked, off]).toEqual([[PROMO], [PROMO]])
    expect(logs).toEqual([PAID_LINE])
  })

  test('the promotion code as an object on the session is the same code', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { off, codes } = codesOf()
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted({ discounts: [{ coupon: null, promotion_code: { id: PROMO, code: 'WELCOME10-UNIT01' } }] })))
    await answer.later![0]()
    expect(off).toEqual([PROMO])
  })

  test('a promotion code no subscriber holds (one the owner made in the Dashboard) is never switched off: nothing is handed over', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { asked, off, codes } = codesOf({ ours: false })
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    expect(answer.later).toBeUndefined()
    expect([asked, off]).toEqual([[PROMO], []])
    expect(logs).toEqual([PAID_LINE])
  })

  test('the read before the batch failed, so it is not known whose the code is: the after-work reads again, and switches off only its own', async () => {
    for (const ours of [true, false]) {
      const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
      const { asked, off, codes } = codesOf({ ours, readFailures: 1 })
      const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
      await answer.later![0]()
      expect(asked).toEqual([PROMO, PROMO])
      expect(off).toEqual(ours ? [PROMO] : [])
    }
  })

  test('Stripe failing once: tried once more after a short pause; nothing is logged and no task is raised', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { off, steps, tasks, codes } = codesOf({ failures: 1 })
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    await answer.later![0]()
    expect(off).toEqual([PROMO, PROMO])
    expect(steps).toEqual(['off', 'pause 2000', 'off'])
    expect(tasks).toEqual([])
    expect(logs).toEqual([PAID_LINE])
  })

  test('switched off at the first try: no pause', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { steps, tasks, codes } = codesOf()
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    await answer.later![0]()
    expect(steps).toEqual(['off'])
    expect(tasks).toEqual([])
  })

  test('both tries failing leaves the owner a task naming the promotion code by its id, due today, once the line is logged; the task failing too changes nothing', async () => {
    const TITLE = `A discount code could not be switched off after a payment used it. Switch it off in Stripe: promotion code ${PROMO}.`
    for (const taskFails of [false, true]) {
      logs = []
      const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
      const { tasks, codes } = codesOf({ failures: 2, taskFails })
      const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
      expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
      await expect(answer.later![0]()).resolves.toBeUndefined()
      expect(tasks).toEqual([[TITLE, { ownerId: 'user-builder', today: '2026-12-16' }]])
      expect(logs[1]).toBe(`Stripe promotion code ${PROMO}: could not be switched off after a payment used it.`)
      expect(logs.slice(2)).toEqual(taskFails ? [`Stripe promotion code ${PROMO}: the task saying so could not be written.`] : [])
      cleanLogs()
    }
  })

  test('Stripe failing twice for a code known to be admin\'s own: the event is still answered 200 with its order, the work does not throw, one line names the promotion code by its id and nothing else, and the task is raised', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { off, tasks, codes } = codesOf({ failures: 2 })
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    await expect(answer.later![0]()).resolves.toBeUndefined()
    expect(off).toHaveLength(2)
    expect(logs).toEqual([PAID_LINE, `Stripe promotion code ${PROMO}: could not be switched off after a payment used it.`])
    expect(tasks).toHaveLength(1)
    cleanLogs()
  })

  // A database without migration 0007, say: the order is made, and whose code it was is never learned. It may be one
  // the owner made in the Dashboard, which was never admin's to end: no task tells the owner to switch it off.
  test('whose code it is could never be read (every read failed): nothing is switched off, NO task is raised, and one line says so by the promotion code\'s id alone', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { asked, off, steps, tasks, codes } = codesOf({ readFailures: 3 })
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
    await expect(answer.later![0]()).resolves.toBeUndefined()
    // Once before the batch, then once at each try, the second after the pause
    expect(asked).toEqual([PROMO, PROMO, PROMO])
    expect(steps).toEqual(['pause 2000'])
    expect(off).toEqual([])
    expect(tasks).toEqual([])
    expect(logs).toEqual([PAID_LINE, `Stripe promotion code ${PROMO}: whose code it is could not be read, so it was left as it is.`])
    cleanLogs()
  })

  test('learned to be admin\'s own only at the second try, and Stripe failing then: it is known now, so the line and the task', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }))
    const { off, tasks, codes } = codesOf({ readFailures: 2, failures: 1 })
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
    await answer.later![0]()
    expect(off).toEqual([PROMO])
    expect(logs).toEqual([PAID_LINE, `Stripe promotion code ${PROMO}: could not be switched off after a payment used it.`])
    expect(tasks).toHaveLength(1)
    cleanLogs()
  })

  test('an order whose amounts differ was still paid with the code: switched off all the same', async () => {
    const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }), (statements) => { const at = recordAtOf(statements); return statements.map((_, i) => (i === at ? [{ outcome: 'paid_differs' }] : i === statements.length - 1 ? [{ number: 41 }] : [])) })
    const { off, codes } = codesOf()
    const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted({ amount_subtotal: 60_000, amount_total: 45_500, total_details: { amount_discount: 6_000, amount_tax: 0, amount_shipping: 1500 } })))
    await answer.later![0]()
    expect(off).toEqual([PROMO])
  })

  // Every first handling of a paid CART payment that used the code ends the code, whether or not it made an order of its own
  describe('a payment that made no order of its own', () => {
    const outcomeOf = (outcome: string) => (statements: SQL[]) => { const at = recordAtOf(statements); return statements.map((_, i) => (i === at ? [{ outcome }] : i === statements.length - 1 ? [{ number: 41 }] : [])) }
    const flagged = (over: Record<string, unknown> = {}) => body('checkout.session.completed', discounted({ allow_promotion_codes: true, ...over }))

    test('a second payment for an order already paid (paid_twice), or the other event of one payment (already_paid): switched off', async () => {
      for (const outcome of ['paid_twice', 'already_paid']) {
        const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }), outcomeOf(outcome))
        const { off, codes } = codesOf()
        const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
        expect(answer.status).toBe(200)
        for (const work of answer.later ?? []) await work()
        expect(off, outcome).toEqual([PROMO])
      }
    })

    test('a checkout that does not exist, or a row that cannot be read: no row says whose session it was, so the session does (only a cart\'s is made to take codes)', async () => {
      for (const found of ['none', 'unreadable'] as const) {
        for (const takes of [true, false]) {
          const { deps } = stand(() => found, outcomeOf(found === 'none' ? 'no_checkout' : 'unreadable_checkout'))
          const { off, codes } = codesOf()
          const answer = await post({ ...deps, codes }, takes ? flagged() : body('checkout.session.completed', discounted()))
          expect(answer.status).toBe(200)
          for (const work of answer.later ?? []) await work()
          expect(off, `${found} ${takes}`).toEqual(takes ? [PROMO] : [])
        }
      }
    })

    test('a cart\'s row that cannot be used (no lines, no order id): switched off, by the row\'s own kind', async () => {
      for (const over of [{ lines: [] }, { orderId: null }]) {
        const { deps } = stand(() => ({ row: row(over), projectId: 'project-unit' }), outcomeOf('unreadable_checkout'))
        const { off, codes } = codesOf()
        const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
        for (const work of answer.later ?? []) await work()
        expect(off).toEqual([PROMO])
      }
    })

    test('such an event delivered again (recorded already) switches the code off again: its first delivery may never have got to it, and twice is harmless', async () => {
      const { deps } = stand(() => 'none' as const, DUPLICATE)
      const { off, codes } = codesOf()
      const answer = await post({ ...deps, codes }, flagged())
      expect(answer.later).toHaveLength(1)
      for (const work of answer.later ?? []) await work()
      expect(off).toEqual([PROMO])
    })
  })

  test('no discount, or a discount with no promotion code: nothing is handed over and nothing is switched off, on a first delivery and on a second', async () => {
    for (const payload of [body(), body('checkout.session.completed', discounted({ discounts: [{ coupon: 'invented-coupon', promotion_code: null }] }))]) {
      for (const answerOf of [undefined, DUPLICATE]) {
        const { deps } = stand(() => ({ row: row(), projectId: 'project-unit' }), answerOf)
        const { off, codes } = codesOf()
        const answer = await post({ ...deps, codes }, payload)
        expect(answer.status).toBe(200)
        expect(answer.later).toBeUndefined()
        expect(off).toEqual([])
      }
    }
  })

  test('an event recorded already, paid with admin\'s own code: switched off again after the answer (the first delivery may have died before it did), and a code no subscriber holds is left alone as ever', async () => {
    for (const ours of [true, false]) {
      const { deps } = stand(() => ({ row: row({ status: 'completed' }), projectId: 'project-unit' }), DUPLICATE)
      const { off, codes } = codesOf({ ours })
      const answer = await post({ ...deps, codes }, body('checkout.session.completed', discounted()))
      expect(answer.status).toBe(200)
      expect(off).toEqual([])
      for (const work of answer.later ?? []) await work()
      expect(off).toEqual(ours ? [PROMO] : [])
    }
  })

  // A cart paid through an OLD session of its row (the flag old_session): the row's current session is not the one
  // paid, and stays payable for its four hours unless it is expired
  describe('the row\'s own current session, when it is not the one paid', () => {
    const expiring = (fail = false) => {
      const expired: string[] = []
      const links = { rows: async () => [], openSessions: async () => [], expireSession: async (id: string) => { if (fail) throw new Error(`Stripe said no about ${id} for ${EMAIL}`); expired.push(id) } }
      return { expired, links }
    }

    test('expired after the answer, on a first delivery and on one recorded already; the paid session is never asked about', async () => {
      for (const answerOf of [undefined, DUPLICATE]) {
        const { deps } = stand(() => ({ row: row({ sessionId: 'cs_test_unitNewer' }), projectId: 'project-unit' }), answerOf)
        const { expired, links } = expiring()
        const answer = await post({ ...deps, links })
        expect(answer.status).toBe(200)
        expect(expired).toEqual([])
        expect(answer.later).toHaveLength(1)
        await answer.later![0]()
        expect(expired).toEqual(['cs_test_unitNewer'])
      }
    })

    test('paid through its current session, or a row with no session: nothing is handed over', async () => {
      for (const sessionId of ['cs_test_unitPaid', null]) {
        const { deps } = stand(() => ({ row: row({ sessionId }), projectId: 'project-unit' }))
        const { expired, links } = expiring()
        const answer = await post({ ...deps, links })
        expect(answer.later).toBeUndefined()
        expect(expired).toEqual([])
      }
    })

    test('Stripe failing: one line by the last six characters, never thrown, and the event stands', async () => {
      const { deps } = stand(() => ({ row: row({ sessionId: 'cs_test_unitNewer' }), projectId: 'project-unit' }))
      const { links } = expiring(true)
      const answer = await post({ ...deps, links })
      expect(answer).toMatchObject({ status: 200, paidOrderNumber: 41 })
      await expect(answer.later![0]()).resolves.toBeUndefined()
      expect(logs.filter((line) => line.includes('could not be expired'))).toEqual(['Stripe checkout …t-unit: its own session …tNewer, not the one paid, could not be expired'])
      cleanLogs()
      expect(logs.join('\n')).not.toContain('Stripe said no')
    })
  })
})
