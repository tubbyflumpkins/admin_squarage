// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { apiVersionTitle, personTaskTitle, refundAheadId, refundAheadNotes, refundAheadTitle } from './payment'
import { apiVersionTask, chargeOrderRead } from './statements'
import { STRIPE_API_VERSION, eventReader, testSignatureHeader, type EventReader } from './stripe'
import { orderPageOn, orderSiteUrl } from '@/mail/orderPage'
import { EARLY_CHARGE_RETRY_SECONDS, handleWebhook, liveWebhookDeps, otherApiVersion, readRawBody, waitsForItsPayment, type WebhookDeps } from './webhook'

// The handler with every dependency stood in: a reader built on a signing secret this test owns (events signed by
// the SDK's own test helper), and a `send` that records the batches and answers as the database would. The SQL
// itself runs against the tests' database in tests/e2e/webhook.spec.ts.

vi.mock('@/lib/revalidate', () => ({ revalidateOffice: vi.fn() }))

const SECRET = 'whsec_unit_webhook_invented'
const EMAIL = 'invented.customer@example.com'
const STREET = '1 Invented Way'
const dialect = new PgDialect()
const textOf = (statement: SQL) => dialect.sqlToQuery(statement)

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_unitInventedAbc123',
  object: 'checkout.session',
  mode: 'payment',
  payment_status: 'paid',
  currency: 'usd',
  client_reference_id: 'e2e-invented-order',
  metadata: { order_id: 'e2e-invented-order' },
  payment_intent: 'pi_unitInvented',
  amount_total: 50_000,
  total_details: { amount_tax: 0 },
  automatic_tax: { enabled: false, status: null },
  customer_details: { email: EMAIL },
  collected_information: { shipping_details: { address: { line1: STREET, city: 'Testville', state: 'NY', postal_code: '10001', country: 'US' } } },
  ...over,
})

const body = (type = 'checkout.session.completed', object: unknown = session(), over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'evt_unitInvented654321', object: 'event', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object }, ...over })

const reader = () => eventReader({ STRIPE_WEBHOOK_SECRET: SECRET })!

/** Where a batch records its event: the one statement that divides by the rows it inserted (recordEvent). */
const recordAtOf = (statements: SQL[]) => statements.findIndex((one) => textOf(one).sql.includes('from recorded) as recorded'))
/** The database's answers for a batch: `row` where the event is recorded (wherever that is in the batch), nothing elsewhere. */
const answering = (row: { outcome: string; number: number | null }) => (statements: SQL[]) => { const at = recordAtOf(statements); return statements.map((_, i) => (i === at ? [row] : [])) }

function deps(answer: (statements: SQL[]) => unknown[][] | Promise<unknown[][]> = answering({ outcome: 'paid', number: 12 }), over: Partial<WebhookDeps> = {}) {
  const sent: SQL[][] = []
  const stand: WebhookDeps = {
    send: vi.fn(async (statements: SQL[]) => {
      sent.push(statements)
      return (await answer(statements)) as never
    }),
    buildOwnerId: vi.fn(async () => 'user-builder'),
    leadTimeDays: vi.fn(async () => 30),
    // As today unless a test says otherwise: an order holds the charge's payment
    chargeOrder: vi.fn(async () => ({ held: true, named: null, paying: false })),
    now: () => new Date('2026-12-14T15:00:00Z'),
    production: false,
    // The website's order page is on unless a test says otherwise
    siteUrl: 'https://www.site.test',
    ...over,
  }
  return { stand, sent }
}

let logs: string[]
beforeEach(() => {
  logs = []
  vi.spyOn(console, 'log').mockImplementation((...args) => void logs.push(args.join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args) => void logs.push(args.join(' ')))
})
afterEach(() => vi.restoreAllMocks())

test('no signing secret: 500, nothing read, and the log says so without any value', async () => {
  const { stand } = deps()
  expect(await handleWebhook(body(), 'anything', null, stand)).toEqual({ status: 500 })
  expect(stand.send).not.toHaveBeenCalled()
  expect(stand.buildOwnerId).not.toHaveBeenCalled()
  expect(logs.join('\n')).toContain('STRIPE_WEBHOOK_SECRET is not set')
})

test('a forged, changed, missing or stale signature: 400, and nothing sent to the database; one fixed log line each', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { stand } = deps()
  const payload = body()
  const now = Math.floor(Date.now() / 1000)
  for (const signature of [
    testSignatureHeader(payload, 'whsec_someone_else'),
    '',
    'v1=nonsense',
    testSignatureHeader(payload, SECRET, now - 301),
  ]) {
    expect(await handleWebhook(payload, signature, reader(), stand)).toEqual({ status: 400 })
  }
  expect(await handleWebhook(payload.replace('50000', '1'), testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 400 })
  expect(stand.send).not.toHaveBeenCalled()
  expect(stand.buildOwnerId).not.toHaveBeenCalled()
  expect(logged).toHaveBeenCalledTimes(5)
  for (const [line] of logged.mock.calls) expect(line).toBe('Stripe webhook: a body was refused, its signature did not verify.')
  logged.mockRestore()
})

test('a paid session: one batch, through the order\'s lock, paid via stripe on the event\'s day, due after the lead time', async () => {
  const { stand, sent } = deps()
  const payload = body()
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
  expect(sent).toHaveLength(1)
  const [payment, lock, record, set, task, aheadTask, aheadLoose, aheadApplied, , , pay] = sent[0].map(textOf)
  // The payment's lock first (a refund of this payment recorded ahead of it is then found), then the order's
  expect(payment.sql).toContain('pg_advisory_xact_lock')
  expect(payment.params).toEqual(['payment:pi_unitInvented'])
  expect(lock.sql).toContain('for update')
  expect(recordAtOf(sent[0])).toBe(2)
  expect([aheadTask, aheadLoose, aheadApplied].map((one) => one.sql.includes('refund-ahead') || one.params.includes('refund-ahead:pi_unitInvented'))).toEqual([true, true, true])
  expect(record.sql).toContain('insert into stripe_events')
  expect(record.sql).toContain('on conflict (id) do nothing')
  expect(record.params.slice(0, 3)).toEqual(['evt_unitInvented654321', 'checkout.session.completed', 'cs_test_unitInventedAbc123'])
  expect(set.params).toEqual(expect.arrayContaining(['pi_unitInvented', 50_000, EMAIL]))
  expect(task.params).toEqual(expect.arrayContaining(['Refund a Stripe payment: order #', 'user-builder', '2026-12-14']))
  expect(pay.sql).toContain('paid_via')
  expect(pay.params).toEqual(expect.arrayContaining(['stripe']))
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #12'])
})

test('a duplicate (the batch failed with recordEvent\'s division by zero): 200, said, and nothing else', async () => {
  const { stand } = deps(() => {
    throw Object.assign(new Error(`failed query with params ${EMAIL}`), { code: '22012' })
  })
  const payload = body()
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): duplicate'])
})

// Ruled 2026-12-21: the payer of an office order gets the order confirmation once it is paid (nobody else mails them:
// Stripe's own receipt is off, and only a website order queued one)
describe("the payer's confirmation, for an order paid through a pay link", () => {
  const queues = (statements: SQL[]) => statements.map(textOf).filter((one) => one.sql.includes('insert into order_emails'))

  test('a paid session queues one confirmation, last in the batch: to the email the payer typed, only when this event paid the order, and never a second row', async () => {
    const { stand, sent } = deps()
    const payload = body()
    await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)
    const all = sent[0].map(textOf)
    const [queue] = queues(sent[0])
    expect(queues(sent[0])).toHaveLength(1)
    expect(all.at(-1)).toEqual(queue)
    expect(queue.sql).toContain("'confirmation'")
    expect(queue.sql).toContain("'queued'")
    expect(queue.sql).toContain('on conflict do nothing')
    // The payer's address, the order by its id, and the gate: this event recorded as one that pays
    expect(queue.params).toEqual(expect.arrayContaining([EMAIL, 'e2e-invented-order', 'evt_unitInvented654321', 'paid', 'paid_differs']))
    for (const never of ['cancelled', 'paid_by_hand', 'no_items', 'paid_twice', 'already_paid']) expect(queue.params).not.toContain(never)
    // Nothing of the order is written by it: the order's own typed email is never replaced by the payer's
    expect(queue.sql).not.toContain('update orders')
  })

  // Ruled 2026-12-22: until the website's order page is switched on (STORE_SITE_URL unset: Production until the
  // website's push), a paid office order is as it is live today. The email would only be refused when built
  // (buildOrderEmail, by the same test: orderPageOn), and every paid order's page would read "Confirmation failed"
  test("the website's order page not switched on: no confirmation is queued, and the rest of the batch is the same, statement for statement", async () => {
    for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
      const on = deps()
      const off = deps(undefined, { siteUrl: null })
      const payload = body(type)
      expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), off.stand)).toEqual({ status: 200, paidOrderNumber: 12 })
      await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), on.stand)
      expect(queues(off.sent[0]), type).toEqual([])
      expect(off.sent[0].map(textOf)).toEqual(on.sent[0].map(textOf).slice(0, -1))
      expect(queues(on.sent[0])).toHaveLength(1)
    }
  })

  test("this server reads the order page's switch as the emails do: STORE_SITE_URL as an origin, or off", () => {
    expect(liveWebhookDeps({}).siteUrl).toBeNull()
    expect(liveWebhookDeps({ STORE_SITE_URL: '  ' }).siteUrl).toBeNull()
    expect(liveWebhookDeps({ STORE_SITE_URL: 'not an address' }).siteUrl).toBeNull()
    expect(liveWebhookDeps({ STORE_SITE_URL: 'https://www.site.test/' }).siteUrl).toBe('https://www.site.test')
    for (const env of [{}, { STORE_SITE_URL: 'https://www.site.test' }]) expect(orderPageOn(liveWebhookDeps(env).siteUrl)).toBe(orderPageOn(orderSiteUrl(env)))
  })

  test('a bank payment that cleared (async_payment_succeeded) queues it too', async () => {
    const { stand, sent } = deps()
    const payload = body('checkout.session.async_payment_succeeded')
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    expect(queues(sent[0])).toHaveLength(1)
  })

  test('nothing is queued while a bank payment is clearing, when one fails, when a session expires, for a refund or a dispute', async () => {
    const cases: [string, unknown][] = [
      ['checkout.session.completed', session({ payment_status: 'unpaid' })],
      ['checkout.session.async_payment_failed', session({ payment_status: 'unpaid' })],
      ['checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null })],
      ['charge.refunded', { id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 100 }],
      ['charge.dispute.created', { id: 'du_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented' }],
    ]
    for (const [type, object] of cases) {
      const { stand, sent } = deps(answering({ outcome: 'ignored', number: null }))
      const payload = body(type, object)
      await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)
      expect(queues(sent[0]), type).toEqual([])
    }
  })

  test("a refund's event, recorded or sent again, never asks for the confirmation to be sent: only a payment does", async () => {
    const refund = ['charge.refunded', { id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 100, metadata: { order_id: 'e2e-invented-order' } }] as const
    // Recorded: the order's number is known to the batch, and still nothing is handed to the mail
    const orderNumber = vi.fn(async () => 12)
    const first = deps(answering({ outcome: 'refunded', number: 12 }), { orderNumber })
    const payload = body(...refund)
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), first.stand)).toEqual({ status: 200 })
    // Again (Stripe retries): a duplicate of a refund is not a duplicate of a payment, so the order's number is not even read
    const again = deps(() => {
      throw Object.assign(new Error('division by zero'), { code: '22012' })
    }, { orderNumber })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), again.stand)).toEqual({ status: 200 })
    expect(orderNumber).not.toHaveBeenCalled()
  })

  test('a session with no email on it: the order\'s own typed email is the one mailed, and a row is queued only if there is one', async () => {
    const { stand, sent } = deps()
    const payload = body('checkout.session.completed', session({ customer_details: null }))
    await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)
    const [queue] = queues(sent[0])
    expect(queue.sql).toContain('o.customer_email')
    expect(queue.sql).toMatch(/<> ''/)
  })

  test('a paid event recorded already: the order\'s number is handed over again, so a confirmation still waiting is sent (the first delivery may never have reached its send)', async () => {
    const duplicate = () => {
      throw Object.assign(new Error('division by zero'), { code: '22012' })
    }
    const orderNumber = vi.fn(async () => 12)
    const { stand } = deps(duplicate, { orderNumber })
    const payload = body()
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    expect(orderNumber.mock.calls).toEqual([['e2e-invented-order']])
    expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): duplicate, order #12'])

    // The read failing, or finding no order, never changes what Stripe is told about an event that is recorded
    for (const read of [vi.fn(async () => null), vi.fn(async () => { throw new Error(`failed query with params ${EMAIL}`) })]) {
      const failing = deps(duplicate, { orderNumber: read })
      expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), failing.stand)).toEqual({ status: 200 })
    }
    expect(logs.join(' ')).not.toContain(EMAIL)

    // Only a paid session's event asks: a duplicate of any other event reads nothing
    for (const [type, object] of [['checkout.session.completed', session({ payment_status: 'unpaid' })], ['checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null })]] as const) {
      const other = vi.fn(async () => 12)
      const again = body(type, object)
      expect(await handleWebhook(again, testSignatureHeader(again, SECRET), reader(), deps(duplicate, { orderNumber: other }).stand)).toEqual({ status: 200 })
      expect(other).not.toHaveBeenCalled()
    }
  })

  test("this server's own dependencies read the order's number", () => {
    expect(liveWebhookDeps({}).orderNumber).toBeTypeOf('function')
  })
})

test('a write that failed: 500 so Stripe retries, logged by the error\'s name, never its message (it carries the email)', async () => {
  const { stand } = deps(() => {
    throw Object.assign(new Error(`Failed query: params ${EMAIL} ${STREET}`), { name: 'NeonDbError', code: '23505' })
  })
  const payload = body()
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 500 })
  expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): the write failed: NeonDbError'])
  expect(logs.join(' ')).not.toContain(EMAIL)
  expect(logs.join(' ')).not.toContain(STREET)
})

test('a batch that answers no outcome is a failure: 500', async () => {
  const { stand } = deps(() => [[], [{ outcome: null, number: null }]])
  const payload = body()
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 500 })
})

// The final review's I1: the webhook's "production" is the shared test, so a laptop holding Production's settings acts on test events only
test("this server's own dependencies: production only when VERCEL_ENV and NODE_ENV both say so", () => {
  expect(liveWebhookDeps({ VERCEL_ENV: 'production', NODE_ENV: 'production' }).production).toBe(true)
  for (const env of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: 'production', NODE_ENV: 'development' }, { NODE_ENV: 'production' }, { VERCEL_ENV: 'preview', NODE_ENV: 'production' }, {}]) {
    expect(liveWebhookDeps(env).production, JSON.stringify(env)).toBe(false)
  }
})

test('a live event outside production, and a test event in production: recorded with their own outcome, no order touched', async () => {
  const live = body('checkout.session.completed', session(), { livemode: true })
  const outside = deps((statements) => [[{ outcome: 'live_outside_production', number: null }], ...statements.slice(1).map(() => [])])
  expect(await handleWebhook(live, testSignatureHeader(live, SECRET), reader(), outside.stand)).toEqual({ status: 200 })
  expect(outside.sent[0]).toHaveLength(1)
  const [record] = outside.sent[0].map(textOf)
  expect(record.sql).toContain('insert into stripe_events')
  expect(record.sql).not.toContain('update orders')
  expect(record.params).toEqual(expect.arrayContaining(['live_outside_production']))
  // Under a prefixed id, never the event's own: the right mode's delivery of it is not a duplicate
  const liveId = String(JSON.parse(live).id)
  expect(record.params).toEqual(expect.arrayContaining([`wrong-mode:${liveId}`]))
  expect(record.params).not.toContain(liveId)

  const test = body()
  const inside = deps((statements) => [[{ outcome: 'test_in_production', number: null }], ...statements.slice(1).map(() => [])], { production: true })
  expect(await handleWebhook(test, testSignatureHeader(test, SECRET), reader(), inside.stand)).toEqual({ status: 200 })
  expect(inside.sent[0]).toHaveLength(1)
  expect(textOf(inside.sent[0][0]).params).toEqual(expect.arrayContaining(['test_in_production', `wrong-mode:${String(JSON.parse(test).id)}`]))
  expect(inside.stand.buildOwnerId).not.toHaveBeenCalled()
})

test('an event the webhook does not act on: recorded as ignored, 200', async () => {
  const { stand, sent } = deps((statements) => [[{ outcome: 'ignored', number: null }], ...statements.slice(1).map(() => [])])
  const payload = body('payment_intent.succeeded', { id: 'pi_unitInvented' })
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
  expect(sent[0]).toHaveLength(1)
  expect(textOf(sent[0][0]).params).toEqual(expect.arrayContaining(['evt_unitInvented654321', 'payment_intent.succeeded', 'pi_unitInvented', 'ignored']))
})

test('each effect is its own batch, its event row right after its locks', async () => {
  const cases: [string, unknown, string][] = [
    ['checkout.session.completed', session({ payment_status: 'unpaid' }), 'payment_pending_at'],
    ['checkout.session.async_payment_failed', session({ payment_status: 'unpaid' }), 'A bank payment failed: order #'],
    ['checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null }), 'stripe_session_id = null'],
    ['charge.refunded', { id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 100 }, 'refunded_cents'],
    ['charge.dispute.created', { id: 'du_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented' }, 'Stripe dispute: order #'],
  ]
  for (const [type, object, marks] of cases) {
    const { stand, sent } = deps(answering({ outcome: 'ignored', number: null }))
    const payload = body(type, object)
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    const texts = sent[0].map(textOf)
    // Every statement before the event's row is a lock: the order's, and for a refund the payment's before it
    const at = recordAtOf(sent[0])
    expect(at).toBe(type === 'charge.refunded' ? 2 : 1)
    for (const lock of texts.slice(0, at)) expect(lock.sql).toMatch(/for update|pg_advisory_xact_lock/)
    expect(texts[at - 1].sql).toContain('for update')
    expect(texts[at].sql).toContain('insert into stripe_events')
    expect(texts.map((one) => `${one.sql} ${one.params.join(' ')}`).join('\n')).toContain(marks)
  }
})

test('a charge not in USD, and a session the app did not make: recorded as matching no order, one statement, no order touched', async () => {
  const cases: [string, unknown][] = [
    ['charge.refunded', { id: 'ch_unitInvented', currency: 'eur', payment_intent: 'pi_unitInvented', amount_refunded: 100 }],
    ['checkout.session.async_payment_failed', session({ payment_status: 'unpaid', metadata: null })],
    ['checkout.session.expired', session({ payment_status: 'unpaid', metadata: { order_id: 'someone-else' } })],
  ]
  for (const [type, object] of cases) {
    const { stand, sent } = deps((statements) => [[{ outcome: 'no_order', number: null }], ...statements.slice(1).map(() => [])])
    const payload = body(type, object)
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent[0]).toHaveLength(1)
    expect(textOf(sent[0][0]).params).toEqual(expect.arrayContaining(['no_order']))
  }
})

test("a reader's other failure (not a bad signature) is 500", async () => {
  const broken: EventReader = {
    read: () => {
      throw new TypeError('unexpected')
    },
  }
  const { stand } = deps()
  expect(await handleWebhook('{}', 'x', broken, stand)).toEqual({ status: 500 })
})

describe('a refund ahead of its order', () => {
  const NOW_SECONDS = new Date('2026-12-14T15:00:00Z').getTime() / 1000
  // Old enough never to wait (the hour is up): the batch runs
  const OLD = NOW_SECONDS - 2 * EARLY_CHARGE_RETRY_SECONDS
  const charge = (over: Record<string, unknown> = {}) => ({ id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 50_000, metadata: { order_id: 'order-unit-1' }, ...over })
  const flat = (statement: SQL) => { const { sql: text, params } = textOf(statement); return { sql: text.replace(/\s+/g, ' '), params } }
  const LOOSE = 'A Stripe refund came before its payment was recorded. Look at it in Stripe. Payment …vented.'

  const refund = async (outcome: string, object = charge()) => {
    logs = []
    const { stand, sent } = deps(answering({ outcome, number: outcome === 'refunded' || outcome === 'stale' ? 12 : null }))
    const payload = body('charge.refunded', object, { created: OLD })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent).toHaveLength(1)
    return { stand, statements: sent[0], texts: sent[0].map(flat) }
  }

  test('the words: the task names the payment by its last six characters only; the kept row has one id per payment, never an event\'s', () => {
    expect(refundAheadTitle('pi_unitInvented123456')).toBe('A Stripe refund came before its payment was recorded. Look at it in Stripe. Payment …123456.')
    expect(personTaskTitle('refunded_ahead', 12)).toBe('Refunded in Stripe before its payment was recorded: order #0012')
    expect(refundAheadId('pi_unitInvented')).toBe('refund-ahead:pi_unitInvented')
    expect(refundAheadId('pi_unitInvented')).not.toMatch(/^evt_/)
    expect(refundAheadId('p'.repeat(255))).toHaveLength(255)
  })

  test('no order holds the payment, and the charge names an order or a checkout still waiting for it: recorded refund_ahead, the amount kept, one task in no project', async () => {
    const { stand, statements, texts } = await refund('refund_ahead')
    expect(logs).toEqual(['Stripe event …654321 (charge.refunded): refund_ahead'])
    expect(texts).toHaveLength(6)
    const [payment, lock, record, write, keep, task] = texts
    // The payment's lock first, the same one both paid batches take first: the two never miss each other
    expect(payment.sql).toContain('pg_advisory_xact_lock')
    expect(payment.params).toEqual(['payment:pi_unitInvented'])
    expect(lock.sql).toContain('where o.stripe_payment_intent_id = $1 for update')
    expect(recordAtOf(statements)).toBe(2)
    // Decided in SQL behind the locks: ahead only for what would have waited (an order of ours with no payment yet, a checkout with no order yet and not completed)
    expect(record.sql).toContain("case when o.id is null and (exists (select 1 from orders n where n.id = ")
    expect(record.sql).toContain('and n.stripe_payment_intent_id is null)')
    expect(record.sql).toContain("or exists (select 1 from checkouts c where c.order_id = ")
    expect(record.sql).toContain("and c.status <> 'completed' and not exists (select 1 from orders n where n.id = c.order_id))) then 'refund_ahead'")
    expect(record.sql).toContain("when o.id is null then 'no_order'")
    expect(record.sql).toContain("then 'stale' else 'refunded' end")
    expect(record.params).toEqual(expect.arrayContaining(['evt_unitInvented654321', 'charge.refunded', 'ch_unitInvented', 'pi_unitInvented', 'order-unit-1', 50_000]))
    // The order's own write is for `refunded` only, as before
    expect(write.sql).toContain('update orders o set refunded_cents =')
    expect(write.params).toContain('refunded')
    expect(write.params).not.toContain('refund_ahead')
    // The amount kept: one row per payment, its cents as text, raised and never lowered, only while it waits
    expect(keep.sql).toContain("insert into stripe_events (id, type, object_id, order_id, outcome) select $1, 'refund_ahead', $2::text, null::varchar, 'refund_ahead' where exists")
    expect(keep.sql).toContain("on conflict (id) do update set object_id = excluded.object_id where stripe_events.outcome = 'refund_ahead' and stripe_events.type = 'refund_ahead'")
    expect(keep.sql).toContain('stripe_events.object_id::bigint < excluded.object_id::bigint')
    expect(keep.params.slice(0, 2)).toEqual(['refund-ahead:pi_unitInvented', '50000'])
    expect(keep.params).toContain('refund_ahead')
    // The task: in no project, once while one is open, only for refund_ahead (the payment's lock is the one every writer of it holds)
    expect(task.sql).toContain('insert into tasks (id, title, notes, owner_id, due_day, project_id)')
    expect(task.sql).toContain('null::varchar')
    // "Once while open" is by the title AND the notes, which hold the payment's whole id
    expect(task.sql).toMatch(/and not exists \(select 1 from tasks t where t\.title = \$\d+ and t\.notes = \$\d+ and t\.project_id is null and t\.completed_at is null\)/)
    expect(task.params).toEqual(expect.arrayContaining([LOOSE, 'The payment in Stripe: pi_unitInvented', 'user-builder', '2026-12-14', 'refund_ahead']))
    expect(task.params).not.toContain('no_order')
    // One division only, and nothing of a customer's anywhere
    expect(texts.filter((one) => one.sql.includes('1 /'))).toHaveLength(1)
    expect(stand.chargeOrder).not.toHaveBeenCalled()
  })

  test('two payments whose ids end in the same six characters: one title, and each has its own task, raised and finished by its whole id', async () => {
    const [one, other] = ['pi_unitFirstSAMEND', 'pi_unitOtherSAMEND']
    expect(refundAheadTitle(one)).toBe(refundAheadTitle(other))
    expect(refundAheadNotes(one)).not.toBe(refundAheadNotes(other))
    expect(refundAheadNotes(one)).toBe('The payment in Stripe: pi_unitFirstSAMEND')
    // Raised: the "if absent" of each names its own payment, so the first one's open task does not stand in for the second's
    const raised: { sql: string; params: unknown[] }[] = []
    for (const intent of [one, other]) {
      const { texts } = await refund('refund_ahead', charge({ payment_intent: intent }))
      const task = texts[5]
      expect(task.params).toContain(refundAheadNotes(intent))
      expect(task.params.filter((value) => typeof value === 'string' && value.startsWith('The payment in Stripe: '))).toEqual([refundAheadNotes(intent), refundAheadNotes(intent)])
      raised.push(task)
    }
    expect(raised[0].sql).toBe(raised[1].sql)
    // Finished: the payment landing on its order finishes the task of that payment only
    const { stand, sent } = deps()
    const payload = body('checkout.session.completed', session({ payment_intent: one }))
    expect((await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).status).toBe(200)
    const finish = sent[0].map(flat).find((statement) => statement.sql.includes('update tasks t set completed_at'))!
    expect(finish.params).toContain(refundAheadNotes(one))
    expect(finish.params).not.toContain(refundAheadNotes(other))
  })

  test('a charge that names nothing is never ahead: no_order as before, and the kept row and the task are for refund_ahead alone', async () => {
    const { texts } = await refund('no_order', charge({ metadata: {} }))
    expect(logs).toEqual(['Stripe event …654321 (charge.refunded): no_order'])
    expect(texts[2].sql).toContain("case when o.id is null and false then 'refund_ahead' when o.id is null then 'no_order'")
    expect(texts[4].params).toContain('refund_ahead')
    expect(texts[4].params).not.toContain('no_order')
    expect(texts[5].params).toContain('refund_ahead')
    expect(texts[5].params).not.toContain('no_order')
  })

  test('an order holds the payment: refunded or stale as before, the same batch', async () => {
    for (const outcome of ['refunded', 'stale']) {
      const { texts } = await refund(outcome)
      expect(logs).toEqual([`Stripe event …654321 (charge.refunded): ${outcome}, order #12`])
      expect(texts).toHaveLength(6)
    }
  })

  test('the payment landing on a /pay order takes the refund kept for it in the SAME statement that puts the payment there, then tells the order and marks it applied', async () => {
    const { stand, sent } = deps()
    const payload = body()
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    const [, , , set, refundTask, aheadTask, loose, applied] = sent[0].map(flat)
    // What was refunded of this payment before it was recorded lands with it; with none waiting, greatest passes over the null
    expect(set.sql).toContain('refunded_cents = greatest(case when o.stripe_payment_intent_id is distinct from ')
    expect(set.sql).toContain("then null else o.refunded_cents end, (select case when m.object_id ~ '^[0-9]{1,15}$' then least(m.object_id::bigint, 2147483647)::int end from stripe_events m where m.id = ")
    expect(set.sql).toContain("and m.type = 'refund_ahead' and m.outcome = 'refund_ahead')")
    expect(set.params).toContain('refund-ahead:pi_unitInvented')
    // A stray payment already refunded in full has nothing left to refund: no refund task for it
    expect(refundTask.sql).toMatch(/and coalesce\(\(select case when m\.object_id ~ '\^\[0-9\]\{1,15\}\$' then least\(m\.object_id::bigint, 2147483647\)::int end from stripe_events m where m\.id = \$\d+ and m\.type = 'refund_ahead' and m\.outcome = 'refund_ahead'\), -1\) < \$\d+::int/)
    expect(refundTask.params).toEqual(expect.arrayContaining(['refund-ahead:pi_unitInvented', 50_000, 'paid_twice']))
    // The order is told, once, only when this event put the payment on it while a refund waited
    expect(aheadTask.sql).toContain('insert into tasks (id, title, owner_id, due_day, project_id)')
    expect(aheadTask.sql).toContain("and exists (select 1 from stripe_events m where m.id = ")
    expect(aheadTask.sql).toContain('and o.stripe_payment_intent_id = ')
    expect(aheadTask.params).toEqual(expect.arrayContaining(['Refunded in Stripe before its payment was recorded: order #', 'e2e-invented-order', 'pi_unitInvented', 'refund-ahead:pi_unitInvented', 'paid', 'paid_differs', 'cancelled', 'paid_by_hand', 'no_items']))
    expect(aheadTask.params).not.toContain('paid_twice')
    expect(aheadTask.params).not.toContain('already_paid')
    // The task in no project is finished: the order's says it now
    expect(loose.sql).toMatch(/update tasks t set completed_at = now\(\), updated_at = now\(\) from orders o where t\.title = \$\d+ and t\.notes = \$\d+ and t\.project_id is null and t\.completed_at is null/)
    expect(loose.params).toEqual(expect.arrayContaining([LOOSE, 'The payment in Stripe: pi_unitInvented']))
    // The kept row is marked applied with the order's id, so it is never applied twice
    expect(applied.sql).toContain("update stripe_events m set outcome = 'refunded', order_id = o.id from orders o where m.id = ")
    expect(applied.sql).toContain("and m.type = 'refund_ahead' and m.outcome = 'refund_ahead'")
    expect(applied.params).toEqual(expect.arrayContaining(['refund-ahead:pi_unitInvented', 'e2e-invented-order', 'pi_unitInvented']))
    // Still one division in the batch
    expect(sent[0].map(flat).filter((one) => one.sql.includes('1 /'))).toHaveLength(1)
  })

  test('a second payment (paid_twice) whose refund was kept ahead: no "Refund a Stripe payment" task when the refund covers it, its loose task finished and its kept row closed, after the task\'s statement', async () => {
    const { stand, sent } = deps(answering({ outcome: 'paid_twice', number: 12 }))
    const payload = body()
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    const texts = sent[0].map(flat)
    const refundTask = texts.findIndex((one) => one.params.includes('Refund a Stripe payment: order #'))
    const loose = texts.findIndex((one) => one.sql.includes('update tasks t set completed_at') && one.params.includes('paid_twice') && !one.sql.includes('from orders o'))
    const closed = texts.findIndex((one) => one.sql.includes("update stripe_events m set outcome = 'paid_twice'"))
    // The task reads the kept row while it still waits: its statement comes before the two that close the row
    expect(refundTask).toBeGreaterThan(-1)
    expect(loose).toBeGreaterThan(refundTask)
    expect(closed).toBe(loose + 1)
    // The loose task of this very payment (title and whole id), only for paid_twice, only while a refund waits for it
    expect(texts[loose].sql).toMatch(/where t\.title = \$\d+ and t\.notes = \$\d+ and t\.project_id is null and t\.completed_at is null and exists \(select 1 from stripe_events e where e\.id = \$\d+ and e\.outcome in \(\$\d+\)\) and exists \(select 1 from stripe_events m where m\.id = /)
    expect(texts[loose].params).toEqual(expect.arrayContaining([LOOSE, 'The payment in Stripe: pi_unitInvented', 'refund-ahead:pi_unitInvented']))
    expect(texts[loose].params.filter((value) => ['paid', 'paid_differs', 'cancelled', 'no_items', 'paid_by_hand'].includes(String(value)))).toEqual([])
    // The kept row is closed with the order the event was recorded on, never left waiting for a payment no order will take
    expect(texts[closed].sql).toContain("order_id = (select e.order_id from stripe_events e where e.id = ")
    expect(texts[closed].sql).toContain("and m.type = 'refund_ahead' and m.outcome = 'refund_ahead'")
    expect(texts[closed].params).toEqual(expect.arrayContaining(['evt_unitInvented654321', 'refund-ahead:pi_unitInvented', 'paid_twice']))
    expect(texts.filter((one) => one.sql.includes('1 /'))).toHaveLength(1)
  })
})

describe('a dispute closed (charge.dispute.closed)', () => {
  const closed = (status: string, over: Record<string, unknown> = {}) => ({ id: 'du_unitInvented', object: 'dispute', currency: 'usd', amount: 71_500, charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', status, ...over })
  const flat = (statement: SQL) => { const { sql: text, params } = textOf(statement); return { sql: text.replace(/\s+/g, ' '), params } }
  const sendClosed = async (status: string, outcome: string, over: Record<string, unknown> = {}) => {
    logs = []
    const { stand, sent } = deps(answering({ outcome, number: outcome === 'no_order' ? null : 12 }))
    const payload = body('charge.dispute.closed', closed(status, over))
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent).toHaveLength(1)
    return { stand, texts: sent[0].map(flat) }
  }

  test('lost: recorded dispute_lost on the order holding the payment, the open dispute task finished, and one task naming what Stripe took back', async () => {
    const { stand, texts } = await sendClosed('lost', 'dispute_lost')
    expect(logs).toEqual(['Stripe event …654321 (charge.dispute.closed): dispute_lost, order #12'])
    expect(texts).toHaveLength(8)
    const [lock, record, clear, lost, orphanLock, clearOrphan, lostLock, last] = texts
    expect(lock.sql).toContain('where o.stripe_payment_intent_id = $1 for update')
    expect(record.sql).toContain('insert into stripe_events')
    expect(record.sql).toContain("case when o.id is null then 'no_order' else")
    expect(record.params).toEqual(expect.arrayContaining(['evt_unitInvented654321', 'charge.dispute.closed', 'du_unitInvented', 'dispute_lost', 'pi_unitInvented']))
    // The mark: the order's open "Stripe dispute" task, finished only for a closing recorded on the order
    expect(clear.sql).toContain('update tasks t set completed_at = now(), updated_at = now() from orders o')
    expect(clear.sql).toContain('t.completed_at is null')
    expect(clear.params).toEqual(expect.arrayContaining(['Stripe dispute: order #', 'pi_unitInvented', 'dispute_lost', 'dispute_won', 'dispute_closed']))
    // ... and never while another dispute of the order is recorded and not closed
    expect(clear.sql).toContain("and not exists ( select 1 from stripe_events d where d.order_id = o.id and d.type = 'charge.dispute.created' and d.outcome = 'disputed' and d.object_id <>")
    expect(clear.sql).toContain("and not exists (select 1 from stripe_events c where c.type = 'charge.dispute.closed' and c.object_id = d.object_id")
    // The lost task: on the order, once while open, the amount in its notes
    expect(lost.sql).toContain('insert into tasks (id, title, owner_id, due_day, notes, project_id)')
    // (the title as it is written now, or as it was before the number had its zeros: a to-do opened then is still the one found)
    const eitherTitle = /t\.title in \(\$\d+::text \|\| lpad\(o\.number::text, greatest\(4, length\(o\.number::text\)\), '0'\), \$\d+::text \|\| o\.number\) and t\.completed_at is null/
    expect(lost.sql).toMatch(eitherTitle)
    expect(lost.sql).toContain('and not exists (select 1 from tasks t where t.project_id = o.project_id and t.title in (')
    expect(clear.sql).toMatch(eitherTitle)
    // the title written is the padded one
    expect(lost.sql).toMatch(/select gen_random_uuid\(\)::text, \$\d+::text \|\| lpad\(o\.number::text, greatest\(4, length\(o\.number::text\)\), '0'\),/)
    expect(lost.params).toEqual(expect.arrayContaining(['Stripe dispute lost: order #', 'The dispute is closed and lost. Stripe took $715.00 back. Stripe has the details.', 'user-builder', '2026-12-14', 'dispute_lost']))
    expect(lost.params).not.toContain('no_order')
    // With no order: the payment's own open task finished, and a lost one's own, each behind its title's lock
    expect(orphanLock.sql).toContain('pg_advisory_xact_lock')
    expect(orphanLock.params).toEqual(['Stripe dispute with no order. Look at it in Stripe. Payment …vented.'])
    expect(clearOrphan.sql).toContain('update tasks t set completed_at = now(), updated_at = now() where t.title = $1 and t.project_id is null and t.completed_at is null')
    expect(lostLock.params).toEqual(['Stripe dispute lost with no order. Look at it in Stripe. Payment …vented.'])
    expect(last.sql).toContain('null::varchar')
    expect(last.params).toEqual(expect.arrayContaining(['Stripe dispute lost with no order. Look at it in Stripe. Payment …vented.', 'no_order']))
    expect(last.params).not.toContain('dispute_lost')
    // One division only (the event's own row): a batch holds exactly one
    expect(texts.filter((one) => one.sql.includes('1 /'))).toHaveLength(1)
    expect(stand.chargeOrder).not.toHaveBeenCalled()
  })

  test('won, and an inquiry closed: the mark is cleared and no task is raised; neither touches an order\'s money', async () => {
    for (const [status, outcome] of [['won', 'dispute_won'], ['warning_closed', 'dispute_closed']] as const) {
      const { texts } = await sendClosed(status, outcome)
      expect(logs).toEqual([`Stripe event …654321 (charge.dispute.closed): ${outcome}, order #12`])
      expect(texts).toHaveLength(5)
      expect(texts[1].params).toContain(outcome)
      expect(texts[2].sql).toContain('update tasks t set completed_at = now()')
      expect(texts[3].sql).toContain('pg_advisory_xact_lock')
      expect(texts[4].sql).toContain('update tasks t set completed_at = now()')
      const all = texts.map((one) => one.sql).join('\n')
      expect(all).not.toContain('insert into tasks')
      expect(all).not.toContain('update orders')
    }
  })

  test('lost never touches an order\'s money either: a lost dispute is no refund', async () => {
    const { texts } = await sendClosed('lost', 'dispute_lost')
    expect(texts.map((one) => one.sql).join('\n')).not.toContain('update orders')
  })

  test('no order holds the payment: recorded no_order, 200, never a wait', async () => {
    const { stand } = await sendClosed('lost', 'no_order')
    expect(logs).toEqual(['Stripe event …654321 (charge.dispute.closed): no_order'])
    expect(stand.chargeOrder).not.toHaveBeenCalled()
  })

  test('a status that closes nothing is recorded ignored, one statement', async () => {
    const { stand, sent } = deps((statements) => [[{ outcome: 'ignored', number: null }], ...statements.slice(1).map(() => [])])
    const payload = body('charge.dispute.closed', closed('needs_response'))
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent[0]).toHaveLength(1)
    expect(textOf(sent[0][0]).params).toEqual(expect.arrayContaining(['ignored']))
  })

  test('its created event arriving after it: stale, so no dispute task is raised for a dispute already closed', async () => {
    const { stand, sent } = deps(answering({ outcome: 'stale', number: 12 }))
    const payload = body('charge.dispute.created', closed('needs_response'), { created: Math.floor(Date.now() / 1000) - 2 * EARLY_CHARGE_RETRY_SECONDS })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    const [, record, task, , orphan] = sent[0].map(flat)
    expect(record.sql).toContain("case when exists (select 1 from stripe_events c where c.type = 'charge.dispute.closed' and c.object_id = ")
    expect(record.sql).toContain("then 'stale' when o.id is null then 'no_order' else 'disputed' end")
    expect(record.params).toEqual(expect.arrayContaining(['du_unitInvented', 'dispute_lost', 'dispute_won', 'dispute_closed', 'no_order']))
    // Both tasks are for their own outcomes only, never for stale
    expect(task.params).toContain('disputed')
    expect(task.params).not.toContain('stale')
    expect(orphan.params).toContain('no_order')
    expect(orphan.params).not.toContain('stale')
  })

  test('created and closed at the same moment with no order: the "dispute with no order" task asks again, behind the title\'s lock, whether the dispute is closed', async () => {
    const { stand, sent } = deps(answering({ outcome: 'no_order', number: null }))
    const payload = body('charge.dispute.created', closed('needs_response'), { created: Math.floor(Date.now() / 1000) - 2 * EARLY_CHARGE_RETRY_SECONDS })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    const [, , , titleLock, orphan] = sent[0].map(flat)
    const title = 'Stripe dispute with no order. Look at it in Stripe. Payment …vented.'
    // The lock the closing's batch takes before it finishes this task: whichever comes second sees what the first wrote
    expect(titleLock.sql).toContain('pg_advisory_xact_lock')
    expect(titleLock.params).toEqual([title])
    // The insert's own WHERE, read after the lock: recorded no_order, AND the dispute not recorded closed meanwhile
    expect(orphan.sql).toMatch(/where exists \(select 1 from stripe_events e where e\.id = \$\d+ and e\.outcome in \(\$\d+\)\) and not exists \(select 1 from stripe_events c where c\.type = 'charge\.dispute\.closed' and c\.object_id = \$\d+ and c\.outcome in \(\$\d+, \$\d+, \$\d+, \$\d+\)\) and not exists \(select 1 from tasks t where t\.title = /)
    expect(orphan.params).toEqual(expect.arrayContaining(['du_unitInvented', 'dispute_lost', 'dispute_won', 'dispute_closed', 'no_order', title]))
    // and the closing's batch takes that same lock before it finishes the task
    const closing = deps(answering({ outcome: 'no_order', number: null }))
    const end = body('charge.dispute.closed', closed('won'))
    expect((await handleWebhook(end, testSignatureHeader(end, SECRET), reader(), closing.stand)).status).toBe(200)
    const closeTexts = closing.sent[0].map(flat)
    const lockAt = closeTexts.findIndex((one) => one.sql.includes('pg_advisory_xact_lock') && one.params[0] === title)
    expect(lockAt).toBeGreaterThan(0)
    expect(closeTexts[lockAt + 1].sql).toContain('update tasks')
    expect(closeTexts[lockAt + 1].params).toContain(title)
  })
})

describe('an event at another API version than the pinned one', () => {
  const OLD = '2020-08-27'
  const TEST_TITLE = `Stripe is sending test events at another version than admin expects. Set the sandbox endpoint or the listener to ${STRIPE_API_VERSION}.`
  const LIVE_TITLE = `Stripe is sending events at another version than admin expects. Set the live endpoint to ${STRIPE_API_VERSION}.`

  test('the words name the cause and the version to set, by mode', () => {
    expect(apiVersionTitle(false, STRIPE_API_VERSION)).toBe(TEST_TITLE)
    expect(apiVersionTitle(true, STRIPE_API_VERSION)).toBe(LIVE_TITLE)
  })

  test('the pinned version, or none named, is no other version; another is said, cut to what a version is written with', () => {
    expect(otherApiVersion({ apiVersion: STRIPE_API_VERSION })).toBeNull()
    expect(otherApiVersion({ apiVersion: null })).toBeNull()
    expect(otherApiVersion({})).toBeNull()
    expect(otherApiVersion({ apiVersion: OLD })).toBe(OLD)
    expect(otherApiVersion({ apiVersion: `2020-08-27\n${EMAIL} <b>${'x'.repeat(80)}` })).toMatch(/^[A-Za-z0-9._-]{1,40}$/)
    expect(otherApiVersion({ apiVersion: '\n' })).toBe('unknown')
  })

  test('one log line (the type and the two versions only), one task in its own batch, and the event is handled all the same', async () => {
    const { stand, sent } = deps()
    const payload = body('checkout.session.completed', session(), { api_version: OLD })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    expect(logs).toEqual([
      `Stripe webhook: a checkout.session.completed event came at API version ${OLD}; admin expects ${STRIPE_API_VERSION}.`,
      'Stripe event …654321 (checkout.session.completed): paid, order #12',
    ])
    // The task first, apart from the event's batch: a lock on its title, then the insert
    expect(sent).toHaveLength(2)
    const [lock, task] = sent[0].map(textOf)
    expect(sent[0]).toHaveLength(2)
    expect(lock.sql).toContain('pg_advisory_xact_lock')
    expect(task.sql).toContain('insert into tasks')
    expect(task.params).toEqual(expect.arrayContaining([TEST_TITLE, 'user-builder', '2026-12-14']))
    // then the payment, whole
    expect(sent[1].map((statement) => textOf(statement).sql).join('\n')).toContain('paid_via')
  })

  test('the task is at most one a day, and none while one is open', () => {
    const [, task] = apiVersionTask(TEST_TITLE, { ownerId: null, today: '2026-12-14' }).map(textOf)
    expect(task.sql.replace(/\s+/g, ' ')).toContain("where not exists (select 1 from tasks t where t.title = $4 and (t.completed_at is null or t.created_at > now() - interval '1 day'))")
    expect(task.sql).toContain('null::varchar')
  })

  test('a live event in production names the live endpoint', async () => {
    const { stand, sent } = deps(undefined, { production: true })
    const payload = body('checkout.session.completed', session(), { api_version: OLD, livemode: true })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    expect(textOf(sent[0][1]).params).toContain(LIVE_TITLE)
  })

  test('the pinned version, and an event that names none: nothing said, nothing more sent', async () => {
    for (const over of [{ api_version: STRIPE_API_VERSION }, { api_version: null }, {}]) {
      logs = []
      const { stand, sent } = deps()
      const payload = body('checkout.session.completed', session(), over)
      expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
      expect(sent).toHaveLength(1)
      expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #12'])
    }
  })

  test('the task failing to be written never stops the event: one more line, by the error\'s name, and the payment is recorded', async () => {
    let batches = 0
    const { stand, sent } = deps((statements) => {
      batches += 1
      if (batches === 1) throw Object.assign(new Error(`Failed query: params ${EMAIL}`), { name: 'NeonDbError' })
      return answering({ outcome: 'paid', number: 12 })(statements)
    })
    const payload = body('checkout.session.completed', session(), { api_version: OLD })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
    expect(sent).toHaveLength(2)
    expect(logs[1]).toBe('Stripe webhook: the task about the API version could not be written: NeonDbError')
    expect(logs.join(' ')).not.toContain(EMAIL)
  })

  test('an event of the other mode is recorded as that and says nothing of its version', async () => {
    const { stand, sent } = deps((statements) => [[{ outcome: 'live_outside_production', number: null }], ...statements.slice(1).map(() => [])])
    const payload = body('checkout.session.completed', session(), { api_version: OLD, livemode: true })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent).toHaveLength(1)
    expect(logs.join(' ')).not.toContain('API version')
  })
})

describe('readRawBody', () => {
  const request = (chunks: string[], headers: Record<string, string> = {}) =>
    new Request('http://127.0.0.1/api/stripe/webhook', {
      method: 'POST',
      headers,
      body: new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
          controller.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)

  test('the body as text, up to the cap', async () => {
    expect(await readRawBody(request(['{"a":', '"é"}']), 64)).toBe('{"a":"é"}')
    expect(await readRawBody(request(['x'.repeat(64)]), 64)).toBe('x'.repeat(64))
  })

  test('past the cap by bytes actually read: null, whatever Content-Length says', async () => {
    expect(await readRawBody(request(['x'.repeat(40), 'x'.repeat(25)], { 'content-length': '10' }), 64)).toBeNull()
    // é is two bytes: 33 of them are 66 bytes, past 64, though 33 characters
    expect(await readRawBody(request(['é'.repeat(33)]), 64)).toBeNull()
  })
})

describe('a refund or dispute that arrives before its payment', () => {
  const NOW = new Date('2026-12-14T15:00:00Z')
  const nowSeconds = NOW.getTime() / 1000
  const young = nowSeconds - 120
  const old = nowSeconds - EARLY_CHARGE_RETRY_SECONDS
  const refund = { kind: 'refund' as const, orderId: 'order-unit-1' }
  const dispute = { kind: 'dispute' as const }

  test('the wait is one hour', () => {
    expect(EARLY_CHARGE_RETRY_SECONDS).toBe(60 * 60)
  })

  test('the decision: a young refund naming an order of ours no order holds the payment of waits; every other case is as today', () => {
    // Young and named (the order exists, its payment not recorded yet): wait, so Stripe sends it again
    expect(waitsForItsPayment(refund, young, NOW, { held: false, named: 41, paying: false })).toBe(true)
    // Old and named: an hour has gone, recorded as matching no order
    expect(waitsForItsPayment(refund, old, NOW, { held: false, named: 41, paying: false })).toBe(false)
    // Young and not named (no order_id on the charge): as today
    expect(waitsForItsPayment({ kind: 'refund', orderId: null }, young, NOW, { held: false, named: null, paying: false })).toBe(false)
    // Named but the order is gone: as today
    expect(waitsForItsPayment(refund, young, NOW, { held: false, named: null, paying: false })).toBe(false)
    // An order holds the payment: as today, whatever else
    expect(waitsForItsPayment(refund, young, NOW, { held: true, named: 41, paying: false })).toBe(false)
  })

  test('a dispute cannot name its order, so it waits only while young, no order holds its payment, and some order is paying (an open session, no payment id)', () => {
    expect(waitsForItsPayment(dispute, young, NOW, { held: false, named: null, paying: true })).toBe(true)
    expect(waitsForItsPayment(dispute, old, NOW, { held: false, named: null, paying: true })).toBe(false)
    expect(waitsForItsPayment(dispute, young, NOW, { held: true, named: null, paying: true })).toBe(false)
    // No order is paying: the dispute cannot be racing a payment of ours, so it is recorded at once
    expect(waitsForItsPayment(dispute, young, NOW, { held: false, named: null, paying: false })).toBe(false)
  })

  test('a refund names its order, so whether some order is paying does not bear on it', () => {
    expect(waitsForItsPayment(refund, young, NOW, { held: false, named: 41, paying: false })).toBe(true)
    expect(waitsForItsPayment(refund, young, NOW, { held: false, named: null, paying: true })).toBe(false)
  })

  const charge = { id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 100, metadata: { order_id: 'order-unit-1' } }
  const disputed = { id: 'du_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', charge: 'ch_unitInvented' }

  test('waiting: 503, nothing sent (no event row, so the retry is no duplicate), one fixed line with the type and the number only', async () => {
    for (const [type, object, named, line] of [
      ['charge.refunded', charge, 41, 'Stripe webhook: a charge.refunded came before its payment was recorded, for order #41. Answered 503 so Stripe sends it again.'],
      ['charge.dispute.created', disputed, null, 'Stripe webhook: a charge.dispute.created came before its payment was recorded. Answered 503 so Stripe sends it again.'],
    ] as const) {
      logs = []
      const { stand } = deps(undefined, { chargeOrder: vi.fn(async () => ({ held: false, named, paying: true })) })
      const payload = body(type, object, { created: young })
      expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 503 })
      expect(stand.send).not.toHaveBeenCalled()
      expect(stand.chargeOrder).toHaveBeenCalledWith('pi_unitInvented', type === 'charge.refunded' ? 'order-unit-1' : null)
      expect(logs).toEqual([line])
    }
  })

  test('not waiting: the batch as today, 200; an old event does not even read', async () => {
    const answer = answering({ outcome: 'no_order', number: null })
    for (const created of [young, old]) {
      const { stand, sent } = deps(answer, { chargeOrder: vi.fn(async () => ({ held: false, named: null, paying: false })) })
      const payload = body('charge.refunded', charge, { created })
      expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
      expect(sent).toHaveLength(1)
      expect(vi.mocked(stand.chargeOrder).mock.calls.length).toBe(created === young ? 1 : 0)
    }
    const { stand, sent } = deps(answer, { chargeOrder: vi.fn(async () => ({ held: false, named: 41, paying: false })) })
    const payload = body('charge.dispute.created', disputed, { created: old })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(sent).toHaveLength(1)
    expect(stand.chargeOrder).not.toHaveBeenCalled()
  })

  test('a young dispute while no order is paying: read once, then its batch at once, 200, no wait', async () => {
    const answer = answering({ outcome: 'no_order', number: null })
    const { stand, sent } = deps(answer, { chargeOrder: vi.fn(async () => ({ held: false, named: null, paying: false })) })
    const payload = body('charge.dispute.created', disputed, { created: young })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    expect(stand.chargeOrder).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(1)
    expect(logs).toEqual(['Stripe event …654321 (charge.dispute.created): no_order'])
  })

  test('the read: whether some order is paying (an open stored session and no payment id), whatever the payment', () => {
    const text = textOf(chargeOrderRead('pi_unitInvented', null)).sql.replace(/\s+/g, ' ')
    expect(text).toContain('exists (select 1 from orders o where o.stripe_session_id is not null and o.stripe_payment_intent_id is null) as paying')
  })

  test("the read: an order counts as named only while it holds no payment id (its payment not recorded yet), so a refund of a duplicate or replaced payment never waits", () => {
    const { sql: text, params } = textOf(chargeOrderRead('pi_unitInvented', 'order-unit-1'))
    // the order id is a parameter twice: for `named` and for the checkout the charge names (`checkout_waiting`)
    expect(params).toEqual(['pi_unitInvented', 'order-unit-1', 'order-unit-1'])
    expect(text.replace(/\s+/g, ' ')).toContain('(select o.number from orders o where o.id = $2::text and o.stripe_payment_intent_id is null) as named')
  })

  test('the read failing is a 500, as a failed write is: Stripe sends it again', async () => {
    const { stand } = deps(undefined, { chargeOrder: vi.fn(async () => { throw new Error('carries a parameter') }) })
    const payload = body('charge.refunded', charge, { created: young })
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 500 })
    expect(stand.send).not.toHaveBeenCalled()
    // Said as a read that failed, by the error's name, never its message
    expect(logs).toEqual(['Stripe event …654321 (charge.refunded): the read of its order failed, so it is sent again: Error'])
  })
})
