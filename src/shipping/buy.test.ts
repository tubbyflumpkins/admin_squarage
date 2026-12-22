import {
  ADDRESS_CHANGED,
  ALREADY_USED,
  BOXES_CHANGED,
  WRONG_ORDER,
  USPS_NEEDS_EMAIL,
  refusalWords,
  BUSY,
  CHANGED,
  NOT_FOUND_OLD,
  NOT_FOUND_YET,
  NOT_NOW,
  NOT_SAVED,
  NOT_SET_UP,
  NO_ANSWER,
  PRICE_CHANGED,
  REFUSED_BEFORE,
  RELEASE_AFTER_MS,
  STALE,
  TOO_YOUNG,
  buyLabel,
  checkPurchase,
  checkReleased,
  releaseUnconfirmed,
  type BuyDeps,
  type BuyInput,
  type BuyShippo,
  type BuyStore,
  type Completion,
  type Row,
} from './buy'
import { orderMark } from './labels'
import { ShippoError, type LabelRate, type Purchase, type ShippoShipment, type Transaction } from './shippo'

// The buy rule with a store and a Shippo that are plain objects: what is written and what is asked, in order.

const NOW = new Date('2026-12-16T12:00:00Z')
const LATER = new Date(NOW.getTime() + RELEASE_AFTER_MS + 1000)
const rate: LabelRate = { rateId: 'rate-1', shipmentId: 'shp-1', carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 1210, currency: 'USD', estimatedDays: 5 }
const TO = { name: 'Pat', street1: '2 Test Ave', street2: '', city: 'Austin', state: 'TX', zip: '78701' }
const BOX = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const held = (over: Partial<ShippoShipment> = {}): ShippoShipment => ({ mark: orderMark('o1'), to: TO, parcels: [BOX], ...over })
const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1', state: 'success', trackingNumber: 'TRACK1', trackingUrl: 'https://carrier.test/t/TRACK1', labelUrl: 'https://shippo.test/l/1.pdf', mark: 'squarage-shipment:s1',
  rateId: 'rate-1', amountCents: 1210, carrier: 'UPS', service: 'Ground', trackingStatus: 'UNKNOWN', trackingDate: null, messages: [], word: 'SUCCESS', ...over,
})

function setup(over: { shippo?: Partial<BuyShippo>; store?: Partial<BuyStore>; now?: Date } = {}) {
  const rows = new Map<string, Row & { done?: Completion; kept?: { transactionId: string | null; labelUrl: string } }>()
  const log: string[] = []
  const found: { costCents: number | null; carrier: string | null; service: string | null; trackingNumber: string | null; trackingUrl: string | null }[] = []
  let ids = 0
  const store: BuyStore = {
    async begin(input) {
      if ([...rows.values()].some((row) => row.orderId === input.orderId && row.done === undefined)) return 'busy'
      rows.set(input.id, { id: input.id, orderId: input.orderId, carrier: input.carrier, service: input.service, shippoTransactionId: null, createdAt: NOW })
      log.push(`begin known=${input.known}`)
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
    async keepReleased(id, transactionId, labelUrl) {
      const row = rows.get(id)
      if (!row || row.done || row.kept) return false
      row.kept = { transactionId, labelUrl }
      row.labelUrl = labelUrl
      log.push('kept')
      return true
    },
    async loadReleased(id) {
      const row = rows.get(id)
      return row?.kept ? row : null
    },
    async recordFound(id, labelUrl, transactionId, facts) {
      const row = rows.get(id)!
      found.push(facts)
      row.labelUrl = labelUrl
      row.shippoTransactionId = transactionId
      log.push('found')
      return true
    },
    async queueEmail(_shipmentId, emailId) {
      log.push('queueEmail')
      return emailId
    },
    async load(id) {
      const row = rows.get(id)
      return row && !row.done && !row.kept ? row : null
    },
    ...over.store,
  }
  const shippo: BuyShippo = {
    ready: () => {},
    rate: async () => rate,
    shipment: async () => held(),
    rateTransactions: async () => [],
    purchase: async (input) => {
      log.push(`purchase boxes=${input.parcelCount}`)
      return { kind: 'bought', transactions: [tx({ mark: `squarage-shipment:${input.shipmentId}` })] } satisfies Purchase
    },
    find: async () => ({ kind: 'absent' }),
    transaction: async () => [tx()],
    rateInfo: async () => ({ amountCents: 1210, parcelCount: 1 }),
    ...over.shippo,
  }
  const deps: BuyDeps = { store, shippo, newId: () => `id-${++ids}`, now: () => over.now ?? NOW }
  return { deps, rows, log, found }
}
const BY = 'user-1'
const press = (over: Partial<BuyInput> = {}): BuyInput => ({ orderId: 'o1', rateId: 'rate-1', expectedCents: 1210, expected: { to: TO, parcels: [BOX] }, known: 0, emailCustomer: true, studioEmail: true, ...over })

describe('buying', () => {
  test('the row is written BEFORE Shippo is called, the boxes are Shippo\'s count, and the label is saved with what Shippo charged', async () => {
    const { deps, rows, log } = setup()
    expect(await buyLabel(press(), deps)).toEqual({ ok: true, shipmentId: 'id-1', emailId: 'id-2', outcome: 'saved' })
    expect(log).toEqual(['begin known=0', 'purchase boxes=1', 'complete'])
    expect(rows.get('id-1')?.done).toMatchObject({ trackingNumber: 'TRACK1', labelUrl: 'https://shippo.test/l/1.pdf', transactionId: 'tx-1', costCents: 1210, emailId: 'id-2' })
  })

  test('the number of boxes sent to the purchase is the shipment\'s own, whatever the press says', async () => {
    const two = { mark: orderMark('o1'), to: TO, parcels: [BOX, BOX] }
    const { deps, log } = setup({ shippo: { shipment: async () => two } })
    await buyLabel(press({ expected: { to: TO, parcels: [BOX, BOX] } }), deps)
    expect(log).toContain('purchase boxes=2')
  })

  test('unticked: no email row is asked for', async () => {
    const { deps, rows } = setup()
    expect(await buyLabel(press({ emailCustomer: false }), deps)).toMatchObject({ ok: true, emailId: null })
    expect(rows.get('id-1')?.done?.emailId).toBeNull()
  })

  test('a price that is not the one the person saw buys nothing and writes nothing', async () => {
    const { deps, log } = setup({ shippo: { rate: async () => ({ ...rate, amountCents: 1500 }) } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: PRICE_CHANGED })
    expect(log).toEqual([])
  })

  describe('the rate must be this order\'s, as it is now (C1)', () => {
    test.each([
      ['another order\'s quote', held({ mark: orderMark('o2') }), WRONG_ORDER],
      ['a quote with no mark', held({ mark: '' }), WRONG_ORDER],
      ['an address changed since (street)', held({ to: { ...TO, street1: '1 Old St' } }), ADDRESS_CHANGED],
      ['an address changed since (zip)', held({ to: { ...TO, zip: '90012' } }), ADDRESS_CHANGED],
      ['an address changed since (name)', held({ to: { ...TO, name: 'Someone Else' } }), ADDRESS_CHANGED],
      ['a line 2 added', held({ to: { ...TO, street2: 'Apt 9' } }), ADDRESS_CHANGED],
      ['boxes that differ (a weight)', held({ parcels: [{ ...BOX, weightLb: 36 }] }), BOXES_CHANGED],
      ['boxes that differ (a size)', held({ parcels: [{ ...BOX, lengthIn: 41 }] }), BOXES_CHANGED],
      ['a box more', held({ parcels: [BOX, BOX] }), BOXES_CHANGED],
      ['a box fewer', held({ parcels: [] }), BOXES_CHANGED],
    ])('%s buys nothing, writes nothing, and says which part changed', async (_name, shipment, message) => {
      const { deps, log } = setup({ shippo: { shipment: async () => shipment } })
      expect(await buyLabel(press(), deps)).toEqual({ ok: false, message })
      expect(log).toEqual([])
    })

    test('a tall box (18 x 18 x 34) comes back from Shippo longest first (34 x 18 x 18, as numbers) and still matches; so do boxes in another order (F1)', async () => {
      const tall = { lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }
      const back = { lengthIn: 34.0, widthIn: 18.0, heightIn: 18.0, weightLb: 22.0 }
      const { deps } = setup({ shippo: { shipment: async () => held({ parcels: [back] }) } })
      expect((await buyLabel(press({ expected: { to: TO, parcels: [tall] } }), deps)).ok).toBe(true)
      const wide = { lengthIn: 12, widthIn: 20, heightIn: 8, weightLb: 5 }
      const twoBack = [{ lengthIn: 20, widthIn: 12, heightIn: 8, weightLb: 5 }, back]
      const two = setup({ shippo: { shipment: async () => held({ parcels: twoBack }) } })
      expect((await buyLabel(press({ expected: { to: TO, parcels: [tall, wide] } }), two.deps)).ok).toBe(true)
      // a different box is still refused
      const other = setup({ shippo: { shipment: async () => held({ parcels: [{ ...back, lengthIn: 35 }] }) } })
      expect(await buyLabel(press({ expected: { to: TO, parcels: [tall] } }), other.deps)).toEqual({ ok: false, message: BOXES_CHANGED })
    })

    test('the same address typed with other spacing and capitals still matches', async () => {
      const { deps } = setup({ shippo: { shipment: async () => held({ to: { ...TO, street1: ' 2  TEST ave ', city: 'austin' } }) } })
      expect((await buyLabel(press(), deps)).ok).toBe(true)
    })

    test('a rate with no shipment named is refused', async () => {
      const { deps, log } = setup({ shippo: { rate: async () => ({ ...rate, shipmentId: null }) } })
      expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: CHANGED })
      expect(log).toEqual([])
    })

    test('a rate that already has a transaction at Shippo is not bought again', async () => {
      const { deps, log } = setup({ shippo: { rateTransactions: async () => [tx()] } })
      expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: ALREADY_USED })
      expect(log).toEqual([])
    })

    test('a rate whose only transactions are ones Shippo refused (a carrier\'s plain refusal) has nothing to check: the words say to get prices again (review 2, m12)', async () => {
      const { deps, log } = setup({ shippo: { rateTransactions: async () => [tx({ state: 'failed', word: 'ERROR', labelUrl: null, trackingNumber: null })] } })
      expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: REFUSED_BEFORE })
      expect(REFUSED_BEFORE).toBe('Shippo refused this price before. Get label prices again.')
      expect(log).toEqual([])
      // one made (or being made) among the refused ones is still "already used": that one is checked
      const mixed = setup({ shippo: { rateTransactions: async () => [tx({ state: 'failed', word: 'ERROR' }), tx({ id: 'tx-2', state: 'waiting', word: 'WAITING' })] } })
      expect(await buyLabel(press(), mixed.deps)).toEqual({ ok: false, message: ALREADY_USED })
    })

    test('Shippo not answering on the way buys nothing', async () => {
      for (const failing of [{ shipment: async () => { throw new ShippoError('timeout') } }, { rateTransactions: async () => { throw new ShippoError('server', 500) } }]) {
        const { deps, log } = setup({ shippo: failing })
        expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: 'Shippo could not be asked. Nothing was bought. Try again.' })
        expect(log).toEqual([])
      }
    })
  })

  test('the live shipments the page showed are sent to the insert, and a page that is out of date writes nothing', async () => {
    const { deps, log } = setup({ store: { begin: async () => 'stale' } })
    expect(await buyLabel(press({ known: 0 }), deps)).toEqual({ ok: false, message: STALE })
    expect(log).toEqual([])
    const ok = setup()
    await buyLabel(press({ known: 1 }), ok.deps)
    expect(ok.log[0]).toBe('begin known=1')
  })

  test('the address is tested again inside the insert: one that changed in the window buys nothing and says so (N1)', async () => {
    const { deps, log } = setup({ store: { begin: async () => 'changed' } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: ADDRESS_CHANGED })
    expect(log).toEqual([])
  })

  test('the address the press compared with Shippo is what the insert is handed', async () => {
    const seen: unknown[] = []
    const { deps } = setup({ store: { begin: async (input) => (seen.push(input.to), 'busy') } })
    await buyLabel(press(), deps)
    expect(seen).toEqual([TO])
  })

  test('a USPS rate with no studio email is refused before Shippo is called (F3); another carrier is not', async () => {
    const usps = { ...rate, carrier: 'USPS', service: 'Priority Mail' }
    const refused = setup({ shippo: { rate: async () => usps } })
    expect(await buyLabel(press({ studioEmail: false }), refused.deps)).toEqual({ ok: false, message: USPS_NEEDS_EMAIL })
    expect(refused.log).toEqual([])
    expect((await buyLabel(press({ studioEmail: false }), setup().deps)).ok).toBe(true)
    expect((await buyLabel(press({ studioEmail: true }), setup({ shippo: { rate: async () => usps } }).deps)).ok).toBe(true)
  })

  test('a carrier that is not switched on is said in the studio\'s words first, Shippo\'s sentence under it (F2); any other refusal is Shippo\'s words alone', async () => {
    const sentence = 'The UPS account is not yet registered. Please register via webapp at https://apps.goshippo.com/settings/carriers by clicking on "Activate Account" for UPS.'
    const { deps } = setup({ shippo: { purchase: async () => ({ kind: 'failed', messages: [sentence] }) } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: `UPS is not switched on in Shippo yet. Switch it on in Shippo's carrier settings, or pick another service.\n${sentence}` })
    expect(refusalWords('FedEx', ['Account is not set up. Activate Account first.'])).toMatch(/^FedEx is not switched on in Shippo yet\./)
    expect(refusalWords('UPS', ['Recipient address invalid: Address not found.'])).toBe('Recipient address invalid: Address not found.')
  })

  test('a second press while one is buying buys nothing', async () => {
    const { deps, log } = setup()
    let release!: () => void
    const heldPurchase = new Promise<Purchase>((resolve) => (release = () => resolve({ kind: 'bought', transactions: [tx()] })))
    const first = buyLabel(press(), { ...deps, shippo: { ...deps.shippo, purchase: () => heldPurchase } })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: BUSY })
    release()
    expect((await first).ok).toBe(true)
    expect(log.filter((line) => line.startsWith('begin'))).toHaveLength(1)
  })

  test('an order that cannot get a label now (not paid, cancelled, refunded, not a carrier delivery) buys nothing', async () => {
    const { deps, log } = setup({ store: { begin: async () => 'ineligible' } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_NOW })
    expect(log).toEqual([])
  })

  test('a key the guard refuses stops before any row or call', async () => {
    const { deps, log } = setup({ shippo: { ready: () => { throw new ShippoError('refused') } } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_SET_UP })
    expect(NOT_SET_UP).toBe('Shippo is not set up yet.')
    expect(log).toEqual([])
  })

  test('a rate Shippo does not know buys nothing', async () => {
    const { deps, log } = setup({ shippo: { rate: async () => { throw new ShippoError('rejected', 404) } } })
    expect(await buyLabel(press(), deps)).toMatchObject({ ok: false, message: 'That price is no longer there. Get label prices again.' })
    expect(log).toEqual([])
  })

  test('Shippo says the purchase failed: the row is released and Shippo\'s own words are shown', async () => {
    const { deps, rows, log } = setup({ shippo: { purchase: async () => ({ kind: 'failed', messages: ['The address could not be found by the carrier.'] }) } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: 'The address could not be found by the carrier.' })
    expect(rows.size).toBe(0)
    expect(log).toEqual(['begin known=0', 'release'])
  })

  test.each([
    ['a time out', new ShippoError('timeout')],
    ['no answer', new ShippoError('network')],
    ['a 500', new ShippoError('server', 500)],
    ['a 408 or 409', new ShippoError('rejected', 409)],
    ['an answer that is not a transaction', new ShippoError('malformed', 200)],
  ])('%s: the row STAYS, and the person is told to check again', async (_name, error) => {
    const { deps, rows } = setup({ shippo: { purchase: async () => { throw error } } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NO_ANSWER, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('Shippo still making the label: the row stays with its transaction kept', async () => {
    const { deps, rows } = setup({ shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-9' }) } })
    expect(await buyLabel(press(), deps)).toMatchObject({ ok: false, unsettled: true })
    expect(rows.get('id-1')?.shippoTransactionId).toBe('tx-9')
  })

  test('bought but the database fails: the row stays buying, and the words say so', async () => {
    const { deps, rows } = setup({ store: { complete: async () => { throw new Error('database down') } } })
    expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: NOT_SAVED, shipmentId: 'id-1', unsettled: true })
    expect(rows.has('id-1')).toBe(true)
  })

  test('a Check again that completed the row first does not cost the press its email: it is queued after', async () => {
    const { deps, log } = setup({ store: { complete: async () => ({ done: false, emailId: null }) } })
    const answer = await buyLabel(press(), deps)
    expect(answer).toEqual({ ok: true, shipmentId: 'id-1', emailId: 'id-2', outcome: 'saved' })
    expect(log).toContain('queueEmail')
  })

  test('several labels: every label is kept with the number of boxes, and the first transaction is the shipment\'s', async () => {
    const two = { mark: orderMark('o1'), to: TO, parcels: [BOX, BOX] }
    const { deps, rows } = setup({
      shippo: { shipment: async () => two, purchase: async () => ({ kind: 'bought', transactions: [tx(), tx({ id: 'tx-2', labelUrl: 'https://shippo.test/l/2.pdf', trackingNumber: 'TRACK2' })] }) },
    })
    await buyLabel(press({ expected: { to: TO, parcels: [BOX, BOX] } }), deps)
    const done = rows.get('id-1')!.done!
    expect(done.transactionId).toBe('tx-1')
    expect(JSON.parse(done.labelUrl!)).toEqual({ labels: ['https://shippo.test/l/1.pdf', 'https://shippo.test/l/2.pdf'], transactions: ['tx-1', 'tx-2'], boxes: 2 })
  })

  test('fewer labels than boxes is stored with the box count, so the card can say so', async () => {
    const three = { mark: orderMark('o1'), to: TO, parcels: [BOX, BOX, BOX] }
    const { deps, rows } = setup({ shippo: { shipment: async () => three, purchase: async () => ({ kind: 'bought', transactions: [tx(), tx({ id: 'tx-2', labelUrl: 'https://shippo.test/l/2.pdf' })] }) } })
    await buyLabel(press({ expected: { to: TO, parcels: [BOX, BOX, BOX] } }), deps)
    expect(JSON.parse(rows.get('id-1')!.done!.labelUrl!)).toMatchObject({ transactions: ['tx-1', 'tx-2'], boxes: 3 })
  })

  test('several transactions with no label address that survived are still all kept (the void needs every id)', async () => {
    const { deps, rows } = setup({
      shippo: { shipment: async () => held({ parcels: [BOX, BOX] }), purchase: async () => ({ kind: 'bought', transactions: [tx({ labelUrl: null }), tx({ id: 'tx-2', labelUrl: null })] }) },
    })
    await buyLabel(press({ expected: { to: TO, parcels: [BOX, BOX] } }), deps)
    expect(JSON.parse(rows.get('id-1')!.done!.labelUrl!)).toMatchObject({ labels: [], transactions: ['tx-1', 'tx-2'] })
  })
})

describe('checking again', () => {
  async function stuck(over: Parameters<typeof setup>[0] = {}) {
    const made = setup({ ...over, shippo: { purchase: async () => { throw new ShippoError('timeout') }, ...over.shippo } })
    await buyLabel(press(), made.deps)
    return made
  }

  test('the purchase is found by the row\'s id: the row is completed from Shippo\'s record, with its cost', async () => {
    const asked: string[] = []
    const { deps, rows } = await stuck({ shippo: { find: async (id) => (asked.push(id), { kind: 'found', transactions: [tx({ id: 'tx-77', trackingNumber: 'LOST1' })] }) } })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true, shipmentId: 'id-1', emailId: null })
    expect(asked).toEqual(['id-1'])
    expect(rows.get('id-1')?.done).toMatchObject({ transactionId: 'tx-77', trackingNumber: 'LOST1', costCents: 1210 })
  })

  test('NOT FOUND NEVER RELEASES a row on a check: young, old, or very old, it stays buying and the order stays busy', async () => {
    for (const now of [NOW, LATER, new Date(NOW.getTime() + 100 * RELEASE_AFTER_MS)]) {
      const { deps, rows } = await stuck({ now })
      const answer = await checkPurchase('id-1', deps)
      expect(answer).toMatchObject({ ok: false, unsettled: true })
      expect(rows.has('id-1')).toBe(true)
      expect(await buyLabel(press(), deps)).toEqual({ ok: false, message: BUSY })
    }
  })

  test('the words of a check: young says to check later, 30 minutes on says it can be released', async () => {
    expect(await checkPurchase('id-1', (await stuck()).deps)).toMatchObject({ message: NOT_FOUND_YET })
    expect(await checkPurchase('id-1', (await stuck({ now: LATER })).deps)).toMatchObject({ message: NOT_FOUND_OLD })
  })

  test('an unclear answer (the list cannot be read) keeps the row', async () => {
    const { deps, rows } = await stuck({ now: LATER, shippo: { find: async () => { throw new ShippoError('server', 500) } } })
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

  test('found and given back already: the row completes as VOIDED, with its cost, and queues no email (I6)', async () => {
    const { deps, rows } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'refunded' })] }) } })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
    expect(rows.get('id-1')?.done).toMatchObject({ voided: true, costCents: 1210, emailId: null })
  })

  test('found with a refund that was REJECTED: the label stands, so the row completes as a made label, never as refunded', async () => {
    const { deps, rows } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'refund_rejected', word: 'REFUNDREJECTED' })] }) } })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
    expect(rows.get('id-1')?.done?.voided).toBeUndefined()
  })

  test('found in a state we do not know (REFUNDERROR): the row stays, and the words give Shippo\'s word (I6)', async () => {
    const { deps, rows } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'unknown', word: 'REFUNDERROR' })] }) } })
    const answer = await checkPurchase('id-1', deps)
    expect(answer).toMatchObject({ ok: false, unsettled: true })
    expect(answer.ok === false && answer.message).toBe('Shippo holds this label in a state we do not know (REFUNDERROR). Check it in Shippo, then release.')
    expect(rows.has('id-1')).toBe(true)
  })

  test('a row whose transaction Shippo kept is read by its id (with the rest of its rate), not searched for', async () => {
    const calls: string[] = []
    const { deps, rows } = await stuck({
      shippo: {
        purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }),
        transaction: async (id) => (calls.push(id), [tx({ id }), tx({ id: 'tx-6', labelUrl: 'https://shippo.test/l/6.pdf' })]),
        find: async () => { throw new Error('must not search') },
        rateInfo: async () => ({ amountCents: 1210, parcelCount: 2 }),
      },
    })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
    expect(calls).toEqual(['tx-5'])
    const done = rows.get('id-1')!.done!
    expect(done.transactionId).toBe('tx-5')
    expect(JSON.parse(done.labelUrl!)).toMatchObject({ transactions: ['tx-5', 'tx-6'], boxes: 2 })
  })

  test('a kept transaction id that Shippo refuses to read (a 404) is looked for by the row\'s mark instead: the row is never stuck on it (review 2, m1)', async () => {
    const gone = async () => { throw new ShippoError('rejected', 404) }
    // found by its mark: completed
    const found = await stuck({ shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }), transaction: gone, find: async () => ({ kind: 'found', transactions: [tx({ id: 'tx-9' })] }) } })
    expect(await checkPurchase('id-1', found.deps)).toMatchObject({ ok: true, outcome: 'saved' })
    expect(found.rows.get('id-1')!.done).toMatchObject({ transactionId: 'tx-9' })
    // not found by its mark either: the check never releases, and 30 minutes on the owner can (the id is kept on the record)
    const absent = await stuck({ shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }), transaction: gone } })
    expect(await checkPurchase('id-1', absent.deps)).toEqual({ ok: false, message: NOT_FOUND_YET, shipmentId: 'id-1', unsettled: true })
    expect(await releaseUnconfirmed('id-1', BY, { ...absent.deps, now: () => LATER })).toMatchObject({ ok: true, outcome: 'released' })
    expect(absent.rows.get('id-1')!.kept).toMatchObject({ transactionId: 'tx-5' })
  })

  test('a kept transaction id that cannot be read for any other reason (a time out, a 5xx) is NOT searched for: the answer is unclear and the row stays', async () => {
    const searched: string[] = []
    for (const error of [new ShippoError('timeout'), new ShippoError('server', 500), new ShippoError('malformed', 200)]) {
      const { deps, rows } = await stuck({ shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }), transaction: async () => { throw error }, find: async (id) => (searched.push(id), { kind: 'absent' }) } })
      expect(await checkPurchase('id-1', deps)).toEqual({ ok: false, message: NO_ANSWER, shipmentId: 'id-1', unsettled: true })
      expect(rows.get('id-1')!.done).toBeUndefined()
    }
    expect(searched).toEqual([])
  })

  test('a recovered label keeps its cost even when the transaction carries no amount: the rate is read (I7)', async () => {
    const { deps, rows } = await stuck({
      shippo: { purchase: async () => ({ kind: 'pending', transactionId: 'tx-5' }), transaction: async () => [tx({ amountCents: null })], rateInfo: async () => ({ amountCents: 4904, parcelCount: 1 }) },
    })
    await checkPurchase('id-1', deps)
    expect(rows.get('id-1')?.done?.costCents).toBe(4904)
  })

  test('a row that is not buying (completed, or gone) has nothing to check', async () => {
    const { deps } = setup()
    await buyLabel(press(), deps)
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true, shipmentId: 'id-1' })
    expect(await checkPurchase('nope', deps)).toMatchObject({ ok: true })
  })

  test('checking twice completes once', async () => {
    const { deps, log } = await stuck({ shippo: { find: async () => ({ kind: 'found', transactions: [tx()] }) } })
    await checkPurchase('id-1', deps)
    await checkPurchase('id-1', deps)
    expect(log.filter((line) => line === 'complete')).toHaveLength(1)
  })
})

describe('the owner\'s release keeps a record (I3, N2)', () => {
  async function stuck(over: Parameters<typeof setup>[0] = {}) {
    const made = setup({ ...over, shippo: { purchase: async () => { throw new ShippoError('timeout') }, ...over.shippo } })
    await buyLabel(press(), made.deps)
    return made
  }

  test('young: refused, the row kept, Shippo not even asked', async () => {
    const find = vi.fn(async () => ({ kind: 'absent' as const }))
    const { deps, rows } = await stuck({ shippo: { find } })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toEqual({ ok: false, message: TOO_YOUNG, shipmentId: 'id-1', unsettled: true })
    expect(find).not.toHaveBeenCalled()
    expect(rows.get('id-1')?.kept).toBeUndefined()
  })

  test('old, and a fresh full read says absent: the row is KEPT as a released attempt (who, when), never deleted; the order is free', async () => {
    const { deps, rows } = await stuck({ now: LATER })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: true, outcome: 'released' })
    expect(rows.has('id-1')).toBe(true)
    expect(JSON.parse(rows.get('id-1')!.kept!.labelUrl)).toEqual({ labels: [], transactions: [], released: { at: LATER.toISOString(), by: BY } })
    // no longer buying: nothing to check, and a new press may begin
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
  })

  test('old, but the list cannot be read: never released, pressed or not', async () => {
    const { deps, rows } = await stuck({ now: LATER, shippo: { find: async () => { throw new ShippoError('server', 500) } } })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: false, message: NO_ANSWER })
    expect(rows.get('id-1')?.kept).toBeUndefined()
  })

  test('old, but the label has appeared at Shippo since: it is saved, not released', async () => {
    const { deps, rows } = await stuck({ now: LATER, shippo: { find: async () => ({ kind: 'found', transactions: [tx()] }) } })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: true, outcome: 'saved' })
    expect(rows.get('id-1')?.done).toBeDefined()
  })

  test('old, found in a state we do not know: KEPT with its transaction id and Shippo\'s word; still being made: refused; failed: deleted (Shippo made nothing)', async () => {
    const unknown = await stuck({ now: LATER, shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'unknown', word: 'REFUNDERROR' })] }) } })
    expect(await releaseUnconfirmed('id-1', BY, unknown.deps)).toMatchObject({ ok: true, outcome: 'released' })
    expect(unknown.rows.get('id-1')!.kept).toMatchObject({ transactionId: 'tx-1' })
    expect(JSON.parse(unknown.rows.get('id-1')!.kept!.labelUrl)).toMatchObject({ transactions: ['tx-1'], released: { by: BY, word: 'REFUNDERROR' } })
    const waiting = await stuck({ now: LATER, shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'waiting' })] }) } })
    expect(await releaseUnconfirmed('id-1', BY, waiting.deps)).toMatchObject({ ok: false })
    expect(waiting.rows.get('id-1')?.kept).toBeUndefined()
    const failed = await stuck({ now: LATER, shippo: { find: async () => ({ kind: 'found', transactions: [tx({ state: 'failed', messages: ['no'] })] }) } })
    expect(await releaseUnconfirmed('id-1', BY, failed.deps)).toMatchObject({ ok: true })
    expect(failed.rows.has('id-1')).toBe(false)
  })

  test('"Released" is said only when the press\'s own statement changed the row (M-b)', async () => {
    const { deps } = await stuck({ now: LATER, store: { keepReleased: async () => false } })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: false, message: 'This attempt changed while you looked. Look at the shipments again.' })
  })

  test('a purchase that lands at Shippo after a check said absent finds the row still there to receive it', async () => {
    let landed = false
    const { deps, rows } = await stuck({ now: LATER, shippo: { find: async () => (landed ? { kind: 'found', transactions: [tx()] } : { kind: 'absent' }) } })
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: false, message: NOT_FOUND_OLD })
    expect(rows.has('id-1')).toBe(true)
    landed = true
    expect(await checkPurchase('id-1', deps)).toMatchObject({ ok: true })
    expect(rows.get('id-1')?.done).toBeDefined()
  })

  test('a label that turns up AFTER the release is found by its mark from the released row, recorded with every id, and said', async () => {
    let landed = false
    const { deps, rows } = await stuck({ now: LATER, shippo: { find: async () => (landed ? { kind: 'found', transactions: [tx({ id: 'tx-8' }), tx({ id: 'tx-9', labelUrl: 'https://shippo.test/l/9.pdf' })] } : { kind: 'absent' }) } })
    await releaseUnconfirmed('id-1', BY, deps)
    expect(await checkReleased('id-1', deps)).toMatchObject({ ok: false, message: 'Shippo still has no record of this attempt.' })
    landed = true
    expect(await checkReleased('id-1', deps)).toMatchObject({ ok: true, outcome: 'found' })
    expect(JSON.parse(rows.get('id-1')!.labelUrl!)).toMatchObject({ transactions: ['tx-8', 'tx-9'], found: true, released: { by: BY } })
    // still a kept voided record: it never became a shipment
    expect(rows.get('id-1')!.done).toBeUndefined()
  })

  test('a label found late records its cost (from the rate when the row has none), carrier, service and tracking (m1)', async () => {
    const again = setup({ now: LATER, shippo: { purchase: async () => { throw new ShippoError('timeout') } } })
    await buyLabel(press(), again.deps)
    await releaseUnconfirmed('id-1', BY, again.deps)
    again.deps.shippo.find = async () => ({ kind: 'found', transactions: [tx({ amountCents: null, carrier: 'USPS', service: 'Priority Mail®', trackingNumber: 'T9' })] })
    again.deps.shippo.rateInfo = async () => ({ amountCents: 4904, parcelCount: 1 })
    await checkReleased('id-1', again.deps)
    expect(again.found).toEqual([{ costCents: 4904, carrier: 'USPS', service: 'Priority Mail', trackingNumber: 'T9', trackingUrl: 'https://carrier.test/t/TRACK1' }])
  })

  test('Check again on a released attempt keeps the refunds already remembered and the refund-final mark (m3)', async () => {
    const made = setup({ now: LATER, shippo: { purchase: async () => { throw new ShippoError('timeout') } } })
    await buyLabel(press(), made.deps)
    await releaseUnconfirmed('id-1', BY, made.deps)
    made.rows.get('id-1')!.labelUrl = JSON.stringify({ labels: [], transactions: ['tx-8'], released: { at: LATER.toISOString(), by: BY }, found: true, refunded: ['tx-8'], settled: true, askedAt: '2026-12-16T11:00:00.000Z' })
    made.deps.shippo.find = async () => ({ kind: 'found', transactions: [tx({ id: 'tx-8' })] })
    await checkReleased('id-1', made.deps)
    expect(JSON.parse(made.rows.get('id-1')!.labelUrl!)).toMatchObject({ refunded: ['tx-8'], settled: true, askedAt: '2026-12-16T11:00:00.000Z', found: true })
  })

  test('a second release of the same row says nothing changed (m2)', async () => {
    const { deps } = await stuck({ now: LATER })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: true, outcome: 'released' })
    expect(await releaseUnconfirmed('id-1', BY, deps)).toMatchObject({ ok: true, outcome: 'unchanged' })
  })

  test('Check again on a row that was never released has nothing to do here', async () => {
    const { deps } = setup()
    expect(await checkReleased('nope', deps)).toMatchObject({ ok: true })
  })
})
