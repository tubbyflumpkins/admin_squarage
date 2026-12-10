import { requireSectionForAction, AccessError } from '@/auth/access'
import { addOrderItem, createOrder, deleteOrder, removeOrderItem, saveOrderDetails, saveOrderMoney, updateOrderItem } from './actions'

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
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

beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.mocked(requireSectionForAction).mockResolvedValue(admin)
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
  ])
  for (const result of results) expect(result).toEqual({ ok: false, message: 'You cannot do that.' })
  expect(fake.calls).toEqual([])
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
  fake.results = [{ rows: [] }, [{ id: 'o1' }]]
  expect(await saveOrderMoney({ id: 'o1', shippingCents: 999_999_999, taxCents: 0 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [{ rows: [] }, []]
  expect(await saveOrderMoney({ id: 'gone', shippingCents: 0, taxCents: 0 })).toEqual({ ok: false, message: 'That order is gone.' })
})

test.each([
  [{ title: ' ' }, 'title', 'Write the item.'],
  [{ title: 'x'.repeat(301) }, 'title', 'Keep the item under 300 characters.'],
  [{ unitCents: -100 }, 'unitCents', 'Enter a price of zero or more.'],
  [{ unitCents: null }, 'unitCents', 'Enter a price.'],
  [{ unitCents: 1.5 }, 'unitCents', 'Enter a price in cents.'],
  [{ unitCents: 1_000_000_000 }, 'unitCents', TOO_MUCH],
])('a new line %j is refused on %s', async (change, field, message) => {
  expect(await addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 100, ...change })).toEqual({ ok: false, message: CHECK, fields: { [field]: message } })
  expect(fake.calls).toEqual([])
})

test('a new line goes last, in one statement that checks the total; too much or gone says so', async () => {
  fake.results = [{ rows: [{ id: 'new' }] }]
  const added = await addOrderItem({ orderId: 'o1', title: ' Chuck ', unitCents: 45_000 })
  expect(added.ok && added.data.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(fake.calls.map((c) => c.chain[0])).toEqual(['execute'])
  fake.results = [{ rows: [] }, [{ id: 'o1' }]]
  expect(await addOrderItem({ orderId: 'o1', title: 'Chuck', unitCents: 999_999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [{ rows: [] }, []]
  expect(await addOrderItem({ orderId: 'gone', title: 'Chuck', unitCents: 1 })).toEqual({ ok: false, message: 'That order is gone.' })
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
  fake.results = [{ rows: [] }, [{ id: 'i1' }]]
  expect(await updateOrderItem({ ...item, quantity: 999, unitCents: 999_999 })).toEqual({ ok: false, message: TOO_MUCH })
  fake.results = [{ rows: [] }, []]
  expect(await updateOrderItem(item)).toEqual({ ok: false, message: 'That line is gone.' })
})

test('removing a line already gone is ok: the person wanted it gone, and it is', async () => {
  fake.results = [[]]
  expect(await removeOrderItem({ id: 'gone' })).toEqual({ ok: true, data: undefined })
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
