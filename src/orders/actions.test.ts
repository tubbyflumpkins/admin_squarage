import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { requireSectionForAction, AccessError } from '@/auth/access'
import { getBuildOwnerId, getLeadTimeDays } from '@/settings/queries'
import {
  addOrderItem, cancelOrder, createOrder, deleteOrder, markOrderPaid, markOrderUnpaid, removeOrderItem, saveOrderDetails, saveOrderMoney,
  setItemState, setOrderDueDay, updateOrderItem,
} from './actions'
import type { BuildItem } from './buildTasks'
import { getBuildOrder, type BuildOrder } from './queries'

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
vi.mock('./queries', () => ({ getBuildOrder: vi.fn() }))
vi.mock('@/settings/queries', () => ({ getLeadTimeDays: vi.fn(), getBuildOwnerId: vi.fn() }))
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

const details = { id: 'o1', customerName: 'Sarah K.', customerEmail: '', delivery: 'shipping', address: '', channel: '' }
const item = { id: 'i1', title: 'Chuck', collection: 'Tiled', quantity: 1, unitCents: 45_000, fromStock: false }

/** The values handed to `values` or `set` by the write whose first step is `kind`, nth of them. */
function handed(kind: 'insert' | 'update', nth = 0): Record<string, unknown> {
  const call = fake.calls.filter((c) => c.chain[0] === kind)[nth]
  const at = call.chain.findIndex((step) => step === 'values' || step === 'set')
  return call.args[at][0] as Record<string, unknown>
}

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

/**
 * The one transaction an order write is, checked whole: the order `orderId` locked, the write, the reconcile
 * (its tasks owned by `owner`), and nothing else handed to the database. Hands back the write.
 */
function written(orderId = 'o1', owner: string | null = 'u-build') {
  expect(transactions()).toBe(1)
  const [lock, write, remove, make, ...more] = executed()
  expect(more).toEqual([])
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
const unpaid = (over: Partial<BuildOrder> = {}): BuildOrder => ({ id: 'o1', projectId: 'p1', paidDay: null, dueDay: null, cancelled: false, items: [line()], ...over })
const paid = (over: Partial<BuildOrder> = {}): BuildOrder => unpaid({ paidDay: '2026-12-05', dueDay: '2027-01-04', ...over })
/** What the order reads as, read after read (the last one from then on). */
function stored(...reads: (BuildOrder | null)[]) {
  const mock = vi.mocked(getBuildOrder).mockReset()
  for (const read of reads.slice(0, -1)) mock.mockResolvedValueOnce(read)
  mock.mockResolvedValue(reads[reads.length - 1])
}
/** A transaction's answer: the lock's, then each statement's rows. */
const answers = (...rows: Record<string, unknown>[][]) => [{ rows: [{ id: 'o1' }] }, ...rows.map((r) => ({ rows: r }))]

beforeEach(() => {
  vi.mocked(revalidatePath).mockClear()
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
  stored(unpaid())
  vi.mocked(getLeadTimeDays).mockReset().mockResolvedValue(30)
  vi.mocked(getBuildOwnerId).mockReset().mockResolvedValue('u-build')
})
afterEach(() => vi.restoreAllMocks())

test('a refused session returns ok: false and touches nothing, from every action, each guarding orders', async () => {
  vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
  const results = await Promise.all([
    createOrder({ customerName: 'Sarah K.' }),
    saveOrderDetails(details),
    saveOrderMoney({ id: 'o1', shippingCents: 0, taxCents: 0 }),
    addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100 }),
    updateOrderItem(item),
    removeOrderItem({ id: 'i1' }),
    deleteOrder({ id: 'o1' }),
    markOrderPaid({ id: 'o1', paidDay: '2026-12-05', paidVia: 'cash' }),
    markOrderUnpaid({ id: 'o1' }),
    setOrderDueDay({ id: 'o1', dueDay: '2027-01-04' }),
    cancelOrder({ id: 'o1' }),
    setItemState({ id: 'i1', state: 'ready' }),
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
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['insert', 'insert', 'update', 'batch'])
  const project = handed('insert', 0)
  expect(handed('insert', 1)).toMatchObject({ id, source: 'manual', customerName: 'Sarah K.', placedDay: '2026-12-10', projectId: project.id })
  expect(handed('insert', 1)).not.toHaveProperty('number')
  expect(Object.keys(handed('update'))).toEqual(['name'])
})

test.each([
  ['', 'Write a name.'],
  ['   ', 'Write a name.'],
  ['x'.repeat(201), 'Keep the name under 200 characters.'],
])('a customer name of %j is refused: %s', async (customerName, message) => {
  expect(await createOrder({ customerName })).toEqual({ ok: false, message: CHECK, fields: { customerName: message } })
  expect(await saveOrderDetails({ ...details, customerName })).toEqual({ ok: false, message: CHECK, fields: { customerName: message } })
  expect(fake.calls).toEqual([])
})

test('a name of 200 characters is fine', async () => {
  expect((await createOrder({ customerName: 'x'.repeat(200) })).ok).toBe(true)
})

test.each([
  [{ customerEmail: 'not an email' }, 'customerEmail', 'Use an email address like name@example.com.'],
  [{ customerEmail: `${'x'.repeat(310)}@example.com` }, 'customerEmail', 'Keep the email under 320 characters.'],
  [{ delivery: 'courier' }, 'delivery', 'Pick shipping, local delivery or pickup.'],
  [{ address: 'x'.repeat(2001) }, 'address', 'Keep the address under 2,000 characters.'],
  [{ channel: 'x'.repeat(101) }, 'channel', 'Keep this under 100 characters.'],
])('details %j are refused on %s', async (change, field, message) => {
  expect(await saveOrderDetails({ ...details, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

test('details save in one statement that renames the project too; an empty email is fine', async () => {
  fake.results = [{ rows: [{ project_id: 'p1' }] }]
  expect(await saveOrderDetails({ ...details, customerEmail: ' ', channel: 'Flea' })).toEqual({ ok: true, data: undefined })
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['execute'])
})

test('details for an order that is gone say so', async () => {
  fake.results = [{ rows: [] }]
  expect(await saveOrderDetails(details)).toEqual({ ok: false, message: 'That order is gone.' })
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
  fake.results = [answers([]), [{ id: 'o1' }]]
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 999_999_999, taxCents: 0 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [answers([]), []]
  expect(await saveOrderMoney({ id: 'gone', shippingCents: 0, taxCents: 0 })).toEqual({ ok: false, message: 'That order is gone.' })
})

test('money saves behind the order\'s lock, as every order write does: one transaction, the lock first, then the update that checks the total', async () => {
  fake.results = [answers([{ id: 'o1' }])]
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 4_000, taxCents: 350 })).toEqual({ ok: true, data: undefined })
  // A line added by another call waits for this lock or is seen by this update: the sum it checks is never stale
  expect(transactions()).toBe(1)
  const [lock, update, ...more] = executed()
  expect(more).toEqual([])
  expect(lock).toEqual({ text: LOCK, params: ['o1'] })
  expect(update.text).toBe(
    'update orders o set shipping_cents = $1, tax_cents = $2, updated_at = now() where o.id = $3 and $4::bigint + $5::bigint + (select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id) <= $6 returning o.id',
  )
  expect(update.params).toEqual([4_000, 350, 'o1', 4_000, 350, 999_999_999])
  // Only the two statements, and both inside the batch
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
  fake.results = [answers([{ id: 'new' }])]
  const added = await addOrderItem({ orderId: 'o1', title: 'x'.repeat(500), unitCents: 100 })
  expect(added.ok).toBe(true)
})

test('a new line goes last, in one statement that checks the total; too much or gone says so', async () => {
  fake.results = [answers([{ id: 'new' }])]
  const added = await addOrderItem({ orderId: 'o1', title: ' Chuck ', unitCents: 45_000 })
  expect(added.ok && added.data.id).toMatch(/^[0-9a-f-]{36}$/)
  const insert = written()
  expect(insert.text).toMatch(/^insert into order_items \(id, order_id, position, title, unit_cents\) select /)
  expect(insert.text).toContain('<= $')
  // nothing is read first: the order is whatever the transaction finds
  expect(getBuildOrder).not.toHaveBeenCalled()
  // too much: the insert took no row, and the order is still there
  fake.results = [answers([]), [{ id: 'o1' }]]
  expect(await addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 999_999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [answers([]), []]
  expect(await addOrderItem({ orderId: 'gone', title: 'Chuck', unitCents: 1 })).toEqual({ ok: false, message: 'That order is gone.' })
})

describe('a line picked from the products', () => {
  test('one statement in the order write: copied from the variant and its product as they are now, both pointers from the one variant row', async () => {
    fake.results = [answers([{ id: 'new' }])]
    const added = await addOrderItem({ orderId: 'o1', variantId: 'v1' })
    expect(added.ok && added.data.id).toMatch(/^[0-9a-f-]{36}$/)
    const insert = written()
    expect(insert.text).toBe(
      "insert into order_items (id, order_id, position, title, collection, unit_cents, product_id, variant_id) select $1, o.id, (select coalesce(max(i.position), -1) + 1 from order_items i where i.order_id = o.id), (p.title || coalesce(', ' || (select string_agg(e.value, ' / ' order by e.n) from jsonb_array_elements_text(v.option_values) with ordinality as e(value, n)), '')), coalesce(c.title, ''), v.price_cents, v.product_id, v.id from orders o, catalog_variants v join catalog_products p on p.id = v.product_id left join catalog_collections c on c.id = p.collection_id where o.id = $2 and v.id = $3 and o.shipping_cents::bigint + o.tax_cents + (select coalesce(sum(i.quantity::bigint * i.unit_cents), 0) from order_items i where i.order_id = o.id) + v.price_cents::bigint <= $4 for key share of p, v returning id",
    )
    expect(insert.params).toEqual([added.ok && added.data.id, 'o1', 'v1', 999_999_999])
    // nothing is read first: the variant and the order are whatever the transaction finds
    expect(getBuildOrder).not.toHaveBeenCalled()
    expect(fake.calls.filter((c) => c.chain[0] === 'select')).toEqual([])
  })

  test('nothing added says why: the order gone, the product gone, or too much', async () => {
    fake.results = [answers([]), []]
    expect(await addOrderItem({ orderId: 'gone', variantId: 'v1' })).toEqual({ ok: false, message: 'That order is gone.' })
    fake.results = [answers([]), [{ id: 'o1' }], []]
    expect(await addOrderItem({ orderId: 'o1', variantId: 'gone' })).toEqual({ ok: false, message: 'That product is gone.' })
    fake.results = [answers([]), [{ id: 'o1' }], [{ id: 'v1' }]]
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
    fake.results = [answers([{ id: 'new' }])]
    expect((await addOrderItem({ orderId: 'o1', variantId: 'v1', title: 'Free', unitCents: 0 })).ok).toBe(true)
    const insert = written()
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
  fake.results = [answers([]), [{ id: 'i1' }]]
  expect(await updateOrderItem({ ...item, quantity: 999, unitCents: 999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [answers([]), []]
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
  fake.results = [[{ projectId: 'p1', paidDay: '2026-12-01' }]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'A paid order cannot be deleted. Cancel it instead.' })
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['select'])
})

test('an unpaid order is deleted with its project in one transaction', async () => {
  fake.results = [[{ projectId: 'p1', paidDay: null }], [[{ id: 'o1' }], []]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['select', 'delete', 'delete', 'batch'])
})

test('an order paid while it was being deleted is kept, and says so', async () => {
  fake.results = [[{ projectId: 'p1', paidDay: null }], [[], []], [{ paidDay: '2026-12-10' }]]
  expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message: 'A paid order cannot be deleted. Cancel it instead.' })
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
  test('one transaction: the order paid only while not paid, due a lead time later, a line from stock ready only on the order this paid; then the reconcile', async () => {
    fake.results = [answers([{ paid: 1 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: true, data: undefined })
    const statement = written()
    expect(statement.text).toBe(
      "with paid as (update orders o set paid_day = $1, paid_via = $2, due_day = $3, updated_at = now() where o.id = $4 and o.paid_day is null and o.cancelled_at is null and exists (select 1 from order_items i where i.order_id = o.id) returning o.id), stocked as (update order_items it set state = 'ready', updated_at = now() from paid where it.order_id = paid.id and it.from_stock and it.state in ('to_build', 'building') returning it.id) select count(*)::int as paid from paid",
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
      fake.results = [answers([{ paid: 1 }])]
      expect((await markOrderPaid(pay)).ok).toBe(true)
      written()
      sent.push(executed())
    }
    expect(sent[1]).toEqual(sent[0])
  })

  test('the due day follows the lead time setting, across a month end', async () => {
    vi.mocked(getLeadTimeDays).mockResolvedValue(45)
    fake.results = [answers([{ paid: 1 }])]
    expect((await markOrderPaid({ ...pay, paidDay: '2026-01-31' })).ok).toBe(true)
    expect(written().params.slice(0, 3)).toEqual(['2026-01-31', 'transfer', '2026-03-17'])
  })

  test('build tasks go to nobody when nobody is picked', async () => {
    vi.mocked(getBuildOwnerId).mockResolvedValue(null)
    fake.results = [answers([{ paid: 1 }])]
    expect((await markOrderPaid(pay)).ok).toBe(true)
    written('o1', null)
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
    fake.results = [answers([{ paid: 1 }])]
    expect((await markOrderPaid({ ...pay, paidDay: '2026-12-10' })).ok).toBe(true)
  })

  test('paid by another call in the meantime: this one paid nothing and says the order is already paid, and the page is refreshed to show it', async () => {
    stored(unpaid(), paid({ items: [line({ taskId: 't1', taskOpen: true })] }))
    fake.results = [answers([{ paid: 0 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message: 'This order is already paid.' })
    written()
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('its last line removed in the meantime: nothing is paid, and it says to add an item', async () => {
    stored(unpaid(), unpaid({ items: [] }))
    fake.results = [answers([{ paid: 0 }])]
    expect(await markOrderPaid(pay)).toEqual({ ok: false, message: 'Add an item first.' })
  })
})

describe('markOrderUnpaid', () => {
  test('clears the paid day, how and the due day while nothing has started (checked in the write); the reconcile takes the open build tasks', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true }), line({ id: 'i2', fromStock: true, state: 'ready' })] }))
    fake.results = [answers([{ id: 'o1' }])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    const update = written()
    expect(update.text).toBe(
      "update orders o set paid_day = null, paid_via = null, due_day = null, updated_at = now() where o.id = $1 and o.paid_day is not null and o.cancelled_at is null and not exists (select 1 from order_items it left join tasks t on t.id = it.task_id where it.order_id = o.id and (not (it.state = 'to_build' or (it.from_stock and it.state = 'ready')) or t.completed_at is not null)) returning o.id",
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

  test('work started in the meantime: the write took nothing, and it says so', async () => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true })] }), paid({ items: [line({ taskId: 't1', taskOpen: false })] }))
    fake.results = [answers([])]
    expect(await markOrderUnpaid({ id: 'o1' })).toEqual({ ok: false, message: 'Work has started. Cancel the order instead.' })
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
    const statement = written()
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
    fake.results = [answers([{ id: 'o1' }])]
    expect(await cancelOrder({ id: 'o1' })).toEqual({ ok: true, data: undefined })
    expect(written()).toEqual({ text: 'update orders set cancelled_at = now(), updated_at = now() where id = $1 and cancelled_at is null returning id', params: ['o1'] })
  })

  test('an unpaid order can be cancelled too; one already cancelled is ok and writes nothing; one gone says so', async () => {
    fake.results = [answers([{ id: 'o1' }])]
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
        fake.results = [answers([{ id: 'i1', gone: 1 }])]
        expect((await act()).ok).toBe(true)
        written()
        batches.push(executed())
      }
      sent.push(batches)
    }
    expect(sent[1]).toEqual(sent[0])
    expect(sent[2]).toEqual(sent[0])
  })

  test('a saved line: its state follows From stock from the stored row, and its open build task is retitled in the same statement when the stored title or quantity differs', async () => {
    fake.results = [answers([{ id: 'i1' }])]
    expect((await updateOrderItem({ ...item, quantity: 4, fromStock: true })).ok).toBe(true)
    const save = written()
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
    fake.results = [answers([{ gone: 1 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: true, data: undefined })
    expect(written()).toEqual({
      text: 'with gone as (delete from order_items it using orders o where it.id = $1 and o.id = it.order_id and (o.paid_day is null or (select count(*) from order_items x where x.order_id = o.id) > 1) returning it.task_id), dropped as (delete from tasks t using gone where t.id = gone.task_id and t.completed_at is null returning t.id) select count(*)::int as gone from gone',
      params: ['i1'],
    })
  })

  test('the other line removed in the meantime: this one is now the last, and is kept', async () => {
    stored(paid({ items: [line(), line({ id: 'i2' })] }), paid())
    fake.results = [answers([{ gone: 0 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: false, message: 'A paid order keeps at least one item.' })
  })

  test('the last line of an order not paid can go', async () => {
    fake.results = [answers([{ gone: 1 }])]
    expect(await removeOrderItem({ id: 'i1' })).toEqual({ ok: true, data: undefined })
  })
})

// The Schedule's write: a line's state, and its build task with it

describe('setItemState', () => {
  // The line's state, only on a paid order that is not cancelled, and never to build or building on a line from stock
  const MOVE =
    "with moved as (update order_items it set state = $1, updated_at = now() from orders o where it.id = $2 and o.id = it.order_id and o.paid_day is not null and o.cancelled_at is null and (not it.from_stock or $3::text in ('ready', 'delivered')) returning it.task_id, case when it.quantity = 1 then 'Build ' || it.title else 'Build ' || it.quantity || ' × ' || it.title end as title, o.due_day)"
  const COUNT = 'select count(*)::int as moved from moved'

  test.each(['ready', 'delivered'] as const)('set %s: one transaction that writes the state and finishes the open build task; then the reconcile', async (state) => {
    stored(paid({ items: [line({ taskId: 't1', taskOpen: true })] }))
    fake.results = [answers([{ moved: 1 }])]
    expect(await setItemState({ id: 'i1', state })).toEqual({ ok: true, data: undefined })
    expect(written()).toEqual({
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
    expect(written()).toEqual({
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
      written()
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
    written()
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
    written()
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
    ['a paid order', [[{ projectId: 'p1', paidDay: '2026-12-01' }]], 'A paid order cannot be deleted. Cancel it instead.'],
    ['an order paid while it was being deleted', [[{ projectId: 'p1', paidDay: null }], [[], []], [{ paidDay: '2026-12-10' }]], 'A paid order cannot be deleted. Cancel it instead.'],
  ])('deleteOrder, %s', async (_, results, message) => {
    fake.results = results
    expect(await deleteOrder({ id: 'o1' })).toEqual({ ok: false, message })
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test('saveOrderDetails, an order that is gone', async () => {
    fake.results = [{ rows: [] }]
    expect(await saveOrderDetails(details)).toEqual({ ok: false, message: 'That order is gone.' })
    expect(revalidatePath).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['too much', [answers([]), [{ id: 'o1' }]], TOO_MUCH],
    ['an order that is gone', [answers([]), []], 'That order is gone.'],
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
  fake.results = [answers([{ paid: 0 }])]
  expect(await markOrderPaid(pay)).toEqual({ ok: false, message: SAVE_FAILED })
  expect(revalidatePath).toHaveBeenCalled()
})

test('a write that fails in the database says only that it did not save', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(getBuildOrder).mockRejectedValue(new Error('the read failed'))
  expect(await markOrderPaid(pay)).toEqual({ ok: false, message: SAVE_FAILED })
})
