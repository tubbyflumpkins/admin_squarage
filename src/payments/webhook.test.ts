// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { eventReader, testSignatureHeader, type EventReader } from './stripe'
import { handleWebhook, readRawBody, type WebhookDeps } from './webhook'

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

function deps(answer: (statements: SQL[]) => unknown[][] | Promise<unknown[][]> = (statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'paid', number: 12 }] : [])), over: Partial<WebhookDeps> = {}) {
  const sent: SQL[][] = []
  const stand: WebhookDeps = {
    send: vi.fn(async (statements: SQL[]) => {
      sent.push(statements)
      return (await answer(statements)) as never
    }),
    buildOwnerId: vi.fn(async () => 'user-builder'),
    leadTimeDays: vi.fn(async () => 30),
    now: () => new Date('2026-12-14T15:00:00Z'),
    production: false,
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
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
  expect(sent).toHaveLength(1)
  const [lock, record, set, task, pay] = sent[0].map(textOf)
  expect(lock.sql).toContain('for update')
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

test('each effect is its own batch, its event row second, after the lock', async () => {
  const cases: [string, unknown, string][] = [
    ['checkout.session.completed', session({ payment_status: 'unpaid' }), 'payment_pending_at'],
    ['checkout.session.async_payment_failed', session({ payment_status: 'unpaid' }), 'A bank payment failed: order #'],
    ['checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null }), 'stripe_session_id = null'],
    ['charge.refunded', { id: 'ch_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented', amount_refunded: 100 }, 'refunded_cents'],
    ['charge.dispute.created', { id: 'du_unitInvented', currency: 'usd', payment_intent: 'pi_unitInvented' }, 'Stripe dispute: order #'],
  ]
  for (const [type, object, marks] of cases) {
    const { stand, sent } = deps((statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'ignored', number: null }] : [])))
    const payload = body(type, object)
    expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200 })
    const texts = sent[0].map(textOf)
    expect(texts[0].sql).toContain('for update')
    expect(texts[1].sql).toContain('insert into stripe_events')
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
