import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { requireSectionForAction } from '@/auth/access'
import { lockOrder, lockOrderOfShipment, orderOfShipment, stepAfterShipment, stepAfterUndelivered, stepAfterUnshipment } from '@/orders/statements'
import { addTrackingByHand, markHandedOff, markShipmentDelivered, refreshTracking, removeShipment, undoShipmentDelivered, voidLabel } from './shipActions'
import {
  addByHand, addByHandBatch, completeBought, deliverShipment, handOff, handOffBatch, keepPending, keepReleased, recordFound, releaseBuying, rememberRefunded, rememberSettled,
  notSentYet, rememberLabels, removeHandShipment, trackShipment, undoDelivered, voidShipment, withOrderStep,
} from './shipStatements'
import { getTransaction, listLabelsOf, refundLabel, type Transaction } from './shippo'

// THE ORDER'S STEP FOLLOWS ITS SHIPMENTS: every shipping batch that makes a shipment live, moves one or takes one
// back ends with the orders' own step statement, behind the order's lock and LAST, so no answer an action reads by
// position shifts. One test for each batch: its statements, and the action reading the write's answer at index 1.
// The statements themselves are held against the rules on a real database by tests/e2e/order-steps.spec.ts.

vi.mock('@/auth/access', () => ({ AccessError: class extends Error {}, requireSectionForAction: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/mail/orderMailLive', () => ({ sendRow: vi.fn() }))
const live = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[][], executed: [] as unknown[], batches: [] as unknown[][], batchAnswers: [] as { rows: Record<string, unknown>[] }[][] }))
vi.mock('./shipLive', () => ({
  database: vi.fn(() => ({ execute: async (statement: unknown) => (live.executed.push(statement), { rows: live.rows.shift() ?? [] }) })),
  batch: vi.fn(async (statements: unknown[]) => (live.batches.push(statements), live.batchAnswers.shift() ?? [])),
  ensureShippedEmail: vi.fn(),
  liveBuyDeps: vi.fn(() => ({})),
  sendAfterResponse: vi.fn(),
}))
vi.mock('./shippo', async (actual) => ({ ...(await actual<typeof import('./shippo')>()), getTransaction: vi.fn(), refundLabel: vi.fn(), listLabelsOf: vi.fn() }))

const dialect = new PgDialect()
const said = (statement: unknown) => dialect.sqlToQuery(statement as SQL)
const same = (got: unknown, want: SQL) => expect(said(got)).toEqual(said(want))
const forward = stepAfterShipment('o1')
const back = stepAfterUnshipment('o1')
const undelivered = stepAfterUndelivered('o1')
const forwardOf = (shipmentId: string) => stepAfterShipment(orderOfShipment(shipmentId))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireSectionForAction).mockResolvedValue({ id: 'u1', email: 'a@b.test', name: 'A', role: 'admin' })
  live.rows = []
  live.executed = []
  live.batches = []
  live.batchAnswers = []
  // Shippo's own list of a shipment's labels (a void reads it first): the one label asked for
  vi.mocked(listLabelsOf).mockImplementation(async (id) => [tx({ id })])
})

const order = (over: Record<string, unknown> = {}) => [{ delivery: 'shipping', paid: true, cancelled: false, refunded: false, customer_name: 'P', ship_to: null, shipping_service: null, checkout_id: null, ...over }]
const shipment = (over: Record<string, unknown> = {}) => [{ id: 's1', order_id: 'o1', status: 'shipped', shippo_transaction_id: 'tx-1', label_url: null, ...over }]
const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1', state: 'success', trackingNumber: 'T1', trackingUrl: null, labelUrl: null, mark: '', rateId: null, amountCents: null, carrier: null, service: null, trackingStatus: null, trackingDate: null, messages: [], word: 'SUCCESS', ...over,
})

test('the two statements differ, and found from a shipment they name no order id', () => {
  expect(said(forward).sql).not.toBe(said(back).sql)
  expect(said(forward).params).toContain('o1')
  expect(said(forwardOf('s1')).params).not.toContain('o1')
  expect(said(forwardOf('s1')).sql).toContain('(select s.order_id from shipments s where s.id = $')
  expect(said(lockOrderOfShipment('s1')).sql).toMatch(/^select o\.id from orders o where o\.id = \(select s\.order_id from shipments s where s\.id = \$1\) for update$/)
})

describe('a label bought (the purchase completed)', () => {
  const bought = { id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: 'T1', trackingUrl: null, labelUrl: null, transactionId: 'tx-1', costCents: 1200, emailId: null }

  test('the batch: the shipment\'s order locked, the completion (index 1), the step forward, last', () => {
    const batch = withOrderStep('s1', completeBought(bought))
    expect(batch).toHaveLength(3)
    same(batch[0], lockOrderOfShipment('s1'))
    same(batch[1], completeBought(bought))
    same(batch[2], forwardOf('s1'))
  })

  test('the live store sends that batch and reads the completion\'s own answer at index 1', async () => {
    vi.resetModules()
    const sent: unknown[][] = []
    vi.doMock('./shipLive', async () => await vi.importActual<typeof import('./shipLive')>('./shipLive'))
    vi.doMock('@/db', () => ({
      db: {
        execute: (statement: unknown) => statement,
        batch: async (statements: unknown[]) => (sent.push(statements), [{ rows: [{ id: 'o1' }] }, { rows: [{ done: 1, queued: 1 }] }, { rows: [{ step: 'shipped' }] }]),
      },
    }))
    const { liveBuyStore } = await import('./shipLive')
    expect(await liveBuyStore.complete({ ...bought, emailId: 'e1' })).toEqual({ done: true, emailId: 'e1' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveLength(3)
    // (the modules were loaded again, so the statements are compared as text)
    expect(said(sent[0][2]).sql).toBe(said(forwardOf('s1')).sql)
    expect(said(sent[0][2]).params).toEqual(said(forwardOf('s1')).params)
    vi.doUnmock('@/db')
    vi.doUnmock('./shipLive')
    vi.resetModules()
  })
})

describe('tracking added by hand', () => {
  const input = { id: 's1', orderId: 'o1', carrier: 'UPS', trackingNumber: '1Z', trackingUrl: null, emailId: null }

  test('the batch: the order locked, the insert (index 1), the step forward, last', () => {
    const batch = addByHandBatch(input)
    expect(batch).toHaveLength(3)
    same(batch[0], lockOrder('o1'))
    same(batch[1], addByHand(input))
    same(batch[2], forward)
  })

  test('the action reads the insert\'s answer at index 1, whatever the step answered', async () => {
    live.rows = [order()]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ added: 1, queued: 0 }] }, { rows: [{ step: 'shipped' }] }]]
    expect(await addTrackingByHand({ orderId: 'o1', carrier: 'UPS', trackingNumber: '1Z', trackingUrl: '', emailCustomer: false })).toEqual({ ok: true, data: undefined })
    same(live.batches[0].at(-1), forward)
    // refused (the same number again): the insert's zero decides, though the step statement answered a row
    live.rows = [order()]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ added: 0, queued: 0 }] }, { rows: [{ step: 'shipped' }] }]]
    expect((await addTrackingByHand({ orderId: 'o1', carrier: 'UPS', trackingNumber: '1Z', trackingUrl: '', emailCustomer: false })).ok).toBe(false)
  })
})

describe('a label voided', () => {
  test('the batch: the order locked, the void (index 1), its email ended, the step back, last', () => {
    const batch = voidShipment('o1', 's1', null)
    expect(batch).toHaveLength(4)
    same(batch[0], lockOrder('o1'))
    expect(said(batch[1]).sql).toContain("update shipments set status = 'voided'")
    expect(said(batch[2]).sql).toContain('update order_emails')
    same(batch[3], back)
  })

  test('the action sends it once Shippo accepts the refund; a refund that is refused sends nothing, so the step stays', async () => {
    live.rows = [shipment()]
    vi.mocked(getTransaction).mockResolvedValue(tx())
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'accepted' })
    expect(await voidLabel({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(live.batches).toHaveLength(1)
    same(live.batches[0].at(-1), back)

    live.batches = []
    live.rows = [shipment()]
    vi.mocked(refundLabel).mockResolvedValue({ kind: 'refused', messages: ['The label was scanned.'] })
    expect((await voidLabel({ shipmentId: 's1' })).ok).toBe(false)
    expect(live.batches).toEqual([])
    for (const statement of live.executed) expect(said(statement).sql).not.toContain('update orders')
  })
})

describe('Undo delivered on a Shippo label', () => {
  test('the batch: the order locked, the shipment back to where it was (index 1), the step back with it, last, whichever of the four it goes back to', () => {
    for (const to of [undefined, 'shipped', 'in_transit', 'returned', 'failure'] as const) {
      const batch = undoDelivered('o1', 's1', to)
      expect(batch).toHaveLength(3)
      same(batch[0], lockOrder('o1'))
      expect(said(batch[1]).sql).toContain('update shipments set status = $1, delivered_at = null')
      expect(said(batch[1]).params[0]).toBe(to ?? 'shipped')
      same(batch[2], undelivered)
    }
  })

  test('the action sends it, and reads the shipment\'s answer at index 1 whatever the step answered', async () => {
    live.rows = [shipment({ status: 'delivered' })]
    live.batchAnswers = [[{ rows: [{ id: 'o1' }] }, { rows: [{ id: 's1' }] }, { rows: [{ step: 'shipped' }] }]]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    expect(live.batches).toHaveLength(1)
    same(live.batches[0].at(-1), undelivered)
    // the shipment did not change (undone in another tab): refused, even if the step statement answered
    live.rows = [shipment({ status: 'delivered' })]
    live.batchAnswers = [[{ rows: [{ id: 'o1' }] }, { rows: [] }, { rows: [{ step: 'shipped' }] }]]
    expect(await undoShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: false, message: 'Nothing changed. Look at the shipment again.' })
  })

  test('its own statement: only an order handed over, with a live shipment that has not arrived, goes back out; a void or a removal never sends it', () => {
    const { sql } = said(undelivered)
    expect(sql).toContain("case o.delivery when 'shipping' then 'shipped' when 'pickup' then 'ready_for_pickup' else 'built' end")
    expect(sql).toContain("s.status not in ('buying', 'voided') and s.delivered_at is null and s.status <> 'delivered'")
    expect(sql).not.toBe(said(back).sql)
    expect(sql).not.toBe(said(forward).sql)
    for (const batch of [voidShipment('o1', 's1'), removeHandShipment('o1', 's1')]) same(batch.at(-1), back)
  })
})

describe('tracking removed, a delivery undone (a shipment with no label)', () => {
  test('the batch: the order locked, the row voided (index 1), its email ended, the step back, last', () => {
    const batch = removeHandShipment('o1', 's1')
    expect(batch).toHaveLength(4)
    same(batch[0], lockOrder('o1'))
    expect(said(batch[1]).sql).toContain("update shipments set status = 'voided'")
    same(batch[3], back)
  })

  test('the action sends it', async () => {
    live.rows = [shipment({ shippo_transaction_id: null })]
    expect(await removeShipment({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    same(live.batches[0].at(-1), back)
  })
})

describe('Mark delivered, on a shipment', () => {
  test('the batch: the shipment\'s order locked, the row (index 1), the step forward, last', () => {
    const batch = withOrderStep('s1', deliverShipment('s1'))
    same(batch[0], lockOrderOfShipment('s1'))
    same(batch[1], deliverShipment('s1'))
    same(batch[2], forwardOf('s1'))
  })

  test('the action reads the row\'s answer at index 1: none there is a refusal, whatever the step answered', async () => {
    live.batchAnswers = [[{ rows: [{ id: 'o1' }] }, { rows: [{ id: 's1' }] }, { rows: [] }]]
    expect(await markShipmentDelivered({ shipmentId: 's1' })).toEqual({ ok: true, data: undefined })
    same(live.batches[0].at(-1), forwardOf('s1'))
    live.batchAnswers = [[{ rows: [{ id: 'o1' }] }, { rows: [] }, { rows: [{ step: 'delivered' }] }]]
    live.rows = [shipment({ status: 'voided' })]
    expect((await markShipmentDelivered({ shipmentId: 's1' })).ok).toBe(false)
  })
})

describe('Mark delivered / Mark picked up, a local delivery or a pickup', () => {
  const input = { id: 's1', orderId: 'o1', delivery: 'pickup' as const, service: 'Pickup' }

  test('the batch: the order locked, the row (index 1), the step forward, last', () => {
    const batch = handOffBatch(input)
    expect(batch).toHaveLength(3)
    same(batch[0], lockOrder('o1'))
    same(batch[1], handOff(input))
    same(batch[2], forward)
  })

  test.each(['pickup', 'local_delivery'])('the action (%s) reads the row\'s answer at index 1', async (delivery) => {
    live.rows = [order({ delivery })]
    live.batchAnswers = [[{ rows: [] }, { rows: [{ id: 's1' }] }, { rows: [] }]]
    expect(await markHandedOff({ orderId: 'o1' })).toEqual({ ok: true, data: undefined })
    same(live.batches[0].at(-1), forward)
    live.rows = [order({ delivery })]
    live.batchAnswers = [[{ rows: [] }, { rows: [] }, { rows: [{ step: 'picked_up' }] }]]
    expect(await markHandedOff({ orderId: 'o1' })).toEqual({ ok: false, message: 'That is marked already.' })
  })
})

describe('the carrier\'s word (Refresh tracking)', () => {
  test('the batch: the shipment\'s order locked, the row moved, the step forward, last', () => {
    const batch = withOrderStep('s1', trackShipment('s1', 'delivered', null))
    same(batch[0], lockOrderOfShipment('s1'))
    same(batch[2], forwardOf('s1'))
  })

  test('the action sends it when the carrier said something; no news sends nothing', async () => {
    live.rows = [shipment()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'DELIVERED' }))
    expect(await refreshTracking({ shipmentId: 's1' })).toEqual({ ok: true, data: { message: 'Delivered.' } })
    expect(live.batches).toHaveLength(1)
    same(live.batches[0].at(-1), forwardOf('s1'))
    live.batches = []
    live.rows = [shipment()]
    vi.mocked(getTransaction).mockResolvedValue(tx({ trackingStatus: 'UNKNOWN' }))
    await refreshTracking({ shipmentId: 's1' })
    expect(live.batches).toEqual([])
  })
})

test('what moves nothing: an attempt released or dropped, a purchase still pending, a label found for a released attempt, a part of a void, a refund settled, labels read again: none writes the order, and none changes whether a shipment is live or arrived', () => {
  const facts = { costCents: null, carrier: null, service: null, trackingNumber: null, trackingUrl: null }
  const all = [releaseBuying('s1'), keepPending('s1', 'tx-1'), keepReleased('s1', null, '{}'), recordFound('s1', '{}', 'tx-1', facts), rememberRefunded('s1', '{}'), rememberRefunded('s1', '{}', true), rememberSettled('s1', '{}'), rememberLabels('s1', '{}', null)]
  for (const statement of all) expect(said(statement).sql).not.toMatch(/update orders|orders o set/)
  // the single statements with no batch: they write the stored labels only, never a status or a delivered day
  for (const statement of [rememberRefunded('s1', '{}'), rememberRefunded('s1', '{}', true), rememberSettled('s1', '{}'), rememberLabels('s1', '{}', null), recordFound('s1', '{}', 'tx-1', facts)]) {
    expect(said(statement).sql).not.toMatch(/set status|, status =|delivered_at =/)
  }
})

test('a shipment being bought, voided or released is not live to either statement, so it never moves the order', () => {
  for (const statement of [forward, back]) expect(said(statement).sql).toContain("s.status not in ('buying', 'voided')")
})

test('Waiting to ship leaves out an order whose own step says it left: shipped or delivered by hand has no shipment row; a local delivery has no Shipped, so its leftover one still waits', () => {
  const text = said(notSentYet).sql.replace(/\s+/g, ' ')
  const rank = "(case coalesce(o.step, 'placed') when 'placed' then 0 when 'in_production' then 1 when 'built' then 2 when 'shipped' then 3 when 'ready_for_pickup' then 3 else 4 end)"
  expect(text).toBe(`(case when o.delivery = 'local_delivery' and ${rank} = 3 then 2 else ${rank} end) < 3`)
})
