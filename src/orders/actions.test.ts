import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { storedSessionOf } from '@/payments/queries'
import { payments, type Payments } from '@/payments/stripe'
import { getBuildOwnerId, getLeadTimeDays } from '@/settings/queries'
import { parseShipTo } from '@/shipping/labels'
import {
  addOrderItem, cancelOrder, createOrder, deleteOrder, markOrderPaid, markOrderUnpaid, removeOrderItem, saveOrderDetails, saveOrderMoney,
  saveOrderReceipt, setItemState, setOrderDueDay, setOrderStep, updateOrderItem,
} from './actions'
import { addressFieldsOf } from './address'
import type { BuildItem } from './buildTasks'
import { getBuildOrder, orderHasLabel, orderHasShipment, type BuildOrder } from './queries'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
// What the actions read before they write: the order (only to word a refusal, and for a line's order), the lead
// time, and who build tasks go to. Each test says what is there
vi.mock('./queries', () => ({ getBuildOrder: vi.fn(), orderHasLabel: vi.fn(), orderHasShipment: vi.fn() }))
vi.mock('@/settings/queries', () => ({ getLeadTimeDays: vi.fn(), getBuildOwnerId: vi.fn() }))
// The order's stored Stripe session (none, unless a test says), and Stripe itself: off unless a test stands it in
vi.mock('@/payments/queries', () => ({ storedSessionOf: vi.fn() }))
vi.mock('@/payments/stripe', () => ({ payments: vi.fn() }))
vi.mock('@/kit/days', async (actual) => ({ ...(await actual<typeof import('@/kit/days')>()), todayInStudio: () => '2026-12-10' }))

// A stand-in database: every query is recorded as the chain of calls that built it, and each one awaited takes
// the next queued result (an empty list when none is queued).
const fake = vi.hoisted(() => ({
  connected: true,
  results: [] as unknown[],
  calls: [] as { chain: string[]; args: unknown[][] }[],
}))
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
  return {
    get db() {
      return fake.connected ? db : null
    },
  }
})

const admin = { id: 'u1', name: 'Dylan', email: 'd@example.com', role: 'admin' as const }
const CHECK = 'Check the marked fields.'
const TOO_MUCH = 'That is more than an order can hold.'

const NO_ADDRESS = { shipName: '', line1: '', line2: '', city: '', state: '', postalCode: '' }
const details = { id: 'o1', customerName: 'Sarah K.', customerEmail: '', customerPhone: '', delivery: 'shipping', channel: '', ...NO_ADDRESS }
// What the receipt's form opened with: the order's stored lines, shipping, tax, and whether it was paid
const openedLine = (id: string) => ({ id, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false })
const opened = { lines: [openedLine('i1'), openedLine('i2')], shippingCents: 0, taxCents: 0, paid: false }
const receipt = { id: 'o1', lines: [{ id: 'i1', variantId: null, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false }], removed: [] as string[], shippingCents: 0, taxCents: 0, opened }
const item = { id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false }

/** Every statement handed to the database, in order, as its text on one line and its values. */
const executed = () =>
  fake.calls
    .filter((c) => c.chain[0] === 'execute')
    .map((c) => new PgDialect().sqlToQuery(c.args[0][0] as SQL))
    .map((query) => ({ text: query.sql.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim(), params: query.params }))
/** How many transactions were run, and how many statements were handed over outside one (a read is not one). */
const transactions = () => fake.calls.filter((c) => c.chain[0] === 'batch').length
const LOCK = 'select id from orders where id = $1 for update'
// The reconcile every order write ends with: open build tasks that should not be there go, then each line to
// make that has none is claimed and its task made, both from the rows as they are
const REMOVE =
  'delete from tasks t using order_items it, orders o where o.id = $1 and it.order_id = o.id and t.id = it.task_id and t.completed_at is null and (it.from_stock or o.paid_day is null or o.cancelled_at is not null) returning t.id'
const MAKE =
  "with claimed as (update order_items it set task_id = gen_random_uuid()::text, updated_at = now() from orders o where o.id = $1 and it.order_id = o.id and o.paid_day is not null and o.cancelled_at is null and o.due_day is not null and it.task_id is null and not it.from_stock and it.state in ('to_build', 'building') returning it.task_id, case when it.quantity = 1 then 'Build ' || it.title else 'Build ' || it.quantity || ' × ' || it.title end as title, o.due_day, o.project_id), made as (insert into tasks (id, title, owner_id, due_day, project_id) select task_id, title, $2::varchar, due_day, project_id from claimed returning id) select count(*)::int as made from made"

// The guard a write that closed the order's Stripe session carries after the lock: the stored session must still
// be the one closed (else the transaction fails), then it is cleared and the order marked changed
const CHECK_SESSION = 'select 1 / (case when o.stripe_session_id is not distinct from $1::text then 1 else 0 end) as unchanged from orders o where o.id = $2'
const CLEAR_SESSION = 'update orders set stripe_session_id = null, updated_at = now() where id = $1'
/** The guard's two statements, checked, for the session `closed` on order `orderId`; hands back what follows them. */
function guardedBy<T>(statements: T[], orderId: string, closed: string | null): T[] {
  const [check, clear, ...rest] = statements
  expect(check).toEqual({ text: CHECK_SESSION, params: [closed, orderId] })
  expect(clear).toEqual({ text: CLEAR_SESSION, params: [orderId] })
  return rest
}

// STEP_RANK and lineStateFor as the statements write them, of a step expression
const RANK = (step: string) => `(case coalesce(${step}, 'placed') when 'placed' then 0 when 'in_production' then 1 when 'built' then 2 when 'shipped' then 3 when 'ready_for_pickup' then 3 else 4 end)`
const LINE_TARGET = (step: string) =>
  `(case ${RANK(step)} when 0 then case when it.from_stock then 'ready' else 'to_build' end when 1 then case when it.from_stock then 'ready' else 'building' end when 4 then 'delivered' else 'ready' end)`
// The days after a move: earlier steps keep theirs, later ones lose it, the step keeps its own or takes the studio's today
const DAYS_AFTER = (step: string) =>
  `(case when ${step} = 'placed' then '{}'::jsonb else (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(coalesce(o.step_days, '{}'::jsonb)) e where ${RANK('e.key')} < ${RANK(step)}) || jsonb_build_object(${step}, coalesce(o.step_days ->> ${step}, to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM-DD'))) end)`
// What ends a write that changes a line: while a paid order has not shipped, its lines decide the step (handed over once every line is delivered, else what its lines to make say)
const RANK_FOR = (step: string) => `(case when o.delivery = 'local_delivery' and ${RANK(step)} = 3 then 2 else ${RANK(step)} end)`
const FOLLOW = `update orders o set step = said.step, step_days = ${DAYS_AFTER('said.step')} from (select (case when bool_and(it.state = 'delivered') then (select case ord.delivery when 'pickup' then 'picked_up' else 'delivered' end from orders ord where ord.id = $1) when count(*) filter (where not it.from_stock) = 0 then null when bool_and(it.state in ('ready', 'delivered')) filter (where not it.from_stock) then 'built' when bool_or(it.state <> 'to_build') filter (where not it.from_stock) then 'in_production' else 'placed' end)::text as step from order_items it where it.order_id = $2 having count(*) > 0) said where o.id = $3 and o.paid_day is not null and o.cancelled_at is null and ${RANK_FOR('o.step')} <= 2 and said.step is not null and said.step <> coalesce(o.step, 'placed') returning o.step`

/**
 * The one transaction an order write is, checked whole: the order `orderId` locked, the guard for the Stripe
 * session it closed (none unless said; 'unguarded' for a write that closes none), the write, the reconcile (its
 * tasks owned by `owner`), then, for a write that changes a line (`followed`), the step following the lines, and
 * nothing else handed to the database. Hands back the write.
 */
function written(orderId = 'o1', owner: string | null = 'u-build', guard: { closed: string | null } | 'unguarded' = { closed: null }, followed = false) {
  expect(transactions()).toBe(1)
  const [lock, ...after] = executed()
  const [write, remove, make, ...more] = guard === 'unguarded' ? after : guardedBy(after, orderId, guard.closed)
  expect(more).toEqual(followed ? [{ text: FOLLOW, params: [orderId, orderId, orderId] }] : [])
  expect(lock).toEqual({ text: LOCK, params: [orderId] })
  expect(remove).toEqual({ text: REMOVE, params: [orderId] })
  expect(make).toEqual({ text: MAKE, params: [orderId, owner] })
  return write
}
/** Starts the next action's records afresh. */
function again() {
  fake.calls = []
  vi.mocked(revalidatePath).mockClear()
}

const line = (over: Partial<BuildItem> = {}): BuildItem => ({
  id: 'i1', title: 'Chuck', quantity: 1, fromStock: false, state: 'to_build', taskId: null, taskOpen: null, ...over,
})
const unpaid = (over: Partial<BuildOrder> = {}): BuildOrder => ({
  id: 'o1', projectId: 'p1', paidDay: null, dueDay: null, cancelled: false, stripePaidCents: null, refundedCents: null, items: [line()], ...over,
})
const paid = (over: Partial<BuildOrder> = {}): BuildOrder => unpaid({ paidDay: '2026-12-05', dueDay: '2027-01-04', ...over })
/** The row deleteOrder reads: unpaid, and Stripe holding nothing of it, unless said. */
const deletable = (over: Record<string, unknown> = {}) => ({ projectId: 'p1', paidDay: null, paymentPendingAt: null, stripePaymentWaiting: false, stripePaidCents: null, refundedCents: null, ...over })
/** What the order reads as, read after read (the last one from then on). */
function stored(...reads: (BuildOrder | null)[]) {
  const mock = vi.mocked(getBuildOrder).mockReset()
  for (const read of reads.slice(0, -1)) mock.mockResolvedValueOnce(read)
  mock.mockResolvedValue(reads[reads.length - 1])
}
/** A transaction's answer: the lock's, then each statement's rows. */
const answers = (...rows: Record<string, unknown>[][]) => [{ rows: [{ id: 'o1' }] }, ...rows.map((r) => ({ rows: r }))]
/** The answer of a transaction that carries the session's guard: the lock's, the guard's two, then each statement's rows. */
const closedAnswers = (...rows: Record<string, unknown>[][]) => [{ rows: [{ id: 'o1' }] }, { rows: [{ unchanged: 1 }] }, { rows: [] }, ...rows.map((r) => ({ rows: r }))]

beforeEach(() => {
  vi.mocked(revalidatePath).mockClear()
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
  stored(unpaid())
  vi.mocked(getLeadTimeDays).mockReset().mockResolvedValue(30)
  vi.mocked(orderHasShipment).mockReset().mockResolvedValue(false)
  vi.mocked(orderHasLabel).mockReset().mockResolvedValue(false)
  vi.mocked(getBuildOwnerId).mockReset().mockResolvedValue('u-build')
  vi.mocked(storedSessionOf).mockReset().mockResolvedValue({ sessionId: null })
  vi.mocked(payments).mockReset().mockReturnValue(null)
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and touches nothing, from every action, each guarding orders', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    createOrder({ customerName: 'Sarah K.' }),
    saveOrderDetails(details),
    saveOrderMoney({ id: 'o1', shippingCents: 0, taxCents: 0 }),
    saveOrderReceipt(receipt),
    addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100 }),
    updateOrderItem(item),
    removeOrderItem({ id: 'i1' }),
    deleteOrder({ id: 'o1' }),
    markOrderPaid({ id: 'o1', paidDay: '2026-12-05', paidVia: 'cash' }),
    markOrderUnpaid({ id: 'o1' }),
    setOrderDueDay({ id: 'o1', dueDay: '2027-01-04' }),
    cancelOrder({ id: 'o1' }),
    setItemState({ id: 'i1', state: 'ready' }),
    setOrderStep({ id: 'o1', step: 'built' }),
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
  expect(getBuildOrder).not.toHaveBeenCalled()
  for (const call of vi.mocked(requireSectionForAction).mock.calls) expect(call).toEqual(['orders'])
})

test('createOrder writes the project and the order in one transaction: manual, placed today, the name trimmed', async () => {
  const result = await createOrder({ customerName: '  Sarah K. ' })
  expect(result.ok).toBe(true)
  const id = result.ok ? result.data.id : ''
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  expect(transactions()).toBe(1)
  const [project, order, named, ...more] = executed()
  expect(more).toEqual([])
  const projectId = project.params[0]
  expect(project).toEqual({ text: "insert into projects (id, name) values ($1, '')", params: [projectId] })
  // The number is the database's: never written
  expect(order).toEqual({
    text: 'insert into orders (id, source, customer_name, customer_email, shipping_cents, placed_day, project_id, share_token, status_token) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    // its receipt link from the start: a new token each time (the bearer of its page on the website)
    params: [id, 'manual', 'Sarah K.', '', 0, '2026-12-10', projectId, null, expect.stringMatching(/^[A-Za-z0-9_-]{32}$/)],
  })
  expect(named).toEqual({
    // orderLabel in SQL: "Order #0023 · Sarah K.", the number at least four digits and never cut when it is longer
    text: "update projects set name = (select 'Order #' || lpad(o.number::text, greatest(4, length(o.number::text)), '0') || ' · ' || o.customer_name from orders o where o.id = $1) where id = $2",
    params: [id, projectId],
  })
  expect(revalidatePath).toHaveBeenCalled()
})

test.each([
  ['', 'Write a name.'],
  ['   ', 'Write a name.'],
  ['x'.repeat(201), 'Keep the name under 200 characters.'],
])('a customer name of %j is refused: %s', async (customerName, message) => {
  expect(await createOrder({ customerName })).toEqual({ ok: false, message: CHECK, fields: { customerName: message } })
  expect(await saveDetails({ ...details, customerName })).toEqual({ ok: false, message: CHECK, fields: { customerName: message } })
  expect(fake.calls).toEqual([])
})

test('a name of 200 characters is fine', async () => {
  expect((await createOrder({ customerName: 'x'.repeat(200) })).ok).toBe(true)
})

test.each([
  [{ customerEmail: 'not an email' }, 'customerEmail', 'Use an email address like name@example.com.'],
  [{ customerEmail: `${'x'.repeat(310)}@example.com` }, 'customerEmail', 'Keep the email under 320 characters.'],
  [{ delivery: 'courier' }, 'delivery', 'Pick shipping, local delivery or pickup.'],
  [{ customerPhone: 'x'.repeat(41) }, 'customerPhone', 'Keep the phone under 40 characters.'],
  [{ shipName: 'x'.repeat(101) }, 'shipName', 'Keep the name under 100 characters.'],
  [{ line1: 'x'.repeat(101) }, 'line1', 'Keep the street under 100 characters.'],
  [{ channel: 'x'.repeat(101) }, 'channel', 'Keep this under 100 characters.'],
])('details %j are refused on %s', async (change, field, message) => {
  expect(await saveDetails({ ...details, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

// What the details action reads first: the email and delivery as stored (the open session was made with them),
// and the address as stored (to tell one the form changed from one it sent back as it opened with it)
// The order's customer fields as the save reads them first; `shipToText` is `ship_to::text`, which the save holds the row to
const storedRow = (over: Record<string, unknown> = {}) => [
  { customerName: 'Sarah K.', customerEmail: '', customerPhone: null, delivery: 'shipping', channel: '', address: '', shipTo: null, shipToText: over.shipTo ? JSON.stringify(over.shipTo) : null, cancelledAt: null, ...over },
]
/** A details save's answers: the lock's, the check that the row is still as read, then each statement's rows. */
const detailAnswers = (...rows: Record<string, unknown>[][]) => answers([{ as_read: 1 }], ...rows)
// Stops the transaction (a division by zero, as the session's guard) when the customer fields are not what was read
const AS_READ =
  "select 1 / (case when (o.customer_name, o.customer_email, coalesce(o.customer_phone, ''), o.delivery::text, o.channel, o.address, o.ship_to::text, o.cancelled_at is not null) is not distinct from ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::boolean) then 1 else 0 end) as as_read from orders o where o.id = $9"
const storedDetails = storedRow()
/**
 * What the Customer form opened with, for a stored row: every field as the form shows it (the address as its
 * fields, addressFieldsOf, as the form itself works them out).
 */
const openedOf = (row: Record<string, unknown>) => ({
  customerName: String(row.customerName), customerEmail: String(row.customerEmail), customerPhone: String(row.customerPhone ?? ''), delivery: String(row.delivery), channel: String(row.channel ?? ''),
  ...addressFieldsOf(parseShipTo(row.shipTo), String(row.address ?? ''), String(row.customerName)),
})
/**
 * A Customer save as its form sends it: with what the form opened with, which is the stored row the test set up
 * (the first read) unless the test says otherwise. A save with no `opened` is never sent (its own test below).
 */
function saveDetails(input: Record<string, unknown>) {
  const [first] = fake.results
  const row = (Array.isArray(first) ? (first[0] as Record<string, unknown> | undefined) : undefined) ?? storedDetails[0]
  return saveOrderDetails({ opened: openedOf('customerName' in row ? row : storedDetails[0]), ...input })
}
const SAVE_DETAILS =
  "with saved as (update orders set customer_name = $1, customer_email = $2, customer_phone = nullif($3, ''), delivery = $4, channel = $5, updated_at = now() where id = $6 returning project_id, number, customer_name), named as (update projects set name = 'Order #' || lpad(saved.number::text, greatest(4, length(saved.number::text)), '0') || ' · ' || saved.customer_name, updated_at = now() from saved where projects.id = saved.project_id and projects.name is distinct from 'Order #' || lpad(saved.number::text, greatest(4, length(saved.number::text)), '0') || ' · ' || saved.customer_name returning projects.id) select project_id from saved"
// The shipping's own statement: the address as data and as text in one update, a paid order marked changed after payment
const CHANGE_ADDRESS =
  "update orders set ship_to = coalesce(ship_to, '{}'::jsonb) || jsonb_build_object('name', $1::text, 'address', $2::jsonb) || case when paid_day is not null then jsonb_build_object('changedAt', $3::text) else '{}'::jsonb end, address = $4, updated_at = now() where id = $5 and cancelled_at is null returning id"
const AUSTIN = { shipName: 'Sam Example', line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'tx', postalCode: '78701' }
const AUSTIN_DATA = { name: 'Sam Example', address: { line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
/** What a details save sent: behind the order's lock, the check that the row is still as it was read (`read`), the save, then the address when it changed. */
function detailsWritten(was: Record<string, unknown>[] = storedDetails) {
  const [row] = was
  const read = [row.customerName, row.customerEmail, row.customerPhone ?? '', row.delivery, row.channel, row.address, row.shipToText, row.cancelledAt !== null]
  expect(transactions()).toBe(1)
  const [lock, asRead, save, ...more] = executed()
  expect(lock).toEqual({ text: LOCK, params: ['o1'] })
  expect(asRead).toEqual({ text: AS_READ, params: [...read, 'o1'] })
  expect(save.text).toBe(SAVE_DETAILS)
  return { save, more }
}

test('details save behind the order\'s lock, in one statement that renames the project too; an empty email or phone is fine, and no address typed writes none', async () => {
  fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }])]
  expect(await saveDetails({ ...details, customerEmail: ' ', customerPhone: ' 512-555-0100 ', channel: 'Flea' })).toEqual({ ok: true, data: undefined })
  const { save, more } = detailsWritten()
  expect(save.params).toEqual(['Sarah K.', '', '512-555-0100', 'shipping', 'Flea', 'o1'])
  expect(more).toEqual([])
  expect(revalidatePath).toHaveBeenCalled()
})

test('an address typed is written as data and as text together, by the shipping\'s own statement, in the same transaction', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-10T20:00:00Z'), toFake: ['Date'] })
  try {
    fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }], [{ id: 'o1' }])]
    expect(await saveDetails({ ...details, ...AUSTIN })).toEqual({ ok: true, data: undefined })
    const { more } = detailsWritten()
    expect(more).toEqual([
      { text: CHANGE_ADDRESS, params: ['Sam Example', JSON.stringify(AUSTIN_DATA.address), '2026-12-10T20:00:00.000Z', '12 Invented Street\nApt 4\nAustin, TX 78701', 'o1'] },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('with no name typed for the address it goes to the customer; with no second line the data has none', async () => {
  fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }], [{ id: 'o1' }])]
  expect((await saveDetails({ ...details, ...AUSTIN, shipName: '', line2: '' })).ok).toBe(true)
  const [change] = detailsWritten().more
  expect(change.params[0]).toBe('Sarah K.')
  expect(change.params[1]).toBe(JSON.stringify({ line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }))
  expect(change.params[3]).toBe('12 Invented Street\nAustin, TX 78701')
})

test('an address sent back as the form opened with it is not written, nor checked: a stored one a label would refuse does not stop a change to the phone', async () => {
  // as data, with a state the label rules refuse
  const odd = { name: 'Sam Example', address: { line1: '12 Invented Street', city: 'Austin', state: 'Texas', postal_code: '78701' } }
  const oddRow = storedRow({ shipTo: odd, address: '12 Invented Street\nAustin, Texas 78701' })
  fake.results = [oddRow, detailAnswers([{ project_id: 'p1' }])]
  expect(await saveDetails({ ...details, customerPhone: '512-555-0100', shipName: 'Sam Example', line1: '12 Invented Street', line2: '', city: 'Austin', state: 'Texas', postalCode: '78701' })).toEqual({ ok: true, data: undefined })
  expect(detailsWritten(oddRow).more).toEqual([])
  // an older order's text the form read as an address: sent back untouched, it stays text
  again()
  const textRow = storedRow({ address: '12 Invented Street\nAustin, TX 78701' })
  fake.results = [textRow, detailAnswers([{ project_id: 'p1' }])]
  expect((await saveDetails({ ...details, shipName: 'Sarah K.', line1: '12 Invented Street', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })).ok).toBe(true)
  expect(detailsWritten(textRow).more).toEqual([])
  // one part changed: written
  again()
  const dataRow = storedRow({ shipTo: AUSTIN_DATA })
  fake.results = [dataRow, detailAnswers([{ project_id: 'p1' }], [{ id: 'o1' }])]
  expect((await saveDetails({ ...details, ...AUSTIN, state: 'TX', postalCode: '78702' })).ok).toBe(true)
  expect(detailsWritten(dataRow).more).toHaveLength(1)
})

test.each([
  [{ line1: '' }, { line1: 'Write the street.' }],
  [{ city: '' }, { city: 'Write the city.' }],
  [{ state: 'Texas' }, { state: 'Write the two-letter state.' }],
  [{ postalCode: '7870' }, { postalCode: 'Write a 5 digit ZIP.' }],
  [{ line1: '', city: '', state: '' }, { line1: 'Write the street.', city: 'Write the city.', state: 'Write the two-letter state.' }],
])('a changed address must be whole: %j is refused on its own fields, and nothing is written', async (change, fields) => {
  fake.results = [storedDetails]
  expect(await saveDetails({ ...details, ...AUSTIN, ...change })).toEqual({ ok: false, message: CHECK, fields })
  expect(transactions() + executed().length).toBe(0)
})

test('a name to ship to, typed with no address typed or stored, is refused on its field and nothing is written; with a stored address, or the customer\'s own name, it is fine', async () => {
  fake.results = [storedDetails]
  expect(await saveDetails({ ...details, shipName: 'Front desk' })).toEqual({ ok: false, message: CHECK, fields: { shipName: 'Add the street, city, state and ZIP.' } })
  expect(transactions() + executed().length).toBe(0)
  // the name follows the customer's: nothing typed for the address at all
  fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }])]
  expect((await saveDetails({ ...details, customerName: 'Sarah King', shipName: 'Sarah King' })).ok).toBe(true)
  // a pickup has no address, so no name is asked about
  again()
  const pickup = storedRow({ delivery: 'pickup' })
  fake.results = [pickup, detailAnswers([{ project_id: 'p1' }])]
  expect((await saveDetails({ ...details, delivery: 'pickup', shipName: 'Front desk' })).ok).toBe(true)
  // an order with an address: the name alone changed is a changed address, written with it
  again()
  const dataRow = storedRow({ shipTo: AUSTIN_DATA })
  fake.results = [dataRow, detailAnswers([{ project_id: 'p1' }], [{ id: 'o1' }])]
  expect((await saveDetails({ ...details, ...AUSTIN, state: 'TX', shipName: 'Front desk' })).ok).toBe(true)
  expect(detailsWritten(dataRow).more[0].params[0]).toBe('Front desk')
})

test('a pickup has no address: whatever the form still holds of one is left out', async () => {
  const pickup = storedRow({ delivery: 'pickup' })
  fake.results = [pickup, detailAnswers([{ project_id: 'p1' }])]
  expect((await saveDetails({ ...details, delivery: 'pickup', ...AUSTIN, state: 'nowhere' })).ok).toBe(true)
  expect(detailsWritten(pickup).more).toEqual([])
})

test('a cancelled order keeps its address: a changed one is refused before anything is written; the rest still saves', async () => {
  const cancelled = storedRow({ cancelledAt: new Date('2026-12-09T18:00:00Z') })
  fake.results = [cancelled]
  expect(await saveDetails({ ...details, ...AUSTIN })).toEqual({ ok: false, message: 'This order is cancelled.' })
  expect(transactions() + executed().length).toBe(0)
  expect(revalidatePath).toHaveBeenCalled()
  fake.results = [cancelled, detailAnswers([{ project_id: 'p1' }])]
  expect((await saveDetails({ ...details, channel: 'Flea' })).ok).toBe(true)
})

// What the Customer form opened with, for the stored row of storedDetails: every field as the form showed it
const OPENED = { customerName: 'Sarah K.', customerEmail: '', customerPhone: '', delivery: 'shipping', channel: '', shipName: 'Sarah K.', line1: '', line2: '', city: '', state: '', postalCode: '' }

test('a Customer save that does not say what its form opened with, or says only part of it, is never sent: nothing is read or written', async () => {
  fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }])]
  expect(await saveOrderDetails({ ...details, channel: 'Flea' })).toMatchObject({ ok: false, message: CHECK })
  const part: Record<string, string> = { ...OPENED }
  delete part.postalCode
  expect(await saveOrderDetails({ ...details, channel: 'Flea', opened: part })).toMatchObject({ ok: false, message: CHECK })
  expect(fake.calls).toEqual([])
})

test('the form says what it opened with, and a save over an order that still reads so goes ahead', async () => {
  fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }])]
  expect(await saveDetails({ ...details, channel: 'Flea', opened: OPENED })).toEqual({ ok: true, data: undefined })
  detailsWritten()
  // a stored address the form showed as its fields is the same order
  again()
  const row = storedRow({ shipTo: AUSTIN_DATA, customerPhone: '512-555-0100', channel: 'Website' })
  fake.results = [row, detailAnswers([{ project_id: 'p1' }])]
  const opened = { ...OPENED, customerPhone: '512-555-0100', channel: 'Website', shipName: 'Sam Example', line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701' }
  expect((await saveDetails({ ...details, customerPhone: '512-555-0100', channel: 'Website', ...AUSTIN, state: 'TX', opened })).ok).toBe(true)
  expect(detailsWritten(row).more).toEqual([])
})

test.each([
  ['the name, in another tab', { customerName: 'Sarah King' }],
  ['the email', { customerEmail: 'sarah@example.com' }],
  ['the phone', { customerPhone: '512-555-0100' }],
  ['the delivery', { delivery: 'pickup' }],
  ['the channel', { channel: 'Website' }],
  ['the address, in another tab', { shipTo: AUSTIN_DATA, address: '12 Invented Street\nApt 4\nAustin, TX 78701' }],
  ['an old order\'s address text', { address: '12 Invented Street\nAustin, TX 78701' }],
])('saved over an order that changed while the form was open (%s): refused with the words, before Stripe is asked anything, and nothing is written', async (_, change) => {
  vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: 'cs_open' })
  fake.results = [storedRow(change)]
  // the form changes only the phone, and would put every other field back as it opened with it
  expect(await saveDetails({ ...details, customerPhone: '512-555-0199', opened: OPENED })).toEqual({ ok: false, message: 'This order changed. Close this and open it again.' })
  expect(transactions() + executed().length).toBe(0)
  expect(storedSessionOf).not.toHaveBeenCalled()
  expect(revalidatePath).toHaveBeenCalled()
})

test('the row changed between the read and the write (the check inside the transaction stopped it): it says the order changed, and nothing is written', async () => {
  fake.results = [storedDetails, Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }))]
  ;(fake.results[1] as Promise<unknown>).catch(() => {})
  expect(await saveDetails({ ...details, channel: 'Flea', opened: OPENED })).toEqual({ ok: false, message: 'This order changed. Try again.' })
  // any other failure is not swallowed as that
  fake.results = [storedDetails, Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('boom'), { code: '08006' }) }))]
  ;(fake.results[1] as Promise<unknown>).catch(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await saveDetails({ ...details, channel: 'Flea', opened: OPENED })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

test('details for an order that is gone say so, read first or gone by the write', async () => {
  fake.results = [[]]
  expect(await saveDetails(details)).toEqual({ ok: false, message: 'That order is gone.' })
  expect(transactions() + executed().length).toBe(0)
  fake.results = [storedDetails, detailAnswers([])]
  expect(await saveDetails(details)).toEqual({ ok: false, message: 'That order is gone.' })
})

test.each([
  [{ shippingCents: -1 }, 'shippingCents', 'Enter an amount of zero or more.'],
  [{ taxCents: 1.5 }, 'taxCents', 'Enter an amount in cents.'],
  [{ shippingCents: null }, 'shippingCents', 'Enter an amount.'],
  [{ taxCents: 1_000_000_000 }, 'taxCents', TOO_MUCH],
])('money %j is refused on %s', async (change, field, message) => {
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 0, taxCents: 0, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

test('money whose total would pass the most an order holds is refused; the check is in the write', async () => {
  fake.results = [closedAnswers([]), [{ id: 'o1' }]]
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 999_999_999, taxCents: 0 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [closedAnswers([]), []]
  expect(await saveOrderMoney({ id: 'gone', shippingCents: 0, taxCents: 0 })).toEqual({ ok: false, message: 'That order is gone.' })
})

test('money saves behind the order\'s lock, as every order write does: one transaction, the lock first, then the update that checks the total', async () => {
  fake.results = [closedAnswers([{ id: 'o1' }])]
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 4_000, taxCents: 350 })).toEqual({ ok: true, data: undefined })
  // A line added by another call waits for this lock or is seen by this update: the sum it checks is never stale
  expect(transactions()).toBe(1)
  const [lock, ...after] = executed()
  const [update, ...more] = guardedBy(after, 'o1', null)
  expect(more).toEqual([])
  expect(lock).toEqual({ text: LOCK, params: ['o1'] })
  expect(update.text).toBe(
    'update orders o set shipping_cents = $1, tax_cents = $2, updated_at = now() where o.id = $3 and $4::bigint + $5::bigint + (select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id) <= $6 returning o.id',
  )
  expect(update.params).toEqual([4_000, 350, 'o1', 4_000, 350, 999_999_999])
  // Only these statements, and all inside the batch
  expect(fake.calls.filter((c) => c.chain[0] !== 'execute' && c.chain[0] !== 'batch')).toEqual([])
  expect(revalidatePath).toHaveBeenCalled()
})

test.each([
  [{ title: ' ' }, 'title', 'Write the item.'],
  [{ title: 'x'.repeat(501) }, 'title', 'Keep the item under 500 characters.'],
  [{ unitCents: -100 }, 'unitCents', 'Enter a price of zero or more.'],
  [{ unitCents: null }, 'unitCents', 'Enter a price.'],
  [{ unitCents: 1.5 }, 'unitCents', 'Enter a price in cents.'],
  [{ unitCents: 1_000_000_000 }, 'unitCents', TOO_MUCH],
])('a new line %j is refused on %s', async (change, field, message) => {
  expect(await addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

test('a typed item may be 500 characters, room for a picked title of 405 (200, two values of 100, and the joins) to be edited', async () => {
  fake.results = [closedAnswers([{ id: 'new' }])]
  const added = await addOrderItem({ orderId: 'o1', title: 'x'.repeat(500), unitCents: 100 })
  expect(added.ok).toBe(true)
})

test('a new line goes last, in one statement that checks the total; too much or gone says so', async () => {
  fake.results = [closedAnswers([{ id: 'new' }])]
  const added = await addOrderItem({ orderId: 'o1', title: ' Chuck ', unitCents: 45_000 })
  expect(added.ok && added.data.id).toMatch(/^[0-9a-f-]{36}$/)
  const insert = written('o1', 'u-build', { closed: null }, true)
  expect(insert.text).toMatch(/^insert into order_items \(id, order_id, position, title, unit_cents\) select /)
  expect(insert.text).toContain('<= $')
  // nothing is read first: the order is whatever the transaction finds
  expect(getBuildOrder).not.toHaveBeenCalled()
  // too much: the insert took no row, and the order is still there
  fake.results = [closedAnswers([]), [{ id: 'o1' }]]
  expect(await addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 999_999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [closedAnswers([]), []]
  expect(await addOrderItem({ orderId: 'gone', title: 'Chuck', unitCents: 1 })).toEqual({ ok: false, message: 'That order is gone.' })
})

describe('a line picked from the products', () => {
  test('one statement in the order write: copied from the variant and its product as they are now, both pointers from the one variant row', async () => {
    fake.results = [closedAnswers([{ id: 'new' }])]
    const added = await addOrderItem({ orderId: 'o1', variantId: 'v1' })
    expect(added.ok && added.data.id).toMatch(/^[0-9a-f-]{36}$/)
    const insert = written('o1', 'u-build', { closed: null }, true)
    expect(insert.text).toBe(
      "insert into order_items (id, order_id, position, title, collection, unit_cents, product_id, variant_id) select $1, o.id, (select coalesce(max(i.position), -1) + 1 from order_items i where i.order_id = o.id), (p.title || coalesce(', ' || (select string_agg(e.value, ' / ' order by e.n) from jsonb_array_elements_text(v.option_values) with ordinality as e(value, n)), '')), coalesce(c.title, ''), v.price_cents, v.product_id, v.id from orders o, catalog_variants v join catalog_products p on p.id = v.product_id left join catalog_collections c on c.id = p.collection_id where o.id = $2 and v.id = $3 and o.shipping_cents::bigint + o.tax_cents + (select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id) + v.price_cents::bigint <= $4 for key share of p, v returning id",
    )
    expect(insert.params).toEqual([added.ok && added.data.id, 'o1', 'v1', 999_999_999])
    // nothing is read first: the variant and the order are whatever the transaction finds
    expect(getBuildOrder).not.toHaveBeenCalled()
    expect(fake.calls.filter((c) => c.chain[0] === 'select')).toEqual([])
  })

  test('nothing added says why: the order gone, the product gone, or too much', async () => {
    fake.results = [closedAnswers([]), []]
    expect(await addOrderItem({ orderId: 'gone', variantId: 'v1' })).toEqual({ ok: false, message: 'That order is gone.' })
    fake.results = [closedAnswers([]), [{ id: 'o1' }], []]
    expect(await addOrderItem({ orderId: 'o1', variantId: 'gone' })).toEqual({ ok: false, message: 'That product is gone.' })
    fake.results = [closedAnswers([]), [{ id: 'o1' }], [{ id: 'v1' }]]
    expect(await addOrderItem({ orderId: 'o1', variantId: 'v1' })).toEqual({ ok: false, message: TOO_MUCH })
  })

  test.each([
    [{ variantId: '' }, 'variantId'],
    [{ variantId: 7 }, 'variantId'],
    [{ variantId: 'x'.repeat(256) }, 'variantId'],
    [{ orderId: '' }, 'orderId'],
  ])('%j is refused on %s, and nothing is read or written', async (change, field) => {
    const result = await addOrderItem({ orderId: 'o1', variantId: 'v1', ...change })
    expect(result.ok).toBe(false)
    expect(!result.ok && Object.keys(result.fields ?? {})).toEqual([field])
    expect(fake.calls).toEqual([])
  })

  test('a typed title and price beside a variant are not used: the line is the variant\'s', async () => {
    fake.results = [closedAnswers([{ id: 'new' }])]
    expect((await addOrderItem({ orderId: 'o1', variantId: 'v1', title: 'Free', unitCents: 0 })).ok).toBe(true)
    const insert = written('o1', 'u-build', { closed: null }, true)
    expect(insert.params).not.toContain('Free')
    expect(insert.text).toContain('v.price_cents, v.product_id, v.id')
  })
})

test.each([
  [{ quantity: 0 }, 'quantity', 'Use a whole number from 1 to 999.'],
  [{ quantity: 1000 }, 'quantity', 'Use a whole number from 1 to 999.'],
  [{ quantity: 2.5 }, 'quantity', 'Use a whole number from 1 to 999.'],
  [{ collection: 'x'.repeat(101) }, 'collection', 'Keep the collection under 100 characters.'],
  [{ title: '' }, 'title', 'Write the item.'],
  [{ fromStock: 'yes' }, 'fromStock', 'Say whether it is from stock.'],
])('a line changed to %j is refused on %s', async (change, field, message) => {
  expect(await updateOrderItem({ ...item, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

test('a changed line that would pass the most an order holds is refused; one gone says so', async () => {
  fake.results = [closedAnswers([]), [{ id: 'i1' }]]
  expect(await updateOrderItem({ ...item, quantity: 999, unitCents: 999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [closedAnswers([]), []]
  expect(await updateOrderItem(item)).toEqual({ ok: false, message: 'That item is gone.' })
  stored(null)
  fake.calls = []
  expect(await updateOrderItem(item)).toEqual({ ok: false, message: 'That item is gone.' })
  expect(fake.calls).toEqual([])
})

test('removing a line already gone is ok: the person wanted it gone, and it is', async () => {
  stored(null)
  expect(await removeOrderItem({ id: 'gone' })).toEqual({ ok: true, data: undefined })
  expect(fake.calls).toEqual([])
})

test('a paid order cannot be deleted, and nothing is written', async () => {
  fake.results = [[deletable({ paidDay: '2026-12-01' })]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'A paid order cannot be deleted. Cancel it instead.' })
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['select'])
})

test('an unpaid order is deleted with its project in one transaction, behind its lock and the session\'s guard', async () => {
  fake.results = [[deletable()], closedAnswers([{ id: 'o1' }], [])]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
  expect(transactions()).toBe(1)
  const [lock, ...after] = executed()
  expect(lock).toEqual({ text: LOCK, params: ['o1'] })
  expect(guardedBy(after, 'o1', null)).toEqual([
    {
      text: 'delete from orders where id = $1 and paid_day is null and payment_pending_at is null and not (stripe_payment_intent_id is not null and stripe_paid_cents is null) and coalesce(stripe_paid_cents, 0) <= coalesce(refunded_cents, 0) and not exists (select 1 from shipments s where s.order_id = orders.id) returning id',
      params: ['o1'],
    },
    { text: 'delete from projects where id = $1 and not exists (select 1 from orders o where o.project_id = $2)', params: ['p1', 'p1'] },
  ])
})

test('an order paid while it was being deleted is kept, and says so', async () => {
  fake.results = [[deletable()], closedAnswers([], []), [deletable({ paidDay: '2026-12-10' })]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'A paid order cannot be deleted. Cancel it instead.' })
})

test.each([
  ['a bank payment clearing', deletable({ paymentPendingAt: new Date('2026-12-09T15:00:00Z') })],
  ['a bank payment no longer waited for, that has taken nothing yet', deletable({ stripePaymentWaiting: true })],
  ['Stripe money not refunded', deletable({ stripePaidCents: 125_000 })],
  ['Stripe money part refunded', deletable({ stripePaidCents: 125_000, refundedCents: 25_000 })],
])('an order Stripe holds a payment for (%s) is not deleted, and nothing is written', async (_, row) => {
  fake.results = [[row]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'Stripe holds a payment for this order. Cancel it instead.' })
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['select'])
  expect(revalidatePath).toHaveBeenCalledTimes(1)
})

test('an order whose Stripe payment was refunded in full is deleted', async () => {
  fake.results = [[deletable({ stripePaidCents: 125_000, refundedCents: 125_000 })], closedAnswers([{ id: 'o1' }], [])]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
})

test('a bank payment started while it was being deleted: kept, and says so', async () => {
  fake.results = [[deletable()], closedAnswers([], []), [deletable({ paymentPendingAt: new Date('2026-12-10T15:00:00Z') })]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'Stripe holds a payment for this order. Cancel it instead.' })
})

test('an order with a shipping record is not deleted: refused before its Stripe session is touched, and nothing is written', async () => {
  vi.mocked(orderHasShipment).mockResolvedValue(true)
  fake.results = [[deletable()]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'This order has a shipping record. Cancel it instead.' })
  expect(orderHasShipment).toHaveBeenCalledWith('o1')
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['select'])
})

test('a label bought while the order was being deleted: the delete itself refuses, and it says why', async () => {
  vi.mocked(orderHasShipment).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  fake.results = [[deletable()], closedAnswers([], []), [deletable()]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'This order has a shipping record. Cancel it instead.' })
})

test('deleting an order that is gone says so', async () => {
  fake.results = [[]]
  expect(await deleteOrder({ id: 'gone' })).toEqual({ ok: false, message: 'That order is gone.' })
})

test('with no database an action fails without throwing', async () => {
  fake.connected = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await createOrder({ customerName: 'Sarah K.' })).toEqual({ ok: false, message: 'That did not save. Try again.' })
})

// Paying by hand: the due day and the build tasks. Every write is one transaction: the lock, the action's own
// guarded statement, the reconcile. Nothing read before it decides what it writes

const pay = { id: 'o1', paidDay: '2026-12-05', paidVia: 'transfer' }
const SAVE_FAILED = 'That did not save. Try again.'

describe('markOrderPaid', () => {
  test('one transaction: the order paid only while not paid, due a lead time later, a line from stock ready only on the order this paid; then the reconcile, then the step follows the lines', async () => {
    fake.results = [closedAnswers([{ paid: 1 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: true, data: undefined })
    const statement = written('o1', 'u-build', { closed: null }, true)
    expect(statement.text).toBe(
      // A line from stock becomes ready, as before; and an order moved past placed while it was not paid has every line take the state its step means
      `with paid as (update orders o set paid_day = $1, paid_via = $2, due_day = $3, payment_pending_at = null, updated_at = now() where o.id = $4 and o.paid_day is null and o.cancelled_at is null and exists (select 1 from order_items i where i.order_id = o.id) returning o.id, o.step::text as step), stocked as (update order_items it set state = ${LINE_TARGET('paid.step')}, updated_at = now() from paid where it.order_id = paid.id and it.state <> ${LINE_TARGET('paid.step')} and (${RANK('paid.step')} > 0 or (it.from_stock and it.state in ('to_build', 'building'))) returning it.id) select count(*)::int as paid from paid`,
    )
    expect(statement.params).toEqual(['2026-12-05', 'transfer', '2027-01-04', 'o1'])
    expect(revalidatePath).toHaveBeenCalled()
    // paid by this call: nothing is read again, so nothing after the commit can turn the answer into a failure
    expect(getBuildOrder).toHaveBeenCalledTimes(1)
  })

  test('nothing read beforehand decides what is written: whatever the lines read as, the transaction is the same', async () => {
    const sent: unknown[] = []
    for (const items of [[line()], [line({ fromStock: true }), line({ id: 'i2', title: 'Mateo chair', quantity: 4, state: 'building' }), line({ id: 'i3', state: 'delivered' })]]) {
      stored(unpaid({ items }))
      again()
      fake.results = [closedAnswers([{ paid: 1 }])]
      expect((await markOrderPaid(pay)).ok).toBe(true)
      written('o1', 'u-build', { closed: null }, true)
      sent.push(executed())
    }
    expect(sent[1]).toEqual(sent[0])
  })

  test('the due day follows the lead time setting, across a month end', async () => {
    vi.mocked(getLeadTimeDays).mockResolvedValue(45)
    fake.results = [closedAnswers([{ paid: 1 }])]
    expect((await markOrderPaid({ ...pay, paidDay: '2026-01-31' })).ok).toBe(true)
    expect(written('o1', 'u-build', { closed: null }, true).params.slice(0, 3)).toEqual(['2026-01-31', 'transfer', '2026-03-17'])
  })

  test('build tasks go to nobody when nobody is picked', async () => {
    vi.mocked(getBuildOwnerId).mockResolvedValue(null)
    fake.results = [closedAnswers([{ paid: 1 }])]
    expect((await markOrderPaid(pay)).ok).toBe(true)
    written('o1', null, { closed: null }, true)
  })

  test.each([
    ['an order that is gone', null, 'That order is gone.'],
    ['a cancelled order', unpaid({ cancelled: true }), 'This order is cancelled.'],
    ['an order already paid', paid(), 'This order is already paid.'],
    ['an order with no lines', unpaid({ items: [] }), 'Add an item first.'],
  ])('%s is refused, and nothing is written', async (_, order, message) => {
    stored(order)
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message })
    expect(fake.calls).toEqual([])
  })

  test.each([
    [{ paidDay: '2026-12-11' }, 'paidDay', 'Pick today or a day before it.'],
    [{ paidDay: '2026-02-30' }, 'paidDay', 'Pick a real day.'],
    [{ paidDay: null }, 'paidDay', 'Pick a day.'],
    [{ paidVia: 'stripe' }, 'paidVia', 'Pick how it was paid.'],
    [{ paidVia: null }, 'paidVia', 'Pick how it was paid.'],
  ])('%j is refused on %s before anything is read', async (change, field, message) => {
    expect(await markOrderPaid({ ...pay, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
    expect(getBuildOrder).not.toHaveBeenCalled()
    expect(fake.calls).toEqual([])
  })

  test('today is fine', async () => {
    fake.results = [closedAnswers([{ paid: 1 }])]
    expect((await markOrderPaid({ ...pay, paidDay: '2026-12-10' })).ok).toBe(true)
  })

  test('paid by another call in the meantime: this one paid nothing and says the order is already paid, and the page is refreshed to show it', async () => {
    stored(unpaid(), paid({ items: [line({ taskId: 't1', taskOpen: true })] }))
    fake.results = [closedAnswers([{ paid: 0 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message: 'This order is already paid.' })
    written('o1', 'u-build', { closed: null }, true)
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('its last line removed in the meantime: nothing is paid, and it says to add an item', async () => {
    stored(unpaid(), unpaid({ items: [] }))
    fake.results = [closedAnswers([{ paid: 0 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message: 'Add an item first.' })
  })
})

describe('markOrderUnpaid', () => {
  test('clears the paid day, how and the due day while nothing has started (checked in the write); the reconcile takes the open build tasks', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true }), line({ id: 'i2', fromStock: true, state: 'ready' })] }))
    fake.results = [answers([{ id: 'o1' }])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    const update = written('o1', 'u-build', 'unguarded')
    expect(update.text).toBe(
      "update orders o set paid_day = null, paid_via = null, due_day = null, updated_at = now() where o.id = $1 and o.paid_day is not null and o.cancelled_at is null and coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0) and not exists (select 1 from shipments s where s.order_id = o.id) and not exists (select 1 from order_items it left join tasks t on t.id = it.task_id where it.order_id = o.id and (not (it.state = 'to_build' or (it.from_stock and it.state = 'ready')) or t.completed_at is not null)) returning o.id",
    )
    expect(update.params).toEqual(['o1'])
  })

  test.each([
    ['a line being built', line({ state: 'building', taskId: 't1', taskOpen: true })],
    ['a finished build task', line({ state: 'to_build', taskId: 't1', taskOpen: false })],
    ['a line ready', line({ state: 'ready' })],
    ['a line delivered', line({ state: 'delivered' })],
  ])('%s: work has started, so it is refused and nothing is written', async (_, started) => {
    stored(paid({ items: [line({ id: 'i0' }), started] }))
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'Work has started. Cancel the order instead.' })
    expect(fake.calls).toEqual([])
  })

  test.each([
    ['all of it', { stripePaidCents: 125_000, refundedCents: null }],
    ['part of it refunded', { stripePaidCents: 125_000, refundedCents: 25_000 }],
  ])('Stripe holds the payment (%s): refused in its own words, nothing written', async (_, money) => {
    stored(paid(money))
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'Stripe took this payment. Refund it in Stripe first.' })
    expect(fake.calls).toEqual([])
  })

  test('a Stripe payment refunded in full: allowed, and the write carries the same rule', async () => {
    stored(paid({ stripePaidCents: 125_000, refundedCents: 125_000 }))
    fake.results = [answers([{ id: 'o1' }])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(written('o1', 'u-build', 'unguarded').text).toContain('and coalesce(o.stripe_paid_cents, 0) <= coalesce(o.refunded_cents, 0)')
  })

  test('Stripe took a payment in the meantime: the write took nothing, and it says so', async () => {
    stored(paid(), paid({ stripePaidCents: 125_000 }))
    fake.results = [answers([])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'Stripe took this payment. Refund it in Stripe first.' })
  })

  test('work started in the meantime: the write took nothing, and it says so', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true })] }), paid({ items: [line({ taskId: 't1', taskOpen: false })] }))
    fake.results = [answers([])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'Work has started. Cancel the order instead.' })
  })

  test('an order with a shipping record is not marked not paid (it could then be deleted, and the record with it): refused, nothing written', async () => {
    vi.mocked(orderHasShipment).mockResolvedValue(true)
    stored(paid())
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'This order has a shipping record. Cancel it instead.' })
    expect(orderHasShipment).toHaveBeenCalledWith('o1')
    expect(fake.calls).toEqual([])
  })

  test('a label bought in the meantime: the write took nothing, and it says why', async () => {
    vi.mocked(orderHasShipment).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    stored(paid(), paid())
    fake.results = [answers([])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'This order has a shipping record. Cancel it instead.' })
  })

  test('gone and cancelled say so; one not paid is already what was asked', async () => {
    stored(null)
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'That order is gone.' })
    stored(paid({ cancelled: true }))
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'This order is cancelled.' })
    stored(unpaid())
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(fake.calls).toEqual([])
  })
})

describe('setOrderDueDay', () => {
  test('sets the day on a paid order, never before its paid day, and moves its open build tasks, in one statement; finished ones keep theirs', async () => {
    stored(paid())
    fake.results = [answers([{ saved: 1 }])]
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2027-02-01' })).toEqual({ ok: true, data: undefined })
    const statement = written('o1', 'u-build', 'unguarded')
    expect(statement.text).toBe(
      'with due as (update orders set due_day = $1, updated_at = now() where id = $2 and paid_day is not null and cancelled_at is null and paid_day <= $3::date returning id), moved as (update tasks t set due_day = $4, updated_at = now() from order_items it, due where it.order_id = due.id and t.id = it.task_id and t.completed_at is null returning t.id) select count(*)::int as saved from due',
    )
    expect(statement.params).toEqual(['2027-02-01', 'o1', '2027-02-01', '2027-02-01'])
  })

  test('a day before the day it was paid is refused on the field, and nothing is written; the paid day itself is fine', async () => {
    stored(paid())
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2026-12-04' })).toEqual({
      ok: false,
      message: CHECK,
      fields: { dueDay: 'The due day cannot be before the day it was paid.' },
    })
    expect(fake.calls).toEqual([])
    fake.results = [answers([{ saved: 1 }])]
    expect((await setOrderDueDay({ id: 'o1', dueDay: '2026-12-05' })).ok).toBe(true)
  })

  test.each([
    ['an order not paid', unpaid(), 'This order is not paid yet.'],
    ['a cancelled order', paid({ cancelled: true }), 'This order is cancelled.'],
    ['an order that is gone', null, 'That order is gone.'],
  ])('%s is refused, and nothing is written; become so in the meantime, the write takes nothing and it says why', async (_, order, message) => {
    stored(order)
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2027-02-01' })).toEqual({ ok: false, message })
    expect(fake.calls).toEqual([])
    stored(paid(), order)
    fake.results = [answers([{ saved: 0 }])]
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2027-02-01' })).toEqual({ ok: false, message })
  })

  test('paid again on a later day in the meantime: the write itself refuses a due day before it', async () => {
    stored(paid(), paid({ paidDay: '2026-12-09' }))
    fake.results = [answers([{ saved: 0 }])]
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2026-12-06' })).toEqual({
      ok: false,
      message: CHECK,
      fields: { dueDay: 'The due day cannot be before the day it was paid.' },
    })
  })

  test.each([['2027-02-30'], [null], ['next week']])('%j is not a day: refused, and nothing is written', async (dueDay) => {
    const result = await setOrderDueDay({ id: 'o1', dueDay })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.fields?.dueDay).toBeTruthy()
    expect(fake.calls).toEqual([])
  })
})

describe('cancelOrder', () => {
  test('sets cancelled, once; the reconcile takes the open build tasks in the same transaction', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true }), line({ id: 'i2', taskId: 't2', taskOpen: false, state: 'ready' })] }))
    fake.results = [closedAnswers([{ id: 'o1' }])]
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(written()).toEqual({ text: 'update orders set cancelled_at = now(), updated_at = now() where id = $1 and cancelled_at is null returning id', params: ['o1'] })
  })

  // The final review's M4: cancelling never refuses for a shipment (unpay and delete do), and the label stays live at Shippo
  test('an order with a live label, or one being bought, is still cancelled in the same write, and the answer says to void the label', async () => {
    vi.mocked(orderHasLabel).mockResolvedValue(true)
    stored(paid())
    fake.results = [closedAnswers([{ id: 'o1' }])]
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: true, data: { note: 'This order has a label. Void it if it will not ship.' } })
    expect(written()).toEqual({ text: 'update orders set cancelled_at = now(), updated_at = now() where id = $1 and cancelled_at is null returning id', params: ['o1'] })
    expect(orderHasLabel).toHaveBeenCalledWith('o1')
  })

  test('the label is asked about only once the order is cancelled, and a read that fails then changes nothing: the order is cancelled, the answer is ok', async () => {
    vi.mocked(orderHasLabel).mockRejectedValue(new Error('select … from shipments failed'))
    stored(paid())
    fake.results = [closedAnswers([{ id: 'o1' }])]
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    written()
    // refused before the write: nothing is asked
    again()
    vi.mocked(orderHasLabel).mockReset().mockResolvedValue(true)
    stored(null)
    expect((await cancelOrder({ id: 'o1' })).ok).toBe(false)
    expect(orderHasLabel).not.toHaveBeenCalled()
  })

  test('an unpaid order can be cancelled too; one already cancelled is ok and writes nothing; one gone says so', async () => {
    fake.results = [closedAnswers([{ id: 'o1' }])]
    expect((await cancelOrder({ id: 'o1' })).ok).toBe(true)
    written()
    again()
    stored(paid({ cancelled: true }))
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(fake.calls).toEqual([])
    stored(null)
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: false, message: 'That order is gone.' })
  })
})

describe('lines', () => {
  test('a line added, saved or removed is the same transaction whatever the order read as: paid, not paid or cancelled, the reconcile decides from the rows', async () => {
    const sent: unknown[][] = []
    for (const order of [unpaid(), paid({ items: [line({ taskId: 't1', taskOpen: true }), line({ id: 'i2' })] }), paid({ cancelled: true, items: [line(), line({ id: 'i2' })] })]) {
      stored(order)
      const batches: unknown[] = []
      for (const act of [() => updateOrderItem({ ...item, quantity: 4, fromStock: true }), () => removeOrderItem({ id: 'i1' })]) {
        again()
        fake.results = [closedAnswers([{ id: 'i1', gone: 1 }])]
        expect((await act()).ok).toBe(true)
        written('o1', 'u-build', { closed: null }, true)
        batches.push(executed())
      }
      sent.push(batches)
    }
    expect(sent[1]).toEqual(sent[0])
    expect(sent[2]).toEqual(sent[0])
  })

  test('a saved line: its state follows From stock from the stored row, and its open build task is retitled in the same statement when the stored title or quantity differs', async () => {
    fake.results = [closedAnswers([{ id: 'i1' }])]
    expect((await updateOrderItem({ ...item, quantity: 4, fromStock: true })).ok).toBe(true)
    const save = written('o1', 'u-build', { closed: null }, true)
    expect(save.text).toMatch(/^with before as \(select b\.title, b\.quantity from order_items b where b\.id = \$1\), saved as \(update order_items it set title = \$2, collection = \$3, quantity = \$4, unit_cents = \$5, from_stock = \$6, state = case /)
    // on makes a line to build or building ready; off makes a ready line to build unless its task is finished
    expect(save.text).toContain(
      "state = case when $7::boolean and not it.from_stock and it.state in ('to_build', 'building') then 'ready' when not $8::boolean and it.from_stock and it.state = 'ready' and not exists (select 1 from tasks t where t.id = it.task_id and t.completed_at is not null) then 'to_build' else it.state end",
    )
    // the retitle reads what was stored (before) and what was saved: nothing the action read
    expect(save.text).toContain(
      "returning it.id, it.task_id, it.title, it.quantity), retitled as (update tasks t set title = case when saved.quantity = 1 then 'Build ' || saved.title else 'Build ' || saved.quantity || ' × ' || saved.title end, updated_at = now() from saved, before where t.id = saved.task_id and t.completed_at is null and (before.title <> saved.title or before.quantity <> saved.quantity) returning t.id) select id from saved",
    )
    expect(save.params.slice(0, 8)).toEqual(['i1', 'Chuck', 'Tiled', 4, 45_000, true, true, true])
  })

  test('the last line of a paid order is kept, and nothing is written', async () => {
    stored(paid())
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: false, message: 'A paid order keeps at least one item.' })
    expect(fake.calls).toEqual([])
  })

  test('a line removed takes its open build task with it, in one statement that still keeps a paid order one line', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true }), line({ id: 'i2', taskId: 't2', taskOpen: true })] }))
    fake.results = [closedAnswers([{ gone: 1 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: true, data: undefined })
    expect(written('o1', 'u-build', { closed: null }, true)).toEqual({
      text: 'with gone as (delete from order_items it using orders o where it.id = $1 and o.id = it.order_id and (o.paid_day is null or (select count(*) from order_items x where x.order_id = o.id) > 1) returning it.task_id), dropped as (delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null returning t.id) select count(*)::int as gone from gone',
      params: ['i1'],
    })
  })

  test('the other line removed in the meantime: this one is now the last, and is kept', async () => {
    stored(paid({ items: [line(), line({ id: 'i2' })] }), paid())
    fake.results = [closedAnswers([{ gone: 0 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: false, message: 'A paid order keeps at least one item.' })
  })

  test('the last line of an order not paid can go', async () => {
    fake.results = [closedAnswers([{ gone: 1 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: true, data: undefined })
  })
})

// The Schedule's write: a line's state, and its build task with it

describe('saveOrderReceipt', () => {
  const SAVED = [{ saved: 1, missing: 0, changed: 0, over: false, last: false }]
  /** The lines as the statement was handed them (the second JSON list: what the form opened with is the first). */
  const linesOf = (save: { params: unknown[] }) => JSON.parse(save.params[1] as string) as Record<string, unknown>[]
  const typed = { id: null, variantId: null, title: 'Speaker stand', collection: '', quantity: 2, unitCents: 15_000, fromStock: true }

  test('the whole receipt is one statement in the order\'s one transaction: the lock, the session\'s guard, the save, the reconcile, then the step following the lines', async () => {
    fake.results = [closedAnswers(SAVED)]
    expect(await saveOrderReceipt({ ...receipt, lines: [...receipt.lines, typed, { ...typed, variantId: 'v1', title: 'The Chuck, Green' }], removed: ['i2'], shippingCents: 4_500, taxCents: 7_125 })).toEqual({ ok: true, data: undefined })
    const save = written('o1', 'u-build', { closed: null }, true)
    // The lines go in as one JSON list, in the form's order; a new line's id is made here; the removed ids as another
    const lines = linesOf(save)
    expect(lines.map((one) => Object.fromEntries(Object.entries(one).filter(([key]) => key !== 'id')))).toEqual([
      { isNew: false, variantId: null, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false },
      { isNew: true, variantId: null, title: 'Speaker stand', collection: '', quantity: 2, unitCents: 15_000, fromStock: true },
      { isNew: true, variantId: 'v1', title: 'The Chuck, Green', collection: '', quantity: 2, unitCents: 15_000, fromStock: true },
    ])
    expect(lines[0].id).toBe('i1')
    expect(lines[1].id).toMatch(/^[0-9a-f-]{36}$/)
    expect(lines[2].id).toMatch(/^[0-9a-f-]{36}$/)
    expect(lines[1].id).not.toBe(lines[2].id)
    const removed = JSON.stringify(['i2'])
    expect(save.params.filter((param) => param === removed)).toHaveLength(4)
    // shipping and tax are counted in the total, then written; the most an order holds is checked in the statement itself
    expect(save.params.filter((param) => param === 4_500)).toHaveLength(2)
    expect(save.params.filter((param) => param === 7_125)).toHaveLength(2)
    expect(save.params.filter((param) => param === 999_999_999)).toHaveLength(2)
    expect(save.params.filter((param) => param === 'o1')).toHaveLength(1)
    expect(save.text).toMatch(/^with opened as \(select e\.line ->> 'id' as id, e\.line ->> 'title' as title, /)
    expect(save.text).toContain("), input as (select e.n, e.line ->> 'id' as id, (e.line ->> 'isNew')::boolean as is_new, ")
    // what the form opened with goes in as it was sent, and the statement compares it with the stored rows itself
    expect(JSON.parse(save.params[0] as string)).toEqual(opened.lines)
    expect(save.text).toContain(
      'from opened w join order_items it on it.id = w.id and it.order_id = o.id where (it.title, it.collection, it.quantity, it.unit_cents, it.from_stock) is distinct from (w.title, w.collection, w.quantity, w.unit_cents, w.from_stock))::int',
    )
    expect(save.text).toMatch(/\+ \(o\.shipping_cents <> \$\d+::int\)::int \+ \(o\.tax_cents <> \$\d+::int\)::int \+ \(\(o\.paid_day is not null\) <> \$\d+::boolean\)::int as changed/)
    expect(save.params).toContain(false)
    // it takes all of it or none: every write reads `ok`, which is the order only when nothing stops it
    expect(save.text).toContain('ok as (select id from facts where missing = 0 and changed = 0 and total <= $')
    expect(save.text).toContain('and (paid_day is null or lines_after > 0))')
    for (const part of ['delete from order_items it using ok where', 'from input i, ok where not i.is_new and it.id = i.id and it.order_id = ok.id', 'from input i cross join ok left join catalog_variants v on v.id = i.variant_id where i.is_new', 'from ok where o.id = ok.id returning o.id']) {
      expect(save.text).toContain(part)
    }
    // a line's own rules are saveLine's: its state follows From stock from the stored row, an open build task is retitled when title or quantity changed
    expect(save.text).toContain(
      "state = case when i.from_stock and not it.from_stock and it.state in ('to_build', 'building') then 'ready' when not i.from_stock and it.from_stock and it.state = 'ready' and not exists (select 1 from tasks t where t.id = it.task_id and t.completed_at is not null) then 'to_build' else it.state end",
    )
    expect(save.text).toContain("retitled as (update tasks t set title = case when saved.quantity = 1 then 'Build ' || saved.title else 'Build ' || saved.quantity || ' × ' || saved.title end, updated_at = now() from saved join before on before.id = saved.id where t.id = saved.task_id and t.completed_at is null and (before.title <> saved.title or before.quantity <> saved.quantity)")
    // a removed line's open build task goes with it; a line that did not change is not written
    expect(save.text).toContain('dropped as (delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null returning t.id)')
    expect(save.text).toContain('and (it.title, it.collection, it.quantity, it.unit_cents, it.from_stock) is distinct from (i.title, i.collection, i.quantity, i.unit_cents, i.from_stock)')
    // a new line is to build, or ready from stock
    expect(save.text).toContain("case when i.from_stock then 'ready' else 'to_build' end, v.product_id, v.id")
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('a stored line never carries a variant: only a line the form added may point at one', async () => {
    fake.results = [closedAnswers(SAVED)]
    expect((await saveOrderReceipt({ ...receipt, lines: [{ ...receipt.lines[0], variantId: 'v9' }] })).ok).toBe(true)
    const save = written('o1', 'u-build', { closed: null }, true)
    expect(linesOf(save)).toEqual([{ id: 'i1', isNew: false, variantId: null, title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false }])
  })

  test('the text is trimmed; an order emptied of its lines is fine to send (the statement refuses it on a paid order)', async () => {
    fake.results = [closedAnswers(SAVED)]
    expect((await saveOrderReceipt({ ...receipt, lines: [{ ...typed, title: '  Speaker stand ', collection: ' Tiled ' }], removed: ['i1'] })).ok).toBe(true)
    const [only] = linesOf(written('o1', 'u-build', { closed: null }, true))
    expect([only.title, only.collection]).toEqual(['Speaker stand', 'Tiled'])
    again()
    fake.results = [closedAnswers(SAVED)]
    expect((await saveOrderReceipt({ ...receipt, lines: [], removed: ['i1'] })).ok).toBe(true)
  })

  test.each([
    [{ title: ' ' }, 'title', 'Write the item.'],
    [{ title: 'x'.repeat(501) }, 'title', 'Keep the item under 500 characters.'],
    [{ collection: 'x'.repeat(101) }, 'collection', 'Keep the collection under 100 characters.'],
    [{ quantity: 0 }, 'quantity', 'Use a whole number from 1 to 999.'],
    [{ quantity: null }, 'quantity', 'Use a whole number from 1 to 999.'],
    [{ quantity: 1.5 }, 'quantity', 'Use a whole number from 1 to 999.'],
    [{ unitCents: null }, 'unitCents', 'Enter a price.'],
    [{ unitCents: -1 }, 'unitCents', 'Enter a price of zero or more.'],
    [{ unitCents: 1_000_000_000 }, 'unitCents', TOO_MUCH],
    [{ fromStock: 'yes' }, 'fromStock', 'Say whether it is from stock.'],
  ])('a line with %j is refused on its own field, by where the line is, and nothing is asked of Stripe or written', async (change, field, message) => {
    expect(await saveOrderReceipt({ ...receipt, lines: [receipt.lines[0], { ...typed, ...change }] })).toEqual({ ok: false, message: CHECK, fields: { [`lines.1.${field}`]: message } })
    expect(fake.calls).toEqual([])
    expect(storedSessionOf).not.toHaveBeenCalled()
  })

  test('shipping and tax are refused on their own fields; more than 100 lines is said whole', async () => {
    expect(await saveOrderReceipt({ ...receipt, shippingCents: -1, taxCents: 1.5 })).toEqual({ ok: false, message: CHECK, fields: { shippingCents: 'Enter an amount of zero or more.', taxCents: 'Enter an amount in cents.' } })
    const many = await saveOrderReceipt({ ...receipt, lines: Array.from({ length: 101 }, () => typed) })
    expect(many).toMatchObject({ ok: false, message: 'Keep an order under 100 items.' })
    expect(fake.calls).toEqual([])
  })

  test('a line listed twice, or listed and removed, is never sent', async () => {
    expect(await saveOrderReceipt({ ...receipt, lines: [receipt.lines[0], receipt.lines[0]] })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await saveOrderReceipt({ ...receipt, removed: ['i1'] })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await saveOrderReceipt({ ...receipt, removed: ['i2', 'i2'] })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(fake.calls).toEqual([])
  })

  test.each([
    ['a listed line is no longer the order\'s', { saved: 0, missing: 1, changed: 0, over: false, last: false }, 'An item on this order was removed. Close this and open it again.'],
    ['the order is not what the form opened with (another tab saved, or it was paid meanwhile)', { saved: 0, missing: 0, changed: 2, over: false, last: false }, 'This order changed. Close this and open it again.'],
    ['a line is gone and others changed: the line is said first', { saved: 0, missing: 1, changed: 1, over: false, last: false }, 'An item on this order was removed. Close this and open it again.'],
    ['it changed, and the old total would also be too much: that it changed is said', { saved: 0, missing: 0, changed: 1, over: true, last: true }, 'This order changed. Close this and open it again.'],
    ['the total would pass what an order holds', { saved: 0, missing: 0, changed: 0, over: true, last: false }, TOO_MUCH],
    ['it would leave a paid order with no line', { saved: 0, missing: 0, changed: 0, over: false, last: true }, 'A paid order keeps at least one item.'],
    ['nothing says why', { saved: 0, missing: 0, changed: 0, over: false, last: false }, 'That did not save. Try again.'],
  ])('the statement took nothing because %s: said so', async (_, answer, message) => {
    fake.results = [closedAnswers([answer])]
    expect(await saveOrderReceipt(receipt)).toEqual({ ok: false, message })
  })

  test('an order that is gone answers no row: said so', async () => {
    fake.results = [closedAnswers([])]
    expect(await saveOrderReceipt(receipt)).toEqual({ ok: false, message: 'That order is gone.' })
  })

  test('the form says what it opened with, as it was stored: paid or not, its shipping and tax, each line it showed; what was stored is never trimmed or held to a new value\'s rules', async () => {
    fake.results = [closedAnswers(SAVED)]
    const was = { lines: [{ id: 'i1', title: ' Old  title ', collection: 'x'.repeat(150), quantity: 5000, unitCents: 45_000, fromStock: true }], shippingCents: 1_200, taxCents: 3_713, paid: true }
    expect((await saveOrderReceipt({ ...receipt, shippingCents: 4_500, opened: was })).ok).toBe(true)
    const save = written('o1', 'u-build', { closed: null }, true)
    expect(JSON.parse(save.params[0] as string)).toEqual(was.lines)
    for (const value of [1_200, 3_713, true]) expect(save.params).toContain(value)
  })

  test('a save that does not say what the form opened with, or keeps or removes a stored line the form never showed, is never sent', async () => {
    expect(await saveOrderReceipt({ ...receipt, opened: undefined })).toMatchObject({ ok: false, message: CHECK })
    expect(await saveOrderReceipt({ ...receipt, opened: { ...opened, lines: [] } })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await saveOrderReceipt({ ...receipt, removed: ['i9'] })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await saveOrderReceipt({ ...receipt, opened: { ...opened, lines: [openedLine('i1'), openedLine('i1')] } })).toEqual({ ok: false, message: 'That did not save. Try again.' })
    expect(await saveOrderReceipt({ ...receipt, opened: { ...opened, paid: 'yes' } })).toMatchObject({ ok: false, message: CHECK })
    expect(fake.calls).toEqual([])
    expect(storedSessionOf).not.toHaveBeenCalled()
  })
})

describe('setItemState', () => {
  // The line's state, only on a paid order that is not cancelled, and never to build or building on a line from stock
  const MOVE =
    "with moved as (update order_items it set state = $1, updated_at = now() from orders o where it.id = $2 and o.id = it.order_id and o.paid_day is not null and o.cancelled_at is null and (not it.from_stock or $3::text in ('ready', 'delivered')) returning it.task_id, case when it.quantity = 1 then 'Build ' || it.title else 'Build ' || it.quantity || ' × ' || it.title end as title, o.due_day)"
  const COUNT = 'select count(*)::int as moved from moved'

  test.each(['ready', 'delivered'] as const)('set %s: one transaction that writes the state and finishes the open build task; then the reconcile', async (state) => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true })] }))
    fake.results = [answers([{ moved: 1 }])]
    expect(await setItemState({ id: 'i1', state })).toEqual({ ok: true, data: undefined })
    expect(written('o1', 'u-build', 'unguarded', true)).toEqual({
      text: `${MOVE}, ticked as (update tasks t set completed_at = now(), updated_at = now() from moved where t.id = moved.task_id and t.completed_at is null returning t.id) ${COUNT}`,
      params: [state, 'i1', state],
    })
    expect(revalidatePath).toHaveBeenCalled()
  })

  // Reopened, the task takes the line's title and the order's due day as they are now: either may have changed while it was finished
  test.each(['to_build', 'building'] as const)('set %s: the same transaction reopens the finished build task, titled and due as the line and the order are now, so the reconcile finds the line has one', async (state) => {
    stored(paid({ items: [line({ state: 'ready', taskId: 't1', taskOpen: false })] }))
    fake.results = [answers([{ moved: 1 }])]
    expect(await setItemState({ id: 'i1', state })).toEqual({ ok: true, data: undefined })
    expect(written('o1', 'u-build', 'unguarded', true)).toEqual({
      text: `${MOVE}, ticked as (update tasks t set completed_at = null, title = moved.title, due_day = moved.due_day, updated_at = now() from moved where t.id = moved.task_id and t.completed_at is not null returning t.id) ${COUNT}`,
      params: [state, 'i1', state],
    })
  })

  test('the transaction is the same whatever the line read as: with a task or none, nothing read decides what is written', async () => {
    const sent: unknown[] = []
    for (const items of [[line()], [line({ taskId: 't1', taskOpen: true })], [line({ state: 'delivered', taskId: 't1', taskOpen: false })]]) {
      again()
      stored(paid({ items }))
      fake.results = [answers([{ moved: 1 }])]
      expect((await setItemState({ id: 'i1', state: 'building' })).ok).toBe(true)
      written('o1', 'u-build', 'unguarded', true)
      sent.push(executed())
    }
    expect(sent[1]).toEqual(sent[0])
    expect(sent[2]).toEqual(sent[0])
  })

  test.each([
    ['gone', null, 'That item is gone.'],
    ['on a cancelled order', paid({ cancelled: true }), 'This order is cancelled.'],
    ['on an order not paid', unpaid(), 'This order is not paid yet.'],
    ['no longer on the order', paid({ items: [line({ id: 'i2' })] }), 'That item is gone.'],
  ])('a line %s is refused, and nothing is written', async (_, order, message) => {
    stored(order)
    expect(await setItemState({ id: 'i1', state: 'ready' })).toEqual({ ok: false, message })
    expect(fake.calls).toEqual([])
  })

  test('a line from stock is ready or delivered, never to build or building: refused, and nothing is written', async () => {
    stored(paid({ items: [line({ fromStock: true, state: 'ready' })] }))
    for (const state of ['to_build', 'building']) expect(await setItemState({ id: 'i1', state })).toEqual({ ok: false, message: 'This item is from stock.' })
    expect(fake.calls).toEqual([])
    fake.results = [answers([{ moved: 1 }])]
    expect(await setItemState({ id: 'i1', state: 'delivered' })).toEqual({ ok: true, data: undefined })
    written('o1', 'u-build', 'unguarded', true)
  })

  test.each([
    ['cancelled', paid({ cancelled: true }), 'This order is cancelled.'],
    ['marked not paid', unpaid(), 'This order is not paid yet.'],
    ['turned From stock', paid({ items: [line({ fromStock: true, state: 'ready' })] }), 'This item is from stock.'],
    ['removed', null, 'That item is gone.'],
  ])('%s in the meantime: the write itself takes nothing, and the order is read again to say why', async (_, now, message) => {
    stored(paid(), now)
    fake.results = [answers([{ moved: 0 }])]
    expect(await setItemState({ id: 'i1', state: 'building' })).toEqual({ ok: false, message })
    written('o1', 'u-build', 'unguarded', true)
  })

  test('taken by nothing for no reason the second read can give: it says only that it did not save', async () => {
    stored(paid())
    fake.results = [answers([{ moved: 0 }])]
    expect(await setItemState({ id: 'i1', state: 'building' })).toEqual({ ok: false, message: SAVE_FAILED })
  })

  test.each([['done'], [null], ['READY'], [undefined]])('%j is not a state: refused, and nothing is written', async (state) => {
    const result = await setItemState({ id: 'i1', state })
    expect(result).toEqual({ ok: false, message: CHECK, fields: { state: 'Pick a state.' } })
    expect(fake.calls).toEqual([])
    expect(getBuildOrder).not.toHaveBeenCalled()
  })
})

describe('setOrderStep', () => {
  /** The row the action reads to word a refusal. */
  const row = (over: Record<string, unknown> = {}) => ({ delivery: 'shipping', step: null, cancelledAt: null, ...over })
  // Only a step the order's delivery has, and never on a cancelled order
  const TARGET = (first: string, second: string, third: string) =>
    `with target as (select o.id, (${first})::text as step from orders o where o.id = $2 and o.cancelled_at is null and (case o.delivery when 'shipping' then ${second}::text in ('placed', 'in_production', 'built', 'shipped', 'delivered') when 'pickup' then ${third}::text in ('placed', 'in_production', 'built', 'ready_for_pickup', 'picked_up') else $5::text in ('placed', 'in_production', 'built', 'delivered') end))`
  // The step and its days, only when it differs
  const MOVED = `moved as (update orders o set step = target.step, step_days = ${DAYS_AFTER('target.step')} from target where o.id = target.id and target.step is not null and target.step <> coalesce(o.step, 'placed') returning o.id, o.step::text as step, o.due_day, o.paid_day is not null as paid)`
  // On a paid order every line takes the state the step means, and its build task follows
  const LINES = `lines as (update order_items it set state = ${LINE_TARGET('moved.step')}, updated_at = now() from moved where it.order_id = moved.id and moved.paid and it.state <> ${LINE_TARGET('moved.step')} returning it.task_id, it.state, case when it.quantity = 1 then 'Build ' || it.title else 'Build ' || it.quantity || ' × ' || it.title end as title, moved.due_day)`
  const TICKED = "ticked as (update tasks t set completed_at = now(), updated_at = now() from lines where t.id = lines.task_id and lines.state in ('ready', 'delivered') and t.completed_at is null returning t.id)"
  const REOPENED =
    "reopened as (update tasks t set completed_at = null, title = lines.title, due_day = lines.due_day, updated_at = now() from lines where t.id = lines.task_id and lines.state in ('to_build', 'building') and t.completed_at is not null returning t.id)"

  test('one transaction: the step and its days, the lines and their build tasks after it, the reconcile, then the step read off the lines', async () => {
    fake.results = [[row()], answers([{ step: 'built' }])]
    expect(await setOrderStep({ id: 'o1', step: 'built' })).toEqual({ ok: true, data: undefined })
    expect(written('o1', 'u-build', 'unguarded', true)).toEqual({
      text: `${TARGET('$1', '$3', '$4')}, ${MOVED}, ${LINES}, ${TICKED}, ${REOPENED} select moved.step from moved`,
      params: ['built', 'o1', 'built', 'built', 'built'],
    })
    expect(revalidatePath).toHaveBeenCalled()
    // it changes nothing a customer pays: Stripe is asked nothing and no session is closed
    expect(storedSessionOf).not.toHaveBeenCalled()
    expect(payments).not.toHaveBeenCalled()
  })

  test('the transaction is the same whatever the order read as: paid or not, at any step', async () => {
    const sent: unknown[] = []
    for (const read of [row(), row({ step: 'shipped' }), row({ step: 'in_production' })]) {
      again()
      fake.results = [[read], answers([{ step: 'built' }])]
      expect((await setOrderStep({ id: 'o1', step: 'built' })).ok).toBe(true)
      sent.push(executed())
    }
    expect(sent[1]).toEqual(sent[0])
    expect(sent[2]).toEqual(sent[0])
  })

  test.each([
    ['shipping', 'ready_for_pickup'],
    ['shipping', 'picked_up'],
    ['pickup', 'shipped'],
    ['pickup', 'delivered'],
    ['local_delivery', 'shipped'],
    ['local_delivery', 'ready_for_pickup'],
    ['local_delivery', 'picked_up'],
  ])('a %s order has no step %s: refused, and nothing is written', async (delivery, step) => {
    fake.results = [[row({ delivery })]]
    expect(await setOrderStep({ id: 'o1', step })).toEqual({ ok: false, message: 'This order has no such step.' })
    expect(transactions()).toBe(0)
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test('a cancelled order, or one that is gone: refused, and nothing is written', async () => {
    fake.results = [[row({ cancelledAt: new Date() })]]
    expect(await setOrderStep({ id: 'o1', step: 'built' })).toEqual({ ok: false, message: 'This order is cancelled.' })
    fake.results = [[]]
    expect(await setOrderStep({ id: 'o1', step: 'built' })).toEqual({ ok: false, message: 'That order is gone.' })
    expect(transactions()).toBe(0)
  })

  test('already at the step: the write takes nothing, and that is fine', async () => {
    fake.results = [[row({ step: 'built' })], answers([]), [row({ step: 'built' })]]
    expect(await setOrderStep({ id: 'o1', step: 'built' })).toEqual({ ok: true, data: undefined })
    written('o1', 'u-build', 'unguarded', true)
  })

  test.each([
    ['cancelled', [{ delivery: 'shipping', step: null, cancelledAt: new Date() }], 'This order is cancelled.'],
    ['changed to a pickup', [{ delivery: 'pickup', step: null, cancelledAt: null }], 'This order has no such step.'],
    ['deleted', [], 'That order is gone.'],
    ['left as it was for no reason the second read can give', [{ delivery: 'shipping', step: 'built', cancelledAt: null }], SAVE_FAILED],
  ])('%s in the meantime: the write itself takes nothing, and the order is read again to say why', async (_, now, message) => {
    fake.results = [[row({ step: 'built' })], answers([]), now]
    expect(await setOrderStep({ id: 'o1', step: 'shipped' })).toEqual({ ok: false, message })
    expect(transactions()).toBe(1)
  })

  test.each([['done'], [null], ['Built'], [undefined], ['to_build']])('%j is not a step: refused, and nothing is read or written', async (step) => {
    expect(await setOrderStep({ id: 'o1', step })).toEqual({ ok: false, message: CHECK, fields: { step: 'Pick a step.' } })
    expect(fake.calls).toEqual([])
  })
})

// A refusal worded from the read: the page that asked shows something that is no longer so (a second tab still
// offering Mark paid), so the pages are refreshed before it is told
describe('a refusal from the read refreshes the pages, though nothing is written', () => {
  test.each([
    ['an order already paid', paid(), 'This order is already paid.'],
    ['a cancelled order', unpaid({ cancelled: true }), 'This order is cancelled.'],
    ['an order that is gone', null, 'That order is gone.'],
    ['an order with no lines', unpaid({ items: [] }), 'Add an item first.'],
  ])('markOrderPaid, %s', async (_, order, message) => {
    stored(order)
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message })
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['work started', paid({ items: [line({ state: 'building', taskId: 't1', taskOpen: true })] }), { ok: false, message: 'Work has started. Cancel the order instead.' }],
    ['a cancelled order', paid({ cancelled: true }), { ok: false, message: 'This order is cancelled.' }],
    ['an order that is gone', null, { ok: false, message: 'That order is gone.' }],
    // Not a refusal, but as stale: the page still offered Not paid after all
    ['an order not paid already', unpaid(), { ok: true, data: undefined }],
  ])('markOrderUnpaid, %s', async (_, order, answer) => {
    stored(order)
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual(answer)
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['an order not paid', unpaid(), { ok: false, message: 'This order is not paid yet.' }],
    ['a cancelled order', paid({ cancelled: true }), { ok: false, message: 'This order is cancelled.' }],
    ['an order that is gone', null, { ok: false, message: 'That order is gone.' }],
    ['a paid day after the day asked', paid({ paidDay: '2027-03-01' }), { ok: false, message: CHECK, fields: { dueDay: 'The due day cannot be before the day it was paid.' } }],
  ])('setOrderDueDay, %s', async (_, order, answer) => {
    stored(order)
    expect(await setOrderDueDay({ id: 'o1', dueDay: '2027-02-01' })).toEqual(answer)
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['a line that is gone', null, 'ready', 'That item is gone.'],
    ['a line no longer on the order', paid({ items: [line({ id: 'i2' })] }), 'ready', 'That item is gone.'],
    ['a cancelled order', paid({ cancelled: true }), 'ready', 'This order is cancelled.'],
    ['an order not paid', unpaid(), 'ready', 'This order is not paid yet.'],
    ['a line from stock set to build', paid({ items: [line({ fromStock: true, state: 'ready' })] }), 'to_build', 'This item is from stock.'],
  ])('setItemState, %s', async (_, order, state, message) => {
    stored(order)
    expect(await setItemState({ id: 'i1', state })).toEqual({ ok: false, message })
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['an order that is gone', null, { ok: false, message: 'That order is gone.' }],
    // Not a refusal, but as stale: the page still offered Cancel order
    ['an order already cancelled', paid({ cancelled: true }), { ok: true, data: undefined }],
  ])('cancelOrder, %s', async (_, order, answer) => {
    stored(order)
    expect(await cancelOrder({ id: 'o1' })).toEqual(answer)
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['a line already gone', null, { ok: true, data: undefined }],
    ['the last line of a paid order', paid(), { ok: false, message: 'A paid order keeps at least one item.' }],
  ])('removeOrderItem, %s', async (_, order, answer) => {
    stored(order)
    expect(await removeOrderItem({ id: 'i1' })).toEqual(answer)
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test('updateOrderItem, a line that is gone', async () => {
    stored(null)
    expect(await updateOrderItem(item)).toEqual({ ok: false, message: 'That item is gone.' })
    expect(fake.calls).toEqual([])
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['an order that is gone', [[]], 'That order is gone.'],
    ['a paid order', [[deletable({ paidDay: '2026-12-01' })]], 'A paid order cannot be deleted. Cancel it instead.'],
    ['an order paid while it was being deleted', [[deletable()], closedAnswers([], []), [deletable({ paidDay: '2026-12-10' })]], 'A paid order cannot be deleted. Cancel it instead.'],
  ])('deleteOrder, %s', async (_, results, message) => {
    fake.results = results
    expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message })
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test('saveOrderDetails, an order that is gone', async () => {
    fake.results = [[]]
    expect(await saveDetails(details)).toEqual({ ok: false, message: 'That order is gone.' })
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['too much', [closedAnswers([]), [{ id: 'o1' }]], TOO_MUCH],
    ['an order that is gone', [closedAnswers([]), []], 'That order is gone.'],
  ])('saveOrderMoney, %s', async (_, results, message) => {
    fake.results = results
    expect(await saveOrderMoney({ id: 'o1', shippingCents: 100, taxCents: 0 })).toEqual({ ok: false, message })
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test('a field that fails its check is not one: nothing was read, so nothing is refreshed', async () => {
    expect((await markOrderPaid({ ...pay, paidVia: null })).ok).toBe(false)
    expect((await setOrderDueDay({ id: 'o1', dueDay: 'next week' })).ok).toBe(false)
    expect((await setItemState({ id: 'i1', state: 'done' })).ok).toBe(false)
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})

test('an order write whose answer is lost still refreshes the pages: the transaction may have committed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const act of [
    () => markOrderPaid(pay),
    () => addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100 }),
    () => cancelOrder({ id: 'o1' }),
    () => saveOrderMoney({ id: 'o1', shippingCents: 100, taxCents: 0 }),
  ]) {
    again()
    stored(unpaid())
    // The batch's promise rejects: the connection dropped after the statements were handed over
    const lost = Promise.reject(new Error('the answer was lost'))
    lost.catch(() => {})
    fake.results = [lost]
    expect(await act()).toEqual({ ok: false, message: SAVE_FAILED })
    expect(transactions()).toBe(1)
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  }
})

test('every order write refreshes the pages once its transaction has committed, whatever it then answers', async () => {
  // the write took nothing, and the read that would say why fails: the answer is a failure, the pages are fresh
  vi.spyOn(console, 'error').mockImplementation(() => {})
  stored(unpaid())
  vi.mocked(getBuildOrder).mockResolvedValueOnce(unpaid()).mockRejectedValue(new Error('the read failed'))
  fake.results = [closedAnswers([{ paid: 0 }])]
  expect(await markOrderPaid(pay)).toEqual({ ok: false, message: SAVE_FAILED })
  expect(revalidatePath).toHaveBeenCalled()
})

test('a write that fails in the database says only that it did not save', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(getBuildOrder).mockRejectedValue(new Error('the read failed'))
  expect(await markOrderPaid(pay)).toEqual({ ok: false, message: SAVE_FAILED })
})

// Stripe: every write that changes what a customer would pay, pays, cancels or deletes the order first closes the
// order's open Checkout Session, and its transaction is conditioned on that session still being the stored one

describe('the open Stripe session is closed first', () => {
  const OPEN = 'cs_test_e2eInventedOpenSession'
  const PAYING = 'This order is being paid right now. Try again in a minute.'
  const UNREACHABLE = 'Stripe could not be reached. Try again.'
  const CHANGED = 'This order changed. Try again.'

  /** A stand-in Stripe whose expireSession answers `answer` (or throws when it is an Error). */
  function stripe(answer: 'expired' | 'complete' | 'gone' | Error) {
    const expireSession = vi.fn(async () => {
      if (answer instanceof Error) throw answer
      return answer
    })
    const standIn: Payments = { expireSession, createSession: vi.fn(), readSession: vi.fn() }
    vi.mocked(payments).mockReturnValue(standIn)
    return expireSession
  }

  // Each caller, set up to succeed: the order as read, the transaction's answer, and the act
  const callers: [string, () => void, () => Promise<{ ok: boolean }>][] = [
    ['saveOrderMoney', () => (fake.results = [closedAnswers([{ id: 'o1' }])]), () => saveOrderMoney({ id: 'o1', shippingCents: 100, taxCents: 0 })],
    ['saveOrderReceipt', () => (fake.results = [closedAnswers([{ saved: 1, missing: 0, over: false, last: false }])]), () => saveOrderReceipt(receipt)],
    ['addOrderItem', () => (fake.results = [closedAnswers([{ id: 'new' }])]), () => addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100 })],
    ['addOrderItem from a variant', () => (fake.results = [closedAnswers([{ id: 'new' }])]), () => addOrderItem({ orderId: 'o1', variantId: 'v1' })],
    ['updateOrderItem', () => (fake.results = [closedAnswers([{ id: 'i1' }])]), () => updateOrderItem(item)],
    ['removeOrderItem', () => (fake.results = [closedAnswers([{ gone: 1 }])]), () => removeOrderItem({ id: 'i1' })],
    ['markOrderPaid', () => (fake.results = [closedAnswers([{ paid: 1 }])]), () => markOrderPaid(pay)],
    ['cancelOrder', () => (fake.results = [closedAnswers([{ id: 'o1' }])]), () => cancelOrder({ id: 'o1' })],
    ['deleteOrder', () => (fake.results = [[deletable()], closedAnswers([{ id: 'o1' }], [])]), () => deleteOrder({ id: 'o1' })],
  ]
  /** Whether anything was handed to the database to write (a read of the order before is not a write). */
  const wroteAnything = () => fake.calls.some((c) => c.chain[0] === 'batch' || c.chain[0] === 'execute')

  test.each(callers)('%s: with no session stored nothing is asked of Stripe, and the write is conditioned on there still being none', async (_, setUp, act) => {
    const expire = stripe('expired')
    setUp()
    expect((await act()).ok).toBe(true)
    expect(expire).not.toHaveBeenCalled()
    expect(transactions()).toBe(1)
    const [lock, ...after] = executed()
    expect(lock).toEqual({ text: LOCK, params: ['o1'] })
    guardedBy(after, 'o1', null)
  })

  test.each(callers)('%s: with payments off nothing is asked of anyone, and the write goes ahead', async (_, setUp, act) => {
    setUp()
    expect((await act()).ok).toBe(true)
    expect(payments).toHaveBeenCalled()
    guardedBy(executed().slice(1), 'o1', null)
  })

  test.each(callers)('%s: the stored session is expired at Stripe, then the write is conditioned on it and clears it', async (_, setUp, act) => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    for (const answer of ['expired', 'gone'] as const) {
      again()
      const expire = stripe(answer)
      setUp()
      expect((await act()).ok).toBe(true)
      expect(expire).toHaveBeenCalledWith(OPEN)
      expect(transactions()).toBe(1)
      guardedBy(executed().slice(1), 'o1', OPEN)
    }
  })

  test.each(callers)('%s: Stripe says the session is complete: refused as being paid, and nothing is written', async (_, setUp, act) => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    stripe('complete')
    setUp()
    expect(await act()).toEqual({ ok: false, message: PAYING })
    expect(wroteAnything()).toBe(false)
  })

  test.each(callers)('%s: Stripe cannot be reached: refused, and nothing is written', async (_, setUp, act) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    stripe(new Error('connection refused'))
    setUp()
    expect(await act()).toEqual({ ok: false, message: UNREACHABLE })
    expect(wroteAnything()).toBe(false)
  })

  test.each(callers)('%s: a session stored after it was closed stops the transaction: it says the order changed', async (_, setUp, act) => {
    // The guard fails the transaction with its own Postgres code (division by zero): nothing in it is written
    setUp()
    const stopped = Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }))
    stopped.catch(() => {})
    const at = fake.results.findIndex((result) => Array.isArray(result) && (result[0] as { rows?: unknown })?.rows !== undefined)
    fake.results[at] = stopped
    expect(await act()).toEqual({ ok: false, message: CHANGED })
    expect(transactions()).toBe(1)
    expect(revalidatePath).toHaveBeenCalled()
  })

  // The open session was made with the order's email (Stripe's receipt goes there) and its delivery (the rate's
  // name, and whether an address is collected): a change to either closes it first, like the other writers
  const SAVED_DETAILS = [{ rows: [{ id: 'o1' }] }, { rows: [{ unchanged: 1 }] }, { rows: [] }, { rows: [{ as_read: 1 }] }, { rows: [{ project_id: 'p1' }] }]
  test.each([
    ['the email', { customerEmail: 'sarah@example.com' }],
    ['the delivery', { delivery: 'pickup' }],
  ])('saveOrderDetails changing %s closes the session first, and the save is conditioned on it', async (_, change) => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    const expire = stripe('expired')
    fake.results = [storedDetails, SAVED_DETAILS]
    expect(await saveDetails({ ...details, ...change })).toEqual({ ok: true, data: undefined })
    expect(expire).toHaveBeenCalledWith(OPEN)
    expect(transactions()).toBe(1)
    const [lock, ...after] = executed()
    expect(lock).toEqual({ text: LOCK, params: ['o1'] })
    const [asRead, save, ...more] = guardedBy(after, 'o1', OPEN)
    expect(more).toEqual([])
    expect(asRead.text).toBe(AS_READ)
    expect(save.text).toBe(SAVE_DETAILS)
  })

  test.each([
    ['being paid', 'complete' as const, PAYING],
    ['unreachable', new Error('connection refused'), UNREACHABLE],
  ])('saveOrderDetails changing the email while Stripe is %s: refused, and nothing is written', async (_, answer, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    stripe(answer)
    fake.results = [storedDetails]
    expect(await saveDetails({ ...details, customerEmail: 'sarah@example.com' })).toEqual({ ok: false, message })
    expect(transactions() + executed().length).toBe(0)
  })

  test('saveOrderDetails changing the delivery when a session was stored in between says the order changed', async () => {
    fake.results = [storedDetails, Promise.reject(Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }))]
    ;(fake.results[1] as Promise<unknown>).catch(() => {})
    expect(await saveDetails({ ...details, delivery: 'local_delivery' })).toEqual({ ok: false, message: CHANGED })
  })

  test('the writes that change nothing a customer pays leave the session alone: no Stripe, no guard', async () => {
    vi.mocked(storedSessionOf).mockResolvedValue({ sessionId: OPEN })
    const expire = stripe('expired')
    // details with the email and delivery as stored: a name, phone, address or channel change asks Stripe nothing
    fake.results = [storedDetails, detailAnswers([{ project_id: 'p1' }], [{ id: 'o1' }])]
    expect((await saveDetails({ ...details, customerName: 'Sarah King', customerPhone: '512-555-0100', ...AUSTIN, channel: 'Flea' })).ok).toBe(true)
    stored(paid())
    fake.results = [answers([{ id: 'o1' }])]
    expect((await markOrderUnpaid({ id: 'o1' })).ok).toBe(true)
    fake.results = [answers([{ saved: 1 }])]
    expect((await setOrderDueDay({ id: 'o1', dueDay: '2027-02-01' })).ok).toBe(true)
    fake.results = [answers([{ moved: 1 }])]
    expect((await setItemState({ id: 'i1', state: 'ready' })).ok).toBe(true)
    expect(expire).not.toHaveBeenCalled()
    expect(storedSessionOf).not.toHaveBeenCalled()
    expect(executed().some((statement) => statement.text === CHECK_SESSION || statement.text === CLEAR_SESSION)).toBe(false)
  })
})
