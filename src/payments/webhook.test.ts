// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { apiVersionTitle } from './payment'
import { apiVersionTask, chargeOrderRead } from './statements'
import { STRIPE_API_VERSION, eventReader, testSignatureHeader, type EventReader } from './stripe'
import { EARLY_CHARGE_RETRY_SECONDS, handleWebhook, otherApiVersion, readRawBody, waitsForItsPayment, type WebhookDeps } from './webhook'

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
    // As today unless a test says otherwise: an order holds the charge's payment
    chargeOrder: vi.fn(async () => ({ held: true, named: null, paying: false })),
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
  expect(await handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), stand)).toEqual({ status: 200, paidOrderNumber: 12 })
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

describe('a dispute closed (charge.dispute.closed)', () => {
  const closed = (status: string, over: Record<string, unknown> = {}) => ({ id: 'du_unitInvented', object: 'dispute', currency: 'usd', amount: 71_500, charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', status, ...over })
  const flat = (statement: SQL) => { const { sql: text, params } = textOf(statement); return { sql: text.replace(/\s+/g, ' '), params } }
  const sendClosed = async (status: string, outcome: string, over: Record<string, unknown> = {}) => {
    logs = []
    const { stand, sent } = deps((statements) => statements.map((_, i) => (i === 1 ? [{ outcome, number: outcome === 'no_order' ? null : 12 }] : [])))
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
    expect(lost.sql).toContain('and not exists (select 1 from tasks t where t.project_id = o.project_id and t.title =')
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
    const { stand, sent } = deps((statements) => statements.map((_, i) => (i === 1 ? [{ outcome: 'stale', number: 12 }] : [])))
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
      return statements.map((_, i) => (i === 1 ? [{ outcome: 'paid', number: 12 }] : []))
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
    const answer = (statements: SQL[]) => statements.map((_, i) => (i === 1 ? [{ outcome: 'no_order', number: null }] : []))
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
    const answer = (statements: SQL[]) => statements.map((_, i) => (i === 1 ? [{ outcome: 'no_order', number: null }] : []))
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
