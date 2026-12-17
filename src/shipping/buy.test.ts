import {
  BUSY,
  NOT_FOUND_YET,
  NOT_NOW,
  NOT_SAVED,
  NOT_SET_UP,
  NO_ANSWER,
  PRICE_CHANGED,
  UNSETTLED_MS,
  buyLabel,
  checkPurchase,
  type BuyDeps,
  type BuyShippo,
  type BuyStore,
  type Completion,
  type Row,
} from './buy'
import { ShippoError, type LabelRate, type Purchase, type Transaction } from './shippo'

// The buy rule with a store and a Shippo that are plain objects: what is written and what is asked, in order.

const NOW = new Date('2026-12-16T12:00:00Z')
const rate: LabelRate = { rateId: 'rate-1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD', estimatedDays: 5 }
const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1', state: 'success', trackingNumber: 'TRACK1', trackingUrl: 'https://carrier.test/t/TRACK1', labelUrl: 'https://shippo.test/l/1.pdf', mark: 'squarage-shipment:s1',
  rateId: 'rate-1', amountCents: 1210, carrier: 'UPS', service: 'Ground', trackingStatus: 'UNKNOWN', trackingDate: null, messages: [], ...over,
})

function setup(over: { shippo?: Partial<BuyShippo>; store?: Partial<BuyStore>; now?: Date } = {}) {
  const rows = new Map<string, Row & { done?: Completion }>()
  const log: string[] = []
  let ids = 0
  const store: BuyStore = {
    async begin(input) {
      if ([...rows.values()].some((row) => row.orderId === input.orderId && row.done === undefined)) return 'busy'
      rows.set(input.id, { id: input.id, orderId: input.orderId, carrier: input.carrier, service: input.service, shippoTransactionId: null, createdAt: NOW })
      log.push('begin')
      return 'began'
    },
    async release(id) {
      rows.delete(id)
      log.push('release')
    },
    async keepPending(id, transactionId) {
      rows.get(id)!.shippoTransactionId = transactionId
      log.push('pending')
    },
    async complete(done) {
      const row = rows.get(done.id)
      if (!row || row.done) return { done: false, emailId: null }
      row.done = done
      log.push('complete')
      return { done: true, emailId: done.emailId }
    },
    async load(id) {
      const row = rows.get(id)
      return row && !row.done ? row : null
    },
    ...over.store,
  }
  const shippo: BuyShippo = {
    ready: () => {},
    rate: async () => rate,
    purchase: async (input) => {
      log.push('purchase')
      return { kind: 'bought', transactions: [tx({ mark: `squarage-shipment:${input.shipmentId}` })] } satisfies Purchase
    },
    find: async () => ({ kind: 'absent' }),
    transaction: async () => tx(),
    ...over.shippo,
  }
  const deps: BuyDeps = { store, shippo, newId: () => `id-${++ids}`, now: () => over.now ?? NOW }
  return { deps, rows, log }
}
const press = (over: Partial<Parameters<typeof buyLabel>[0]> = {}) => ({ orderId: 'o1', rateId: 'rate-1', expectedCents: 1210, parcelCount: 1, emailCustomer: true, ...over })

describe('buying', () => {
  test('the row is written BEFORE Shippo is called, the purchase marked with its id, and the label saved with what Shippo charged', async () => {
    const { deps, rows, log } = setup()
    const answer = await buyLabel(press(), deps)
    expect(answer).toEqual({ ok: true, shipmentId: 'id-1', emailId: 'id-2' })
    expect(log).toEqual(['begin', 'purchase', 'complete'])
    expect(rows.get('id-1')?.done).toMatchObject({ trackingNumber: 'TRACK1', trackingUrl: 'https://carrier.test/t/TRACK1', labelUrl: 'https://shippo.test/l/1.pdf', transactionId: 'tx-1', costCents: 1210, emailId: 'id-2', carrier: 'UPS', service: 'Ground' })
  })

  test('unticked: no email row is asked for', async () => {
    const { deps, rows } = setup()
    const answer = await buyLabel(press({ emailCustomer: false }), deps)
    expect(answer).toMatchObject({ ok: true, emailId: null })
    expect(rows.get('id-1')?.done?.emailId).toBeNull()
  })

  test('a price that is not the one the person saw buys nothing and writes nothing', async () => {
    const { deps, log } = setup({ shippo: { rate: async () => ({ ...rate, amountCents: 1500 }) } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: PRICE_CHANGED })
    expect(log).toEqual([])
  })

  test('a second press while one is buying buys nothing', async () => {
    const { deps, log } = setup()
    // the first press is in flight: its row exists and Shippo has not answered
    let release!: () => void
    const held = new Promise<Purchase>((resolve) => (release = () => resolve({ kind: 'bought', transactions: [tx()] })))
    const first = buyLabel(press(), { ...deps, shippo: { ...deps.shippo, purchase: () => held } })
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = await buyLabel(press(), deps)
    expect(second).toEqual({ ok: false, message: BUSY })
    release()
    expect((await first).ok).toBe(true)
    expect(log.filter((line) => line === 'begin')).toHaveLength(1)
    expect(log.filter((line) => line === 'purchase')).toHaveLength(0) // the second deps' purchase was never called (the first one used its own)
  })

  test('an order that cannot get a label now (not paid, cancelled, not a carrier delivery) buys nothing', async () => {
    const { deps, log } = setup({ store: { begin: async () => 'ineligible' } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_NOW })
    expect(log).toEqual([])
  })

  test('a key the guard refuses stops before any row or call', async () => {
    const { deps, log } = setup({ shippo: { ready: () => { throw new ShippoError('refused') } } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_SET_UP })
    expect(log).toEqual([])
  })

  test('a rate Shippo does not know, or Shippo not answering, buys nothing', async () => {
    const gone = setup({ shippo: { rate: async () => { throw new ShippoError('rejected', 404) } } })
    expect(await buyLabel(press(), gone.deps)).toMatchObject({ ok: false, message: 'That price is no longer there. Get label prices again.' })
    const slow = setup({ shippo: { rate: async () => { throw new ShippoError('timeout') } } })
    expect(await buyLabel(press(), slow.deps)).toMatchObject({ ok: false, message: 'Shippo could not be asked. Nothing was bought. Try again.' })
    expect(gone.log.concat(slow.log)).toEqual([])
  })

  test('Shippo says the purchase failed: the row is released and Shippo\'s own words are shown', async () => {
    const { deps, rows, log } = setup({ shippo: { purchase: async () => ({ kind: 'failed', messages: ['The address could not be found by the carrier.'] }) } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: 'The address could not be found by the carrier.' })
    expect(rows.size).toBe(0)
    expect(log).toEqual(['begin', 'release'])
  })

  test.each([
    ['a time out', new ShippoError('timeout')],
    ['no answer', new ShippoError('network')],
    ['a 500', new ShippoError('server', 500)],
    ['an answer that is not a transaction', new ShippoError('malformed', 200)],
  ])('%s: the row STAYS, and the person is told to check again', async (_name, error) => {
    const { deps, rows, log } = setup({ shippo: { purchase: async () => { throw error } } })
    const answer = await buyLabel(press(), deps)
    expect(answer).toEqual({ ok: false, message: NO_ANSWER, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
    expect(log).toEqual(['begin'])
  })

  test('Shippo still making the label: the row stays with its transaction kept', async () => {
    const { deps, rows } = setup({ shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-9' }) } })
    expect(await buyLabel(press(), deps)).toMatchObject({ ok: false, unsettled: true })
    expect(rows.get('id-1')?.shippoTransactionId).toBe('tx-9')
  })

  test('bought but the database fails: the row stays buying, the money is not lost, and the words say so', async () => {
    const { deps, rows } = setup({ store: { complete: async () => { throw new Error('database down') } } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_SAVED, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('several boxes: every label is kept and the first transaction is the shipment\'s', async () => {
    const { deps, rows } = setup({
      shippo: { purchase: async () => ({ kind: 'bought', transactions: [tx(), tx({ id: 'tx-2', labelUrl: 'https://shippo.test/l/2.pdf', trackingNumber: 'TRACK2' })] }) },
    })
    await buyLabel(press({ parcelCount: 2 }), deps)
    const done = rows.get('id-1')!.done!
    expect(done.transactionId).toBe('tx-1')
    expect(JSON.parse(done.labelUrl!)).toEqual({ labels: ['https://shippo.test/l/1.pdf', 'https://shippo.test/l/2.pdf'], transactions: ['tx-1', 'tx-2'] })
  })
})

describe('checking again', () => {
  async function stuck(over: Parameters<typeof setup>[0] = {}) {
    const made = setup({ ...over, shippo: { purchase: async () => { throw new ShippoError('timeout') }, ...over.shippo } })
    await buyLabel(press(), made.deps)
    return made
  }

  test('the purchase is found by the row\'s id: the row is completed from Shippo\'s record', async () => {
    const asked: string[] = []
    const { deps, rows } = await stuck({ shippo: { find: async (id) => (asked.push(id), { kind: 'found', transactions: [tx({ id: 'tx-77', trackingNumber: 'LOST1' })] }) } })
    const answer = await checkPurchase('id-1', deps)
    expect(answer).toMatchObject({ ok: true, shipmentId: 'id-1', emailId: null })
    expect(asked).toEqual(['id-1'])
    expect(rows.get('id-1')?.done).toMatchObject({ transactionId: 'tx-77', trackingNumber: 'LOST1', costCents: 1210 })
  })

  test('not found, the whole list read, the row old enough: released', async () => {
    const later = new Date(NOW.getTime() + UNSETTLED_MS + 1000)
    const { deps, rows } = await stuck({ now: later })
    const answer = await checkPurchase('id-1', deps)
    expect(answer.ok).toBe(false)
    expect(rows.has('id-1')).toBe(false)
  })

  test('not found but the row is young: NOT released (a slow purchase may still land)', async () => {
    const { deps, rows } = await stuck()
    expect(await checkPurchase('id-1', deps)).toEqual({ ok: false, message: NOT_FOUND_YET, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('an unclear answer (the list cannot be read) is not "not found": the row stays, however old', async () => {
    const later = new Date(NOW.getTime() + 10 * UNSETTLED_MS)
    const { deps, rows } = await stuck({ now: later, shippo: { find: async () => { throw new ShippoError('server', 500) } } })
    expect(await checkPurchase('id-1', deps)).toEqual({ ok: false, message: NO_ANSWER, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('found, and Shippo says it failed: released with Shippo\'s words', async () => {
    const { deps, rows } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'failed', messages: ['No such address.'] })] }) } })
    expect(await checkPurchase('id-1', deps)).toEqual({ ok: false, message: 'No such address.' })
    expect(rows.has('id-1')).toBe(false)
  })

  test('found and still being made: the row stays', async () => {
    const { deps, rows } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'waiting' })] }) } })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: false, unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('a row whose transaction Shippo kept is read by its id, not searched for', async () => {
    const calls: string[] = []
    const { deps, rows } = await stuck({
      shippo: {
        purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }),
        transaction: async (id) => (calls.push(id), tx({ id })),
        find: async () => { throw new Error('must not search') },
      },
    })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
    expect(calls).toEqual(['tx-5'])
    expect(rows.get('id-1')?.done?.transactionId).toBe('tx-5')
  })

  test('a row that is not buying (already completed, or gone) has nothing to check', async () => {
    const { deps } = setup()
    await buyLabel(press(), deps)
    expect(await checkPurchase('id-1', deps)).toEqual({ ok: true, shipmentId: 'id-1', emailId: null })
    expect(await checkPurchase('nope', deps)).toEqual({ ok: true, shipmentId: 'nope', emailId: null })
  })

  test('checking twice buys nothing and completes once', async () => {
    const { deps, log } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx()] }) } })
    await checkPurchase('id-1', deps)
    await checkPurchase('id-1', deps)
    expect(log.filter((line) => line === 'complete')).toHaveLength(1)
    expect(log.filter((line) => line === 'purchase')).toHaveLength(0)
  })
})
