// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { eventReader, testSignatureHeader } from '@/payments/stripe'
import { handleWebhook, type WebhookDeps } from '@/payments/webhook'
import type { Offer } from '@/shipping/rates'
import { shelfRow } from './checkoutFakes'
import type { CheckoutRow } from './checkoutRows'
import { linkFingerprint, type LinkRow } from './link'
import { checkPaid, orderRecordOf, taskTitle, type PaidFacts } from './paidCheckout'
import { CHANGED } from './paidStatements'
import type { CheckoutRead, LinkWebhook } from './paidWebhook'

// A paid LINK checkout through the webhook, every dependency stood in. The SQL itself runs on the tests' database
// (tests/e2e/paidLink.spec.ts); here: what is sent, in what order, what is read, what is expired after, what is logged.

vi.mock('@/lib/revalidate', () => ({ revalidateOffice: vi.fn() }))

const SECRET = 'whsec_unit_paid_link_invented'
const EMAIL = 'invented.link.buyer@example.com'
const STREET = '12 Invented Street'
const STATUS = 'linkStatusTokenAbCdEfGhIjKlMnOp'
const LINK_TOKEN = shelfRow().token
const dialect = new PgDialect()
const textOf = (statement: SQL) => dialect.sqlToQuery(statement)
const FIXED: Offer = { id: 'shr_unitFixed', kind: 'fixed', label: 'Shipping', amountCents: 18_500 }

const row = (over: Partial<CheckoutRow> = {}): CheckoutRow => ({
  id: 'checkout-link', kind: 'link', status: 'open', orderId: 'order-link', statusToken: STATUS, sessionId: 'cs_test_linkPaid', shareToken: LINK_TOKEN, shareOption: 1, shareFingerprint: linkFingerprint(shelfRow()),
  lines: [{ variantId: null, productId: null, title: 'Tall Wave', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null }],
  subtotalCents: 120_000, delivery: 'ship', contact: { name: 'Link Customer', email: null, phone: null },
  shipTo: { name: 'Pat Invented', address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } },
  offers: { options: [FIXED], selectedId: FIXED.id, totals: { subtotalCents: 120_000, shippingCents: 18_500, taxCents: 0, totalCents: 138_500 } },
  expiresAt: new Date('2026-12-16T20:00:00Z'), marker: '2026-12-16 15:00:00.123456+00',
  ...over,
})

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_linkPaid', object: 'checkout.session', mode: 'payment', payment_status: 'paid', currency: 'usd', client_reference_id: 'order-link',
  metadata: { order_id: 'order-link', checkout_id: 'checkout-link' }, payment_intent: 'pi_linkPaid', amount_subtotal: 120_000, amount_total: 138_500,
  total_details: { amount_tax: 0, amount_shipping: 18_500 },
  shipping_cost: { amount_subtotal: 18_500, amount_tax: 0, amount_total: 18_500, shipping_rate: FIXED.id },
  customer_details: { email: EMAIL, name: 'Invented' },
  collected_information: { shipping_details: { name: 'Pat Invented', address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } },
  ...over,
})
const body = (type = 'checkout.session.completed', object: unknown = session()) =>
  JSON.stringify({ id: 'evt_linkPaid654321', object: 'event', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object } })
const reader = () => eventReader({ STRIPE_WEBHOOK_SECRET: SECRET })!
const post = (deps: WebhookDeps, payload = body()) => handleWebhook(payload, testSignatureHeader(payload, SECRET), reader(), deps)

type Stood = { sent: SQL[][]; reads: string[]; expired: string[]; linkReads: string[]; asked: [string, string][]; askedAfter: [string, string][]; deps: WebhookDeps }
function stand(found: CheckoutRead, options: { rows?: LinkRow[]; others?: string[]; left?: string[] | 'fails'; outcome?: string; failExpire?: boolean; failLinkRead?: boolean } = {}): Stood {
  const sent: SQL[][] = []
  const reads: string[] = []
  const expired: string[] = []
  const linkReads: string[] = []
  const asked: [string, string][] = []
  const askedAfter: [string, string][] = []
  const { left } = options
  const links: LinkWebhook = {
    // The read after the batch, only where a test hands one in (the live reader always has it)
    ...(left === undefined
      ? {}
      : {
          leftSessions: async (token: string, exceptId: string) => {
            askedAfter.push([token, exceptId])
            if (left === 'fails') throw new Error(`select … from checkouts where share_token = ${token}`)
            return left
          },
        }),
    rows: async (token) => {
      linkReads.push(token)
      if (options.failLinkRead) throw new Error(`select … where token = ${token}`)
      return options.rows ?? [shelfRow()]
    },
    openSessions: async (token, exceptId) => {
      asked.push([token, exceptId])
      return options.others ?? []
    },
    expireSession: async (id) => {
      if (options.failExpire) throw new Error(`Stripe said no about ${id} for ${EMAIL}`)
      expired.push(id)
    },
  }
  const deps: WebhookDeps = {
    send: vi.fn(async (statements: SQL[]) => {
      sent.push(statements)
      if (options.outcome === 'duplicate') throw Object.assign(new Error('x'), { code: '22012' })
      return statements.map((one, i) => (textOf(one).sql.includes('insert into stripe_events') ? [{ outcome: options.outcome ?? 'paid' }] : i === statements.length - 1 ? [{ number: 52 }] : [])) as never
    }),
    buildOwnerId: vi.fn(async () => 'user-builder'),
    leadTimeDays: vi.fn(async () => 30),
    chargeOrder: vi.fn(async () => ({ held: true, named: null, paying: false })),
    now: () => new Date('2026-12-16T15:00:00Z'),
    production: false,
    // Off, and a checkout's order still queues its confirmation here: only an office order's payment asks this
    siteUrl: null,
    readCheckout: vi.fn(async (id: string) => {
      reads.push(id)
      return found
    }),
    links,
    // No subscriber holds any promotion code, unless a test hands in its own
    codes: { ownCode: async () => null, switchOff: async () => {}, raiseTask: async () => {}, pause: async () => {} },
    orderNumber: async () => null,
  }
  return { sent, reads, expired, linkReads, asked, askedAfter, deps }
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
  for (const secret of [EMAIL, STREET, STATUS, LINK_TOKEN, 'Pat Invented', 'Link Customer', 'pi_linkPaid', 'cs_test_linkPaid', 'checkout-link', 'order-link', SECRET]) expect(said).not.toContain(secret)
}
const sqlOf = (statements: SQL[]) => statements.map((statement) => textOf(statement).sql)

describe('the batch of a paid link checkout', () => {
  test('the payment\'s advisory lock is the FIRST statement, the link\'s the second, then the checkout row\'s lock, the guard, and the event recorded by link', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    expect((await post(deps)).status).toBe(200)
    expect(sent).toHaveLength(1)
    const [payment, advisory, lock, guard, record] = sent[0].map(textOf)
    expect(payment.sql).toContain('pg_advisory_xact_lock')
    expect(payment.params).toEqual(['payment:pi_linkPaid'])
    expect(advisory.sql).toContain('pg_advisory_xact_lock')
    expect(advisory.params).toEqual(['link:' + LINK_TOKEN])
    expect(lock.sql).toContain('for update')
    expect(guard.params).toEqual(['2026-12-16 15:00:00.123456+00', 'checkout-link'])
    expect(record.sql).toContain('insert into stripe_events')
    // decided in SQL behind the locks: the order that holds the link, by id or by token
    expect(record.sql).toContain('o.share_token = c.share_token')
    expect(record.sql).toContain("'already_paid'")
    expect(record.sql).toContain("'paid_twice'")
    expect(logs).toEqual(['Stripe event …654321 (checkout.session.completed): paid, order #52'])
    cleanLogs()
  })

  test('the order is source custom_link with the token and the option, from the checkout row, never from the request', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    await post(deps)
    const order = sent[0].map(textOf).find((statement) => statement.sql.includes('insert into orders'))!
    expect(order.sql).toContain("'custom_link'")
    expect(order.sql).not.toContain("'stripe'")
    expect(order.sql).toContain('share_token, share_option')
    expect(order.sql).toContain('c.share_token, c.share_option')
    expect(order.sql).toContain("'Website'")
    // the insert is plain: a unique violation is loud (the batch fails and Stripe sends it again), never swallowed into an order that is not there
    expect(order.sql).not.toContain('on conflict')
    expect(order.params).toEqual(expect.arrayContaining(['order-link', 'Pat Invented', EMAIL, 'shipping', 18_500, 0, 138_500, 'pi_linkPaid']))
    expect(order.params).not.toContain(LINK_TOKEN)
    expect(order.params).not.toContain(1)
  })

  test('the line is the frozen line: its name, quantity and price, from-stock as frozen, no variant or product to find', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    await post(deps)
    const item = sent[0].map(textOf).find((statement) => statement.sql.includes('insert into order_items'))!
    expect(item.params).toEqual(expect.arrayContaining(['Tall Wave, Console / Walnut', 'Warped', 1, 120_000, false]))
    expect(item.params).toContain(null)
  })

  test('a shelf link\'s order line and build task keep the office\'s name (the design), while the customer\'s frozen line says the product', async () => {
    const named = row({ lines: [{ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null, officeTitle: 'Tall Wave, Console / Walnut' }] })
    const { deps, sent } = stand({ row: named, projectId: 'project-link' })
    await post(deps)
    const item = sent[0].map(textOf).find((statement) => statement.sql.includes('insert into order_items'))!
    expect(item.params).toContain('Tall Wave, Console / Walnut')
    expect(item.params).not.toContain('Warped Console, Console / Walnut')
  })

  test('a row frozen before officeTitle existed (an older row) pays too: the order line falls back to the customer-facing title', async () => {
    const older = row({ lines: [{ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null }] })
    const { deps, sent } = stand({ row: older, projectId: 'project-link' })
    await post(deps)
    const item = sent[0].map(textOf).find((statement) => statement.sql.includes('insert into order_items'))!
    expect(item.params).toContain('Warped Console, Console / Walnut')
  })

  test('the checkout is completed for a payment or a second payment, the others of the link are ended only after a first, and the refund task is on the order that holds the link', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    await post(deps)
    const text = sqlOf(sent[0])
    const completes = textOf(sent[0][text.findIndex((one) => one.includes("set status = 'completed'"))])
    expect(completes.sql).toContain("e.outcome in ($")
    expect(completes.params).toEqual(expect.arrayContaining(['paid', 'paid_differs', 'paid_twice']))
    const ends = sent[0].map(textOf).find((statement) => statement.sql.includes("set status = 'expired'") && statement.sql.includes('c.share_token'))!
    expect(ends.sql).toContain("c.kind = 'link' and c.id <> $")
    expect(ends.sql).toContain("c.status = 'open'")
    expect(ends.params).toEqual(expect.arrayContaining([LINK_TOKEN, 'checkout-link', 'paid', 'paid_differs']))
    expect(ends.params).not.toContain('paid_twice')
    const refund = sent[0].map(textOf).find((statement) => statement.params.includes('Refund a Stripe payment: order #'))!
    expect(refund.sql).toContain('o.share_token = $')
    expect(refund.params).toContain(LINK_TOKEN)
    expect(refund.params).toContain('paid_twice')
    // the number answered is the order that holds the link when this checkout's own order does not exist
    expect(text[text.length - 1]).toContain('o.share_token')
  })

  test('a cart\'s batch has no link lock: the payment\'s lock, the row\'s, the guard, the record at 3, source stripe, no share columns', async () => {
    const cart = row({ kind: 'cart', shareToken: null, shareOption: null, shareFingerprint: null })
    const { deps, sent } = stand({ row: cart, projectId: 'project-link' })
    await post(deps)
    const text = sqlOf(sent[0])
    // One advisory lock only, the payment's: never a link's
    expect(text.filter((one) => one.includes('pg_advisory_xact_lock'))).toHaveLength(1)
    expect(textOf(sent[0][0]).params).toEqual(['payment:pi_linkPaid'])
    expect(text.join('')).not.toContain('share_token')
    expect(text.find((one) => one.includes('insert into orders'))).toContain("'stripe'")
    expect(text[1]).toContain('for update')
    expect(text.findIndex((one) => one.includes('from recorded) as recorded'))).toBe(3)
  })
})

describe('the glue', () => {
  test('reads the link as it is now, and a link unchanged raises no flag and no task', async () => {
    const { deps, sent, linkReads } = stand({ row: row(), projectId: 'project-link' })
    await post(deps)
    expect(linkReads).toEqual([LINK_TOKEN])
    const tasks = sent[0].map(textOf).filter((statement) => statement.sql.includes('insert into tasks'))
    expect(tasks.some((statement) => statement.params.some((param) => typeof param === 'string' && param.includes('the link changed')))).toBe(false)
  })

  test.each([
    ['re-priced', [shelfRow({ priceCents: 110_000 })]],
    ['another finish', [shelfRow({ finish: 'Oak' })]],
    ['revoked', [shelfRow({ status: 'revoked', revokedAt: '2026-12-16 14:00:00' })]],
    ['the option gone', [shelfRow({ optionNumber: 2 })]],
    ['the whole link gone', []],
  ] as [string, LinkRow[]][])('%s while it was being paid: the order is still made, with the new task', async (_, rows) => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' }, { rows })
    expect((await post(deps)).status).toBe(200)
    const text = sqlOf(sent[0])
    expect(text.some((one) => one.includes('insert into orders'))).toBe(true)
    const task = sent[0].map(textOf).find((statement) => statement.params.includes(': the link changed while it was being paid. Check the price and the design.'))
    expect(task).toBeDefined()
    expect(task!.params).toEqual(expect.arrayContaining(['paid', 'paid_differs']))
    // the paid amount was what the checkout asked, so it is not "paid differs"
    expect(sent[0].map(textOf).find((statement) => statement.sql.includes('insert into stripe_events'))!.params).toContain(false)
  })

  test('the task\'s words, and that it carries no name, address or token', () => {
    expect(taskTitle('link_changed', 12)).toBe('Order #0012: the link changed while it was being paid. Check the price and the design.')
    expect(taskTitle('link_changed', 12)).not.toMatch(/link token|@|\d{5}/)
  })

  test('the link not readable: the event is not recorded (the webhook answers 500, Stripe sends it again), and nothing leaks', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' }, { failLinkRead: true })
    expect(await post(deps)).toEqual({ status: 500 })
    expect(sent).toEqual([])
    cleanLogs()
  })

  test('after a first payment the sessions of the link\'s other open checkouts are expired AFTER the answer: handed to the route as work, the open ones read BEFORE the batch', async () => {
    const { deps, sent, expired, asked } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1', 'cs_test_other2'] })
    const answer = await post(deps)
    expect(answer.status).toBe(200)
    expect(asked).toEqual([[LINK_TOKEN, 'checkout-link']])
    // not yet: the 200 did not wait for them
    expect(expired).toEqual([])
    expect(answer.later).toHaveLength(1)
    await answer.later![0]()
    expect(expired).toEqual(['cs_test_other1', 'cs_test_other2'])
    expect(sent).toHaveLength(1)
  })

  test('the 200 does not wait for the expiries: a Stripe that never answers still lets the answer go', async () => {
    const { deps } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1'] })
    deps.links = { ...deps.links!, expireSession: () => new Promise<void>(() => {}) }
    const answer = await post(deps)
    expect(answer.status).toBe(200)
    expect(answer.paidOrderNumber).toBe(52)
  })

  test('a second payment expires nothing (the first one already did)', async () => {
    for (const outcome of ['paid_twice', 'already_paid']) {
      const { deps, expired } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1'], outcome })
      const answer = await post(deps)
      expect(answer.status).toBe(200)
      expect(answer.later, outcome).toBeUndefined()
      // and no confirmation is scheduled for it either
      expect(answer.paidOrderNumber, outcome).toBeUndefined()
      expect(expired, outcome).toEqual([])
    }
  })

  // A checkout of the link whose session was stored between the read before the batch and the batch is ended by the batch,
  // and its session was in nobody's list: so the link's sessions are read again once the batch has run
  describe('the link\'s sessions read again AFTER the batch', () => {
    test('what the second read finds is expired with what the first found, each once, after the answer; the paid session never', async () => {
      const { deps, expired, asked, askedAfter } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1'], left: ['cs_test_other1', 'cs_test_late22', 'cs_test_linkPaid'] })
      const answer = await post(deps)
      expect(answer).toMatchObject({ status: 200, paidOrderNumber: 52 })
      // Before the answer: the first read only
      expect([asked, askedAfter, expired]).toEqual([[[LINK_TOKEN, 'checkout-link']], [], []])
      expect(answer.later).toHaveLength(1)
      await answer.later![0]()
      expect(askedAfter).toEqual([[LINK_TOKEN, 'checkout-link']])
      expect(expired).toEqual(['cs_test_other1', 'cs_test_late22'])
    })

    test('none was open before the batch: the read after it still runs, and expires what it finds', async () => {
      const { deps, expired } = stand({ row: row(), projectId: 'project-link' }, { left: ['cs_test_late22'] })
      const answer = await post(deps)
      for (const work of answer.later ?? []) await work()
      expect(expired).toEqual(['cs_test_late22'])
    })

    test('the second read failing never fails the event: what the first read found is still expired, and one line says so', async () => {
      const { deps, expired } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1'], left: 'fails' })
      const answer = await post(deps)
      expect(answer).toMatchObject({ status: 200, paidOrderNumber: 52 })
      await expect(answer.later![0]()).resolves.toBeUndefined()
      expect(expired).toEqual(['cs_test_other1'])
      expect(logs.filter((line) => line.includes('could not be read again'))).toEqual(["Stripe checkout …t-link: its link's other sessions could not be read again after the payment"])
      cleanLogs()
    })

    test('a payment recorded already: the first read finds nothing open (the first delivery\'s batch ended them), the second finds their sessions, and they are expired', async () => {
      const { deps, expired } = stand({ row: row({ status: 'completed' }), projectId: 'project-link' }, { outcome: 'duplicate', left: ['cs_test_other1'] })
      const answer = await post({ ...deps, orderNumber: async () => 52 })
      expect(answer).toMatchObject({ status: 200, paidOrderNumber: 52 })
      for (const work of answer.later ?? []) await work()
      expect(expired).toEqual(['cs_test_other1'])
    })

    test('the link\'s own row paid through an old session: its current session is expired too', async () => {
      const { deps, expired } = stand({ row: row({ sessionId: 'cs_test_linkNewer' }), projectId: 'project-link' }, { left: [] })
      const answer = await post(deps)
      for (const work of answer.later ?? []) await work()
      expect(expired).toEqual(['cs_test_linkNewer'])
    })
  })

  test('a paid link makes the route schedule its confirmation: the order number comes back, as a cart\'s does', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    expect((await post(deps)).paidOrderNumber).toBe(52)
    const cart = stand({ row: row({ kind: 'cart', shareToken: null, shareOption: null, shareFingerprint: null }), projectId: 'project-link' })
    expect((await post(cart.deps)).paidOrderNumber).toBe(52)
    // Queued in the batch for both, whatever the webhook's `siteUrl` (off in this file's stand): only an office
    // order's payment asks whether the website's order page is on
    expect(deps.siteUrl).toBeNull()
    for (const batches of [sent, cart.sent]) expect(batches.flat().map(textOf).filter((one) => one.sql.includes('insert into order_emails'))).toHaveLength(1)
  })

  test('a session that cannot be expired is logged by its last six characters and the order stands: 200', async () => {
    const { deps, expired } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1', 'cs_test_other2'], failExpire: true })
    const answer = await post(deps)
    expect(answer.status).toBe(200)
    await answer.later![0]()
    expect(expired).toEqual([])
    const said = logs.filter((line) => line.includes('could not be expired'))
    expect(said).toEqual(["Stripe checkout …t-link: another checkout's session …other1 of its link could not be expired", "Stripe checkout …t-link: another checkout's session …other2 of its link could not be expired"])
    cleanLogs()
    expect(logs.join('\n')).not.toContain('Stripe said no')
  })

  test('the row changed under the batch: read again, the link and the other sessions read again, and sent again', async () => {
    let calls = 0
    const { deps, sent, linkReads, asked } = stand({ row: row(), projectId: 'project-link' })
    deps.send = vi.fn(async (statements: SQL[]) => {
      sent.push(statements)
      if (++calls === 1) throw Object.assign(new Error(`failed query with params ${EMAIL}`), { code: CHANGED })
      return statements.map((_, i) => (i === 4 ? [{ outcome: 'paid' }] : i === statements.length - 1 ? [{ number: 9 }] : [])) as never
    })
    expect((await post(deps)).status).toBe(200)
    expect(sent).toHaveLength(2)
    expect(linkReads).toHaveLength(2)
    expect(asked).toHaveLength(2)
    cleanLogs()
  })

  test('a link row with no token or no option is a checkout that cannot be used: recorded unreadable_checkout with its task, no order', async () => {
    for (const bad of [{ shareToken: null }, { shareOption: null }]) {
      const { deps, sent, linkReads } = stand({ row: row(bad), projectId: null }, { outcome: 'unreadable_checkout' })
      expect((await post(deps)).status).toBe(200)
      expect(sqlOf(sent[0]).join('')).not.toContain('insert into orders')
      expect(sqlOf(sent[0]).join('')).toContain("'unreadable_checkout'")
      expect(linkReads).toEqual([])
    }
  })
})

describe('the checks, for a link', () => {
  const facts = (over: Partial<PaidFacts> = {}): PaidFacts => ({
    sessionId: 'cs_test_linkPaid', checkoutId: 'checkout-link', orderId: 'order-link', paymentIntentId: 'pi_linkPaid', currency: 'usd', totalCents: 138_500, subtotalCents: 120_000, linesHash: null, taxCents: 0,
    amountsReadable: true, discountCents: 0, discounted: false, promotionCodeId: null, takesCodes: false, shippingCents: 18_500, hasShippingCost: true, rateId: FIXED.id, email: EMAIL,
    shipTo: { name: 'Pat Invented', address: { line1: STREET, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }, ...over,
  })

  test('a fixed link paid as offered: nothing flagged', () => {
    expect(checkPaid(row(), facts())).toEqual([])
  })

  test('a fixed link paid with another shipping amount raises the existing flags (the delivery choice and the amount)', () => {
    expect(checkPaid(row(), facts({ shippingCents: 5_000, totalCents: 125_000 }))).toEqual(['amount', 'delivery_choice'])
    expect(checkPaid(row(), facts({ shippingCents: 5_000 }))).toEqual(['delivery_choice'])
    // another rate than the one offered
    expect(checkPaid(row(), facts({ rateId: 'shr_someOtherRate' }))).toEqual(expect.arrayContaining(['amount', 'delivery']))
  })

  test('a free link paid with shipping charged is flagged the same way', () => {
    const free = row({ offers: { options: [{ id: 'shr_free', kind: 'free', label: 'Free shipping', amountCents: 0 }], selectedId: 'shr_free', totals: { subtotalCents: 120_000, shippingCents: 0, taxCents: 0, totalCents: 120_000 } } })
    expect(checkPaid(free, facts({ rateId: 'shr_free', shippingCents: 0, totalCents: 120_000 }))).toEqual([])
    expect(checkPaid(free, facts({ rateId: 'shr_free', shippingCents: 500, totalCents: 120_500 }))).toEqual(['amount', 'delivery_choice'])
    expect(checkPaid(free, facts({ rateId: 'shr_free', shippingCents: 500, totalCents: 120_000 }))).toEqual(['delivery_choice'])
  })

  test('the other flags apply as for a cart: late, an old session, lines', () => {
    expect(checkPaid(row({ status: 'expired' }), facts())).toEqual(['late'])
    expect(checkPaid(row(), facts({ sessionId: 'cs_test_older' }))).toEqual(['old_session'])
    expect(checkPaid(row(), facts({ subtotalCents: 119_000 }))).toEqual(['lines'])
  })

  test('a changed link adds link_changed, last', () => {
    expect(checkPaid(row(), facts(), true)).toEqual(['link_changed'])
    expect(checkPaid(row({ status: 'expired' }), facts(), true)).toEqual(['late', 'link_changed'])
  })

  test('the order\'s name: the shipping name, else the contact\'s, else the link\'s customer, else Website customer', () => {
    const unnamed = facts({ shipTo: null })
    const noContact = row({ contact: { name: null, email: null, phone: null }, shipTo: null, delivery: 'pickup', offers: null })
    expect(orderRecordOf(row(), facts(), []).customerName).toBe('Pat Invented')
    expect(orderRecordOf(row({ shipTo: null }), unnamed, ['delivery']).customerName).toBe('Link Customer')
    expect(orderRecordOf(noContact, unnamed, [], 'Labs Person').customerName).toBe('Labs Person')
    expect(orderRecordOf(noContact, unnamed, [], '').customerName).toBe('Website customer')
    expect(orderRecordOf(noContact, unnamed, []).customerName).toBe('Website customer')
  })
})

// A link's session is made to take no discount code. One paid with a discount all the same (a session changed in
// Stripe's Dashboard, or a mistake of ours) still makes the order, from what Stripe says, and the owner is told.
describe('a link paid with a discount', () => {
  const discounted = () => session({ amount_total: 126_500, total_details: { amount_discount: 12_000, amount_tax: 0, amount_shipping: 18_500 }, discounts: [{ coupon: 'invented-coupon', promotion_code: 'promo_unitLink1' }] })

  test('the amount task and paid_differs, though the sum adds up; the order holds what Stripe took off and the code it came by', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    expect((await post(deps, body('checkout.session.completed', discounted()))).status).toBe(200)
    const texts = sent[0].map(textOf).map((one) => ({ sql: one.sql.replace(/\s+/g, ' '), params: one.params }))
    // The outcome is decided with "differs" true
    const record = texts.find((one) => one.sql.includes('insert into stripe_events'))!
    expect(record.params).toContain(true)
    const order = texts.find((one) => one.sql.includes('insert into orders'))!
    expect(order.sql).toContain("'custom_link'")
    expect(order.sql).toContain('discount_cents, discount_code')
    expect(order.params).toEqual(expect.arrayContaining([12_000, 'promo_unitLink1', 126_500]))
    const tasks = texts.filter((one) => one.sql.includes('insert into tasks'))
    expect(tasks.some((task) => task.params.includes(' was paid an amount that does not match its checkout. Check it before building.'))).toBe(true)
    cleanLogs()
    expect(logs.join(' ')).not.toContain('promo_unitLink1')
  })

  test('a link\'s payment never switches a code off, though the promotion code is one of admin\'s own: the order holds its text, and that is all', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' }, { others: ['cs_test_other1'] })
    const asked: string[] = []
    const off: string[] = []
    const answer = await post({ ...deps, codes: { ownCode: async (id) => (asked.push(id), { code: 'WELCOME10-UNIT01' }), switchOff: async (id) => void off.push(id), raiseTask: async () => {}, pause: async () => {} } }, body('checkout.session.completed', discounted()))
    expect(answer.status).toBe(200)
    expect(sent[0].map(textOf).find((one) => one.sql.includes('insert into orders'))!.params).toContain('WELCOME10-UNIT01')
    // The link's own after-work (its other sessions expired) and nothing for the code
    expect(answer.later).toHaveLength(1)
    for (const work of answer.later ?? []) await work()
    expect([asked, off]).toEqual([['promo_unitLink1'], []])
  })

  test('nor does a link\'s second payment, a link\'s row that cannot be used, or a link\'s session that says it takes codes', async () => {
    const codesOf = (off: string[]) => ({ ownCode: async () => ({ code: 'WELCOME10-UNIT01' }), switchOff: async (id: string) => void off.push(id), raiseTask: async () => {}, pause: async () => {} })
    const flagged = body('checkout.session.completed', { ...discounted(), allow_promotion_codes: true })
    for (const stood of [
      stand({ row: row(), projectId: 'project-link' }, { outcome: 'paid_twice' }),
      stand({ row: row({ shareToken: null }), projectId: 'project-link' }, { outcome: 'unreadable_checkout' }),
      stand({ row: row({ lines: [] }), projectId: 'project-link' }, { outcome: 'unreadable_checkout' }),
    ]) {
      const off: string[] = []
      const answer = await post({ ...stood.deps, codes: codesOf(off) }, flagged)
      expect(answer.status).toBe(200)
      for (const work of answer.later ?? []) await work()
      expect(off).toEqual([])
    }
  })

  test('a link paid with none: the same statements in the same places, a discount of 0 and no code, and no email_subscribers read at all', async () => {
    const { deps, sent } = stand({ row: row(), projectId: 'project-link' })
    await post(deps)
    const texts = sent[0].map(textOf)
    const order = texts.find((one) => one.sql.includes('insert into orders'))!
    expect(order.sql).toContain('discount_cents, discount_code')
    expect(texts.map((one) => one.sql).join(' ')).not.toContain('email_subscribers')
    expect(texts.find((one) => one.sql.includes('insert into stripe_events'))!.params).toContain(false)
    expect(texts.some((one) => one.params.includes(' was paid an amount that does not match its checkout. Check it before building.'))).toBe(false)
  })
})
