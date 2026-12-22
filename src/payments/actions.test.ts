import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { revalidatePath } from 'next/cache'
import { AccessError, requireSectionForAction } from '@/auth/access'
import type { Order } from '@/orders/order'
import { getOrder } from '@/orders/queries'
import { getBuildOwnerId, getLeadTimeDays, getStripeSettings } from '@/settings/queries'
import { addLinkToOrders, createPayLink, removePayLink, replacePayLink, stopWaitingForPayment } from './actions'
import { orderOfLink, paidLinkRows } from './linkQueries'
import type { LinkPaidRow } from './links'
import { PAY_TOKEN } from './payment'
import { payLinkOf, storedSessionOf } from './queries'
import { payments, type Payments } from './stripe'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// What the link actions read: the order (to word a refusal), the Stripe Tax switch, who build tasks go to (the
// reconcile every order write ends with), the stored link and session, and whether Stripe is connected
vi.mock('@/orders/queries', () => ({ getOrder: vi.fn() }))
vi.mock('@/settings/queries', () => ({ getStripeSettings: vi.fn(), getBuildOwnerId: vi.fn(), getLeadTimeDays: vi.fn() }))
// Labs' customer links, as Add to orders reads them: the order a link already has, and its paid rows
vi.mock('./linkQueries', () => ({ orderOfLink: vi.fn(), paidLinkRows: vi.fn() }))
vi.mock('./queries', () => ({ storedSessionOf: vi.fn(), payLinkOf: vi.fn() }))
// This site's own address (NEXTAUTH_URL), the one base a link and Stripe's return addresses are built on
vi.mock('./site', () => ({ requirePayBaseUrl: () => 'https://admin.example.test' }))
vi.mock('./stripe', () => ({ payments: vi.fn() }))

// A stand-in database: each statement handed to it is recorded, and each batch awaited takes the next queued
// answer (an empty list when none is queued)
const fake = vi.hoisted(() => ({ results: [] as unknown[], calls: [] as { chain: string[]; args: unknown[][] }[] }))
vi.mock('@/db', () => {
  type Call = { chain: string[]; args: unknown[][] }
  function chain(call: Call): unknown {
    return new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') {
            const result = fake.results.length > 0 ? fake.results.shift() : []
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => Promise.resolve(result).then(resolve, reject)
          }
          return (...args: unknown[]) => {
            call.chain.push(String(prop))
            call.args.push(args)
            return chain(call)
          }
        },
      },
    )
  }
  const db = new Proxy(
    {},
    {
      get(_, prop) {
        return (...args: unknown[]) => {
          const call: Call = { chain: [String(prop)], args: [args] }
          fake.calls.push(call)
          return chain(call)
        }
      },
    },
  )
  return { db }
})

/** Every statement handed to the database, in order, as its text on one line and its values. */
const executed = () =>
  fake.calls
    .filter((c) => c.chain[0] === 'execute')
    .map((c) => new PgDialect().sqlToQuery(c.args[0][0] as SQL))
    .map((query) => ({ text: query.sql.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim(), params: query.params }))
const transactions = () => fake.calls.filter((c) => c.chain[0] === 'batch').length
const wroteAnything = () => fake.calls.length > 0

const LOCK = 'select id from orders where id = $1 for update'
const CHECK_SESSION = 'select 1 / (case when o.stripe_session_id is not distinct from $1::text then 1 else 0 end) as unchanged from orders o where o.id = $2'
const CLEAR_SESSION = 'update orders set stripe_session_id = null, updated_at = now() where id = $1'
/** The answer of a link's transaction: the lock's, the guard's two, the write's rows, the reconcile's two. */
const answers = (write: Record<string, unknown>[]) => [{ rows: [{ id: 'o1' }] }, { rows: [{ unchanged: 1 }] }, { rows: [] }, { rows: write }, { rows: [] }, { rows: [{ made: 0 }] }]

/**
 * The one transaction a link write is: the order locked, the guard for the session it closed, the write, the
 * reconcile. Hands back the write.
 */
function written(closed: string | null = null) {
  expect(transactions()).toBe(1)
  const [lock, check, clear, write, remove, make, ...more] = executed()
  expect(more).toEqual([])
  expect(lock).toEqual({ text: LOCK, params: ['o1'] })
  expect(check).toEqual({ text: CHECK_SESSION, params: [closed, 'o1'] })
  expect(clear).toEqual({ text: CLEAR_SESSION, params: ['o1'] })
  expect(remove.text).toMatch(/^delete from tasks t using order_items it, orders o where o.id = \$1 /)
  expect(make.text).toMatch(/^with claimed as \(update order_items it set task_id/)
  return write
}

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }
const OPEN = 'cs_test_e2eInventedOpenSession'
const EXISTING = 'https://admin.example.test/pay/e2eInventedTokenAAAA'
const NOT_CONNECTED = 'Payments are not connected yet.'

const order = (over: Partial<Order> = {}): Order => ({
  id: 'o1', number: 23, source: 'manual', customerName: 'Sarah K.', customerEmail: '', delivery: 'shipping', address: '', channel: '',
  shippingCents: 0, taxCents: 0, placedDay: '2026-12-08', paidDay: null, paidVia: null, dueDay: null, cancelled: false, step: 'placed', stepDays: {}, projectId: 'p1',
  items: [{ id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false, state: 'to_build', taskId: null, productId: null }],
  paymentPendingAt: null, stripePaymentWaiting: false, stripePaidCents: null, stripePaidAt: null, refundedCents: null,
  ...over,
})
const lines = (n: number, unitCents = 100) => Array.from({ length: n }, (_, at) => ({ ...order().items[0], id: `i${at}`, unitCents }))

/** A stand-in Stripe whose expireSession answers `answer` (or throws when it is an Error). */
function stripe(answer: 'expired' | 'complete' | 'gone' | Error = 'expired') {
  const expireSession = vi.fn(async () => {
    if (answer instanceof Error) throw answer
    return answer
  })
  const standIn: Payments = { expireSession, createSession: vi.fn(), readSession: vi.fn() }
  vi.mocked(payments).mockReturnValue(standIn)
  return expireSession
}

/** The address an action answered, or a failure's message. */
const pathOf = (result: Awaited<ReturnType<typeof createPayLink>>) => (result.ok ? result.data.address : result.message)
const tokenOf = (address: string) => address.replace(/^https:\/\/admin\.example\.test\/pay\//, '')

beforeEach(() => {
  fake.results = []
  fake.calls = []
  vi.mocked(revalidatePath).mockClear()
  vi.mocked(requireSectionForAction).mockReset().mockResolvedValue(admin)
  vi.mocked(getOrder).mockReset().mockResolvedValue(order())
  vi.mocked(getStripeSettings).mockReset().mockResolvedValue({ tax: false })
  vi.mocked(getBuildOwnerId).mockReset().mockResolvedValue(null)
  vi.mocked(storedSessionOf).mockReset().mockResolvedValue({ sessionId: null })
  vi.mocked(payLinkOf).mockReset().mockResolvedValue(null)
  vi.mocked(getLeadTimeDays).mockReset().mockResolvedValue(30)
  vi.mocked(orderOfLink).mockReset().mockResolvedValue(null)
  vi.mocked(paidLinkRows).mockReset().mockResolvedValue([])
  stripe()
})
afterEach(() => vi.restoreAllMocks())

const acts = [
  ['createPayLink', createPayLink],
  ['replacePayLink', replacePayLink],
  ['removePayLink', removePayLink],
] as const
const makers = [
  ['createPayLink', createPayLink],
  ['replacePayLink', replacePayLink],
] as const

test('a refused session returns ok: false and touches nothing, from each action, each guarding orders', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  for (const [, act] of acts) expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(wroteAnything()).toBe(false)
  expect(getOrder).not.toHaveBeenCalled()
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['orders'])
})

test.each(acts)('%s: with payments off it says so calmly, and reads and writes nothing', async (_, act) => {
  vi.mocked(payments).mockReturnValue(null)
  expect(await act({ id: 'o1' })).toEqual({ ok: false, message: NOT_CONNECTED })
  expect(wroteAnything()).toBe(false)
  expect(getOrder).not.toHaveBeenCalled()
  expect(storedSessionOf).not.toHaveBeenCalled()
})

test.each(acts)('%s: an id that is not one is refused before anything is read', async (_, act) => {
  expect((await act({ id: '' })).ok).toBe(false)
  expect((await act({})).ok).toBe(false)
  expect(getOrder).not.toHaveBeenCalled()
  expect(wroteAnything()).toBe(false)
})

describe.each(makers)('%s', (_, act) => {
  test.each([
    ['a paid order', order({ paidDay: '2026-12-10', dueDay: '2027-01-09', paidVia: 'cash' }), 'This order is paid.'],
    ['a cancelled order', order({ cancelled: true }), 'This order is cancelled.'],
    ['an empty order', order({ items: [] }), 'Add an item first.'],
    ['a 49-cent order', order({ items: lines(1, 49) }), 'The total is under 50 cents.'],
    ['an order whose bank payment is clearing', order({ paymentPendingAt: new Date('2026-12-11T18:00:00Z') }), 'A bank payment is clearing.'],
    ['an order past 100 Stripe lines', order({ items: lines(100), taxCents: 500 }), 'This order has too many items for a payment link.'],
    ['an order that holds a discount', order({ discountCents: 4_500 }), 'This order was paid with a discount code. A payment link would charge the full price.'],
  ])('%s has no link: refused, nothing asked of Stripe, nothing written', async (__, stored, message) => {
    const expire = stripe()
    vi.mocked(getOrder).mockResolvedValue(stored)
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message })
    expect(expire).not.toHaveBeenCalled()
    expect(wroteAnything()).toBe(false)
    // the page that offered it was stale: it is refreshed with the refusal
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('past 100 lines counts the typed tax as Stripe does: with Stripe Tax on, 100 lines and a typed tax may have a link', async () => {
    vi.mocked(getOrder).mockResolvedValue(order({ items: lines(100), taxCents: 500 }))
    vi.mocked(getStripeSettings).mockResolvedValue({ tax: true })
    fake.results = [answers([{ pay_token: 'x' }])]
    expect((await act({ id: 'o1' })).ok).toBe(true)
    expect(written().params).toContain(true)
  })

  test('an order that is gone says so, and nothing is written', async () => {
    vi.mocked(getOrder).mockResolvedValue(null)
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'That order is gone.' })
    expect(wroteAnything()).toBe(false)
  })

  test('the link is a new 22-character token, written only while the order may have one (the rule is in the write too)', async () => {
    fake.results = [answers([{ pay_token: 'x' }])]
    const result = await act({ id: 'o1' })
    const path = pathOf(result)
    expect(path).toMatch(/^https:\/\/admin\.example\.test\/pay\/[A-Za-z0-9_-]{22}$/)
    expect(tokenOf(path)).toMatch(PAY_TOKEN)
    const write = written()
    expect(write.text).toContain('update orders o set pay_token = $1, updated_at = now() where o.id = $2')
    expect(write.text).toContain('and o.cancelled_at is null and o.paid_day is null and o.payment_pending_at is null and coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0) and o.discount_cents = 0 and exists (select 1 from order_items i where i.order_id = o.id)')
    expect(write.text).toContain('between $3 and $4')
    expect(write.text).toContain("+ case when not $5::boolean and o.tax_cents > 0 then 1 else 0 end + case when $6::boolean and o.delivery = 'pickup' and o.shipping_cents > 0 then 1 else 0 end <= $7 returning o.pay_token")
    expect(write.params).toEqual([tokenOf(path), 'o1', 50, 99_999_999, false, false, 100])
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('the stored session is closed first, and the write is conditioned on it', async () => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    const expire = stripe('expired')
    fake.results = [answers([{ pay_token: 'x' }])]
    expect((await act({ id: 'o1' })).ok).toBe(true)
    expect(expire).toHaveBeenCalledWith(OPEN)
    written(OPEN)
  })

  test('with no session stored nothing is asked of Stripe', async () => {
    const expire = stripe()
    fake.results = [answers([{ pay_token: 'x' }])]
    expect((await act({ id: 'o1' })).ok).toBe(true)
    expect(expire).not.toHaveBeenCalled()
    written(null)
  })

  test('the order paid between the read and the write: the write takes nothing, and the fresh read says why', async () => {
    vi.mocked(getOrder).mockResolvedValueOnce(order()).mockResolvedValue(order({ paidDay: '2026-12-10', dueDay: '2027-01-09', paidVia: 'cash' }))
    fake.results = [answers([])]
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'This order is paid.' })
  })
})

test('Get payment link on an order that has one hands that one back, and writes nothing', async () => {
  vi.mocked(payLinkOf).mockResolvedValue(EXISTING)
  expect(await createPayLink({ id: 'o1' })).toEqual({ ok: true, data: { address: EXISTING } })
  expect(wroteAnything()).toBe(false)
})

test('Get payment link on a paid or cancelled order that still holds a token says why, and hands back no link', async () => {
  vi.mocked(payLinkOf).mockResolvedValue(EXISTING)
  for (const [stored, why] of [
    [order({ paidDay: '2026-12-10', dueDay: '2027-01-09', paidVia: 'cash' }), 'This order is paid.'],
    [order({ cancelled: true }), 'This order is cancelled.'],
  ] as const) {
    vi.mocked(getOrder).mockResolvedValue(stored)
    expect(await createPayLink({ id: 'o1' })).toEqual({ ok: false, message: why })
  }
  expect(wroteAnything()).toBe(false)
})

test('the order paid while another Get payment link made its token: the fresh read says paid, not the other one\'s link', async () => {
  vi.mocked(getOrder).mockResolvedValueOnce(order()).mockResolvedValue(order({ paidDay: '2026-12-10', dueDay: '2027-01-09', paidVia: 'cash' }))
  vi.mocked(payLinkOf).mockResolvedValueOnce(null).mockResolvedValue(EXISTING)
  fake.results = [answers([])]
  expect(await createPayLink({ id: 'o1' })).toEqual({ ok: false, message: 'This order is paid.' })
})

test('two Get payment link at once: the second takes nothing (the write wants no link yet) and hands back the first one\'s', async () => {
  fake.results = [answers([])]
  vi.mocked(payLinkOf).mockResolvedValueOnce(null).mockResolvedValue(EXISTING)
  expect(await createPayLink({ id: 'o1' })).toEqual({ ok: true, data: { address: EXISTING } })
  expect(written().text).toContain('where o.id = $2 and o.pay_token is null and')
})

test('New link puts a different token in place of any, every time: the write does not want the order without one', async () => {
  vi.mocked(payLinkOf).mockResolvedValue(EXISTING)
  const paths: string[] = []
  for (let n = 0; n < 3; n++) {
    fake.calls = []
    fake.results = [answers([{ pay_token: 'x' }])]
    paths.push(pathOf(await replacePayLink({ id: 'o1' })))
    expect(written().text).not.toContain('pay_token is null')
  }
  expect(new Set([...paths, EXISTING]).size).toBe(4)
})

test('Turn off link clears the token behind the order\'s lock and the session\'s guard', async () => {
  vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
  const expire = stripe('gone')
  fake.results = [answers([{ id: 'o1' }])]
  expect(await removePayLink({ id: 'o1' })).toEqual({ ok: true, data: undefined })
  expect(expire).toHaveBeenCalledWith(OPEN)
  expect(written(OPEN)).toEqual({ text: 'update orders set pay_token = null, updated_at = now() where id = $1 returning id', params: ['o1'] })
  // an order that is gone says so
  fake.calls = []
  fake.results = [answers([])]
  expect(await removePayLink({ id: 'o1' })).toEqual({ ok: false, message: 'That order is gone.' })
})

describe.each(acts)('%s and the open session', (_, act) => {
  test('Stripe says the session is complete: refused as being paid, and nothing is written', async () => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    stripe('complete')
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'This order is being paid right now. Try again in a minute.' })
    expect(wroteAnything()).toBe(false)
  })

  test('Stripe cannot be reached: refused, and nothing is written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    stripe(new Error('connection refused'))
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'Stripe could not be reached. Try again.' })
    expect(wroteAnything()).toBe(false)
  })

  test('a session stored after it was closed stops the transaction: it says the order changed', async () => {
    const stopped = Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }))
    stopped.catch(() => {})
    fake.results = [stopped]
    expect(await act({ id: 'o1' })).toEqual({ ok: false, message: 'This order changed. Try again.' })
    expect(transactions()).toBe(1)
  })
})

describe('stopWaitingForPayment: no longer waiting for a bank payment', () => {
  test('clears payment_pending_at alone, behind the order\'s lock with its reconcile, asking Stripe nothing', async () => {
    const expire = stripe()
    fake.results = [[{ rows: [{ id: 'o1' }] }, { rows: [{ id: 'o1' }] }, { rows: [] }, { rows: [{ made: 0 }] }]]
    expect(await stopWaitingForPayment({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(transactions()).toBe(1)
    const [lock, write, remove, make, ...more] = executed()
    expect(more).toEqual([])
    expect(lock).toEqual({ text: LOCK, params: ['o1'] })
    expect(write).toEqual({ text: 'update orders set payment_pending_at = null, updated_at = now() where id = $1 and payment_pending_at is not null returning id', params: ['o1'] })
    expect(remove.text).toMatch(/^delete from tasks t using order_items it, orders o where o.id = \$1 /)
    expect(make.text).toMatch(/^with claimed as \(update order_items it set task_id/)
    expect(expire).not.toHaveBeenCalled()
  })

  test('an order not clearing is already as asked; one that is gone says so', async () => {
    fake.results = [[{ rows: [{ id: 'o1' }] }, { rows: [] }, { rows: [] }, { rows: [{ made: 0 }] }]]
    expect(await stopWaitingForPayment({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    vi.mocked(getOrder).mockResolvedValue(null)
    fake.results = [[{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [{ made: 0 }] }]]
    expect(await stopWaitingForPayment({ id: 'o1' })).toEqual({ ok: false, message: 'That order is gone.' })
  })

  test('guarded by orders, and an id that is not one is refused before anything is touched', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValueOnce(new AccessError(403))
    expect((await stopWaitingForPayment({ id: 'o1' })).ok).toBe(false)
    expect(requireSectionForAction).toHaveBeenCalledWith('orders')
    expect((await stopWaitingForPayment({ id: '' })).ok).toBe(false)
    expect(wroteAnything()).toBe(false)
  })
})

describe('addLinkToOrders: a paid labs link becomes an order', () => {
  // Invented: a real link's customer never goes in a test
  const TOKEN = 'e2eLinksTokenAAAAAAAAA'
  const NAME = 'E2E links: Test Customer'
  const paidRow = (over: Partial<LinkPaidRow> = {}): LinkPaidRow => ({
    token: TOKEN, optionNumber: 1, status: 'paid', customerName: NAME, customerEmail: null, priceCents: 55_000, currency: 'USD',
    shippingCents: null, variant: 'console', finish: 'Walnut', render: {}, shopifyOrderName: null, paidAt: new Date('2026-12-02T20:00:00Z'), ...over,
  })

  /** The answer of the transaction that makes an order of `lines` lines: the three new rows, two per line, the lock, the pay, the reconcile. */
  const madeAnswers = (lines: number) => [...Array.from({ length: 3 + 2 * lines + 1 }, () => ({ rows: [] })), { rows: [{ paid: 1 }] }, { rows: [] }, { rows: [{ made: 1 }] }, { rows: [{ paid: 1 }] }]

  test('refused for a role without orders, before anything is read', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: false, message: 'You cannot do that.' })
    expect(requireSectionForAction).toHaveBeenCalledWith('orders')
    expect(orderOfLink).not.toHaveBeenCalled()
    expect(wroteAnything()).toBe(false)
  })

  test('a token that is not one of labs\' is refused before anything is read', async () => {
    for (const input of [{}, { token: '' }, { token: 'short' }, { token: `${TOKEN}A` }, { token: 'e2eLinks/okenAAAAAAAAA' }, null]) {
      expect((await addLinkToOrders(input)).ok).toBe(false)
    }
    expect(orderOfLink).not.toHaveBeenCalled()
    expect(wroteAnything()).toBe(false)
  })

  test('a link an order already carries answers that order and writes nothing', async () => {
    vi.mocked(orderOfLink).mockResolvedValue({ id: 'o9', number: 41 })
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: true, data: { id: 'o9', number: 41, already: true } })
    expect(paidLinkRows).not.toHaveBeenCalled()
    expect(wroteAnything()).toBe(false)
  })

  test('a link not paid is refused, and nothing is written', async () => {
    vi.mocked(paidLinkRows).mockResolvedValue([])
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: false, message: 'This link is not paid.' })
    expect(wroteAnything()).toBe(false)
  })

  test('rows that cannot be read are refused with why, and nothing is written', async () => {
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow({ priceCents: 550.5 })])
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: false, message: 'This link\'s price cannot be read.' })
    expect(wroteAnything()).toBe(false)
  })

  test('one transaction: the project, the order with the token, named; each line added then saved; locked, paid, reconciled', async () => {
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow()])
    vi.mocked(orderOfLink).mockResolvedValueOnce(null).mockResolvedValue({ id: 'made', number: 42 })
    fake.results = [madeAnswers(1)]
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: true, data: { id: 'made', number: 42, already: false } })
    expect(transactions()).toBe(1)
    const [linkLock, project, made, named, add, save, lock, pay, remove, make, paidCheck, ...more] = executed()
    expect(more).toEqual([])
    const orderId = made.params[0]
    const projectId = project.params[0]
    // First of all, the link's advisory lock (the same one a website payment of the link takes), keyed on the token
    expect(linkLock.text).toContain('pg_advisory_xact_lock')
    expect(linkLock.params).toEqual(['link:' + TOKEN])
    expect(project.text).toBe("insert into projects (id, name) values ($1, '')")
    // custom_link, the link's name, no email, shipping 0 (labs left it to Shopify), placed and paid on labs' day, the token
    // ...and the order's own receipt link, new with it
    expect(made.params).toEqual([orderId, 'custom_link', NAME, '', 0, '2026-12-02', projectId, TOKEN, expect.stringMatching(/^[A-Za-z0-9_-]{32}$/)])
    expect(named.params).toEqual([orderId, projectId])
    expect(add.text).toMatch(/^insert into order_items \(id, order_id, position, title, unit_cents\)/)
    const lineId = add.params[0]
    expect(add.params).toContain('Custom console, Walnut')
    expect(save.text).toMatch(/^with before as/)
    expect(save.params.slice(0, 6)).toEqual([lineId, 'Custom console, Walnut', 'Warped', 1, 55_000, false])
    expect(lock).toEqual({ text: LOCK, params: [orderId] })
    // Paid on labs' day, by other (marked paid by hand in labs: no Shopify order), due 30 days on
    expect(pay.params.slice(0, 4)).toEqual(['2026-12-02', 'other', '2027-01-01', orderId])
    expect(remove.text).toMatch(/^delete from tasks t using order_items it, orders o where o.id = \$1 /)
    expect(make.text).toMatch(/^with claimed as \(update order_items it set task_id/)
    // Last, the check that the pay took: an order it did not pay fails the whole transaction
    expect(paidCheck).toEqual({ text: 'select 1 / (select count(*)::int from orders o where o.id = $1 and o.paid_day is not null) as paid', params: [orderId] })
  })

  test('the pay took nothing: the check fails the whole transaction, nothing is written, and it says it did not save', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow()])
    const unpaid = Promise.reject(Object.assign(new Error(`Failed query params: ${NAME}`), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }))
    unpaid.catch(() => {})
    fake.results = [unpaid]
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(transactions()).toBe(1)
    expect(logged.mock.calls.flat().join(' ')).not.toContain(NAME)
  })

  test('an invoice: a line for each of its lines, from stock', async () => {
    const render = { items: [{ description: 'Sheet', quantity: 4, unitCents: 12_000 }, { description: 'Cutting', quantity: 1, unitCents: 2_500 }] }
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow({ variant: 'materials', finish: 'Birch', priceCents: 50_500, render })])
    vi.mocked(orderOfLink).mockResolvedValueOnce(null).mockResolvedValue({ id: 'made', number: 42 })
    fake.results = [madeAnswers(2)]
    expect((await addLinkToOrders({ token: TOKEN })).ok).toBe(true)
    const saves = executed().filter((statement) => statement.text.startsWith('with before as'))
    expect(saves.map((save) => save.params.slice(1, 6))).toEqual([
      ['Sheet', '', 4, 12_000, true],
      ['Cutting', '', 1, 2_500, true],
    ])
  })

  test('two presses at once: the second\'s transaction fails on the token\'s uniqueness, writes nothing, and answers the first\'s order', async () => {
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow()])
    vi.mocked(orderOfLink).mockResolvedValueOnce(null).mockResolvedValue({ id: 'first', number: 41 })
    const taken = Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'orders_share_token_unique' }) }))
    taken.catch(() => {})
    fake.results = [taken]
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: true, data: { id: 'first', number: 41, already: true } })
    expect(transactions()).toBe(1)
    // Worded from a read after the failed batch, so the pages are refreshed again then (fromRead), as the first press's are
    expect(revalidatePath).toHaveBeenCalledTimes(2)
  })

  test('any other failure is not taken for the race: a plain refusal, the error logged by name only', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(paidLinkRows).mockResolvedValue([paidRow()])
    const failed = Promise.reject(Object.assign(new Error(`Failed query params: ${NAME}`), { cause: Object.assign(new Error('other'), { code: '23505', constraint: 'orders_pay_token_unique' }) }))
    failed.catch(() => {})
    fake.results = [failed]
    expect(await addLinkToOrders({ token: TOKEN })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(logged.mock.calls.flat().join(' ')).not.toContain(NAME)
  })
})
