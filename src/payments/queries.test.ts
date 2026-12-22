import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { getStripeSettings } from '@/settings/queries'
import { countUnmatchedPayments, getPayView, payLinkOf, readPayOrder, refundedDayOf } from './queries'
import { payments, publishableKeyProblem } from './stripe'

vi.mock('@/settings/queries', () => ({ getStripeSettings: vi.fn() }))
vi.mock('./stripe', () => ({ payments: vi.fn(), publishableKeyProblem: vi.fn() }))

// A stand-in database: records the table read and the condition, answers the queued rows
const read = vi.hoisted(() => ({
  connected: true,
  rows: [] as { count: number }[],
  from: '',
  where: null as unknown,
  columns: {} as Record<string, unknown>,
  executed: [] as unknown[],
  found: [] as Record<string, unknown>[],
  fails: null as Error | null,
  /** What a select with a limit answers (payLinkOf's one row). */
  limited: [] as Record<string, unknown>[],
}))
vi.mock('@/db', () => {
  const db = {
    execute: async (statement: unknown) => {
      read.executed.push(statement)
      if (read.fails) throw read.fails
      return { rows: read.found }
    },
    select: (columns: Record<string, unknown>) => {
      read.columns = columns
      return {
        from: (table: Table) => {
          read.from = getTableName(table)
          return {
            where: (condition: unknown) => {
              read.where = condition
              return Object.assign(Promise.resolve(read.rows), { limit: async () => read.limited })
            },
          }
        },
      }
    },
  }
  return {
    get db() {
      return read.connected ? db : null
    },
  }
})

beforeEach(() => {
  read.connected = true
  read.rows = []
  read.executed = []
  read.found = []
  read.fails = null
  read.limited = []
  vi.mocked(payments).mockReset().mockReturnValue({} as never)
  vi.mocked(publishableKeyProblem).mockReset().mockReturnValue(null)
  vi.mocked(getStripeSettings).mockReset().mockResolvedValue({ tax: false })
})

test('counts the payments that matched no order, once each: by the session, whichever of its paying events was recorded', async () => {
  read.rows = [{ count: 3 }]
  expect(await countUnmatchedPayments()).toBe(3)
  expect(read.from).toBe('stripe_events')
  // count(distinct object_id): a bank payment's completed and async_payment_succeeded share their session's id
  const counted = new PgDialect().sqlToQuery(read.columns.count as SQL)
  expect(counted.sql).toBe('count(distinct "stripe_events"."object_id")::int')
  const where = new PgDialect().sqlToQuery(read.where as SQL)
  expect(where.sql).toBe('("stripe_events"."outcome" = $1 and "stripe_events"."type" in ($2, $3))')
  expect(where.params).toEqual(['no_order', 'checkout.session.completed', 'checkout.session.async_payment_succeeded'])
})

test('none is 0', async () => {
  read.rows = [{ count: 0 }]
  expect(await countUnmatchedPayments()).toBe(0)
})

test('with no database it throws, as the settings reads do', async () => {
  read.connected = false
  await expect(countUnmatchedPayments()).rejects.toThrow('No database')
})

describe('the day an order\'s last refund was recorded', () => {
  test('the newest refunded event of the order, as a day in the studio (an evening there is the next day in UTC)', async () => {
    read.rows = [{ at: new Date('2026-12-22T06:30:00Z') }] as never
    expect(await refundedDayOf('order-1')).toBe('2026-12-21')
    expect(read.from).toBe('stripe_events')
    expect(new PgDialect().sqlToQuery(read.columns.at as SQL).sql).toBe('max("stripe_events"."created_at")')
    const where = new PgDialect().sqlToQuery(read.where as SQL)
    expect(where.sql).toBe('("stripe_events"."order_id" = $1 and "stripe_events"."outcome" = $2)')
    expect(where.params).toEqual(['order-1', 'refunded'])
  })

  test('none recorded against the order: no day', async () => {
    read.rows = [{ at: null }] as never
    expect(await refundedDayOf('order-1')).toBeNull()
    read.rows = []
    expect(await refundedDayOf('order-1')).toBeNull()
  })

  test('with no database it throws', async () => {
    read.connected = false
    await expect(refundedDayOf('order-1')).rejects.toThrow('No database')
  })
})

const TOKEN = 'e2eInventedPayTokenAAA'
const row = {
  id: 'order-1',
  number: 1042,
  customer_email: 'buyer@example.com',
  delivery: 'shipping',
  shipping_cents: 12_500,
  tax_cents: 0,
  paid_day: null,
  paid_via: null,
  cancelled: false,
  pending_ms: null,
  stripe_paid_cents: null,
  refunded_cents: null,
  discount_cents: 0,
  stripe_session_id: 'cs_test_e2eInventedOpenSession',
  status_token: 'unitInventedStatusTokenAAAAAAAAA',
  marker: '2026-12-14 17:00:00.123456+00',
  items: JSON.stringify([{ title: 'Tiled side table', quantity: 2, unitCents: 45_000 }]),
}

describe('readPayOrder', () => {
  test('a token that is not a pay token is never looked up', async () => {
    for (const token of ['', 'short', `${TOKEN}x`, '../../orders/aaaaaaaaaa', "e2eInvented'PayTokenAA"]) expect(await readPayOrder(token)).toBeNull()
    expect(read.executed).toEqual([])
  })

  test('one statement by the token: the order, its lines, the marker as text and the stored session', async () => {
    read.found = [{ ...row, pending_ms: Date.parse('2026-12-10T15:00:00Z') }]
    const found = await readPayOrder(TOKEN)
    expect(found).toEqual({
      order: {
        id: 'order-1',
        number: 1042,
        customerEmail: 'buyer@example.com',
        delivery: 'shipping',
        shippingCents: 12_500,
        taxCents: 0,
        paidDay: null,
        paidVia: null,
        cancelled: false,
        paymentPendingAt: new Date('2026-12-10T15:00:00Z'),
        stripePaidCents: null,
        refundedCents: null,
        discountCents: 0,
        items: [{ title: 'Tiled side table', quantity: 2, unitCents: 45_000 }],
      },
      marker: '2026-12-14 17:00:00.123456+00',
      sessionId: 'cs_test_e2eInventedOpenSession',
      statusToken: 'unitInventedStatusTokenAAAAAAAAA',
    })
    const query = new PgDialect().sqlToQuery(read.executed[0] as SQL)
    expect(query.params).toEqual([TOKEN])
    expect(query.sql).toContain('where o.pay_token = $1')
    expect(query.sql).toContain('o.updated_at::text as marker')
    // The discount is read: an order that holds one is closed to its link (linkProblem)
    expect(query.sql).toContain('o.discount_cents')
    // No name and no address are read
    expect(query.sql).not.toContain('customer_name')
    expect(query.sql).not.toContain('address')
  })

  test('a token that finds nothing is null', async () => {
    expect(await readPayOrder(TOKEN)).toBeNull()
  })
})

describe('getPayView', () => {
  test('payments off: closed, and nothing is read', async () => {
    vi.mocked(payments).mockReturnValue(null)
    read.found = [row]
    expect(await getPayView(TOKEN)).toEqual({ state: 'closed' })
    expect(read.executed).toEqual([])
    expect(getStripeSettings).not.toHaveBeenCalled()
  })

  test('the publishable key missing or of the other mode: closed, and nothing is read (no form could mount)', async () => {
    for (const problem of ['missing', 'mismatch'] as const) {
      vi.mocked(publishableKeyProblem).mockReturnValue(problem)
      read.found = [row]
      expect(await getPayView(TOKEN)).toEqual({ state: 'closed' })
      expect(read.executed).toEqual([])
      expect(getStripeSettings).not.toHaveBeenCalled()
    }
  })

  test('the order its token finds, with the Stripe Tax switch, and no customer detail', async () => {
    read.found = [row]
    const view = await getPayView(TOKEN)
    expect(view).toEqual({ state: 'open', number: 1042, lines: [{ title: 'Tiled side table', quantity: 2, unitCents: 45_000 }], shippingCents: 12_500, taxCents: 0, totalCents: 102_500, sessionStored: true })
    expect(JSON.stringify(view)).not.toContain('cs_test_')
    expect(JSON.stringify(view)).not.toContain('buyer@example.com')
    vi.mocked(getStripeSettings).mockResolvedValue({ tax: true })
    expect(await getPayView(TOKEN)).toMatchObject({ taxCents: null })
    read.found = [{ ...row, stripe_session_id: null }]
    expect(await getPayView(TOKEN)).toMatchObject({ sessionStored: false })
  })

  test('a failed read never carries the token on: the log line and the error thrown on are fixed words', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    // As drizzle 0.45 words a failed query: the statement and its params, the token among them
    read.fails = Object.assign(new Error(`Failed query: select … where o.pay_token = $1\nparams: ${TOKEN}`), { name: 'DrizzleQueryError', cause: new Error(TOKEN) })
    const thrown = await getPayView(TOKEN).then(
      () => null,
      (error: unknown) => error,
    )
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toBe('The payment link could not be read.')
    expect((thrown as Error).cause).toBeUndefined()
    expect(JSON.stringify([String(thrown), (thrown as Error).stack])).not.toContain(TOKEN)
    expect(logged.mock.calls).toEqual([['Pay: the payment link could not be read: DrizzleQueryError']])
    logged.mockRestore()
  })

  test('an unknown or malformed token is closed, the same as a cancelled order', async () => {
    expect(await getPayView(TOKEN)).toEqual({ state: 'closed' })
    expect(await getPayView('nope')).toEqual({ state: 'closed' })
    read.found = [{ ...row, cancelled: true }]
    expect(await getPayView(TOKEN)).toEqual({ state: 'closed' })
  })
})

describe('payLinkOf: the address an admin copies', () => {
  const LINK_TOKEN = 'e2eInventedPayTokenAAA'
  afterEach(() => vi.unstubAllEnvs())

  test("the pay link base unset: this site's own address, as it always was", async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
    vi.stubEnv('PAY_LINK_BASE', '')
    read.limited = [{ token: LINK_TOKEN }]
    expect(await payLinkOf('order-1')).toBe(`https://admin.example.test/pay/${LINK_TOKEN}`)
    expect(read.from).toBe('orders')
  })

  test("the pay link base set: the website's address, with nothing of this site's in it", async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
    vi.stubEnv('PAY_LINK_BASE', 'https://www.example.test')
    read.limited = [{ token: LINK_TOKEN }]
    const address = await payLinkOf('order-1')
    expect(address).toBe(`https://www.example.test/pay/${LINK_TOKEN}`)
    expect(address).not.toContain('admin')
  })

  test('an order with no link has no address', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://admin.example.test')
    read.limited = [{ token: null }]
    expect(await payLinkOf('order-1')).toBeNull()
    read.limited = []
    expect(await payLinkOf('order-1')).toBeNull()
  })
})
