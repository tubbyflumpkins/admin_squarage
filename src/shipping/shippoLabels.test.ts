// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { startFakeShippo } from '../../scripts/fakeShippo'
import { MAX_LABEL_BOXES } from './labels'
import {
  ShippoError,
  findPurchase,
  getRate,
  getShipment,
  getTransactionWithSiblings,
  labelStands,
  listLabelsOf,
  listRateTransactions,
  getTransaction,
  httpsAddress,
  messagesOf,
  purchaseLabel,
  purchaseMark,
  quoteLabel,
  refundLabel,
  type LabelShipment,
  type QuoteOptions,
} from './shippo'

// The label calls against the fake Shippo: what leaves, how every answer is read, and that no call is made on a refused key.

const TEST = 'shippo_test_fakekey123'
const from = { name: 'Test Studio', street1: '1 Test St', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }
const to = { name: 'Pat Q. Customer', street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701' }
const box = { lengthIn: 40, widthIn: 20, heightIn: 8.5, weightLb: 35 }
const one: LabelShipment = { from, to, parcels: [box], mark: 'squarage-order:o1' }
const two: LabelShipment = { from, to, parcels: [box, box], mark: 'squarage-order:o1' }

let server: Server
let base: string
const env = () => ({ SHIPPO_API_KEY: TEST, SHIPPO_API_BASE: base })
const opts = (extra: Partial<QuoteOptions> = {}): QuoteOptions => ({ env: env(), ...extra })
const control = (path: string, body?: unknown) => fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const calls = () => control('calls') as Promise<{ method: string; path: string; body: Record<string, unknown> | null }[]>
/** The shipments asked for (their JSON as sent). */
const shipments = () => control('requests') as Promise<{ auth: string; body: Record<string, unknown> }[]>

beforeAll(async () => {
  server = await startFakeShippo(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(() => control('reset', {}))

async function priced(shipment: LabelShipment = one) {
  const { rates } = await quoteLabel(shipment, undefined, opts())
  return rates.find((rate) => rate.serviceToken === 'ups_ground')!
}

describe('the guard, on every label call', () => {
  const refusedEnvs = [{ SHIPPO_API_KEY: 'shippo_live_fakekey123' }, { SHIPPO_API_KEY: TEST, VERCEL_ENV: 'production', NODE_ENV: 'production' }, {}]
  const everyCall: [string, (o: QuoteOptions) => Promise<unknown>][] = [
    ['quoteLabel', (o) => quoteLabel(one, undefined, o)],
    ['getRate', (o) => getRate('rate_1', o)],
    ['purchaseLabel', (o) => purchaseLabel({ rateId: 'rate_1', shipmentId: 's1', parcelCount: 1 }, o)],
    ['getTransaction', (o) => getTransaction('txn_1', o)],
    ['findPurchase', (o) => findPurchase('s1', new Date(), o)],
    ['refundLabel', (o) => refundLabel('txn_1', o)],
  ]
  test.each(everyCall)('%s: a key the guard refuses makes no request at all', async (_name, call) => {
    const spy = vi.fn()
    for (const e of refusedEnvs) await expect(call({ env: e, fetch: spy })).rejects.toMatchObject({ kind: 'refused' })
    expect(spy).not.toHaveBeenCalled()
  })

  test('a test key outside production, a live key in production, reach the request', async () => {
    const seen: string[] = []
    const fake = (async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).Authorization))
      return Response.json({ rates: [] })
    }) as unknown as typeof fetch
    await quoteLabel(one, undefined, { env: { SHIPPO_API_KEY: TEST }, fetch: fake })
    await quoteLabel(one, undefined, { env: { SHIPPO_API_KEY: 'shippo_live_fakekey123', VERCEL_ENV: 'production', NODE_ENV: 'production' }, fetch: fake })
    expect(seen).toEqual([`ShippoToken ${TEST}`, 'ShippoToken shippo_live_fakekey123'])
  })
})

describe('what leaves', () => {
  test('a label quote carries the recipient name and street address, the parcels, and no email and no phone of the customer', async () => {
    await quoteLabel(one, undefined, opts())
    const [asked] = await shipments()
    expect(asked.auth).toBe(`ShippoToken ${TEST}`)
    expect(asked.body).toEqual({
      address_from: { name: 'Test Studio', street1: '1 Test St', city: 'Los Angeles', state: 'CA', zip: '90012', country: 'US', phone: '555 010 0100' },
      address_to: { name: 'Pat Q. Customer', street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701', country: 'US', is_residential: true },
      parcels: [{ length: '40', width: '20', height: '8.5', distance_unit: 'in', weight: '35', mass_unit: 'lb' }],
      metadata: 'squarage-order:o1',
      async: false,
    })
    // A hostile recipient object adds nothing: only named fields are written
    const hostile = { ...one, to: { ...to, email: 'pat@example.com', phone: '555 0199' } } as unknown as LabelShipment
    await control('reset', {})
    await quoteLabel(hostile, undefined, opts())
    const sent = JSON.stringify((await shipments())[0].body)
    for (const leak of ['pat@example.com', 'email', '555 0199']) expect(sent).not.toContain(leak)
    expect(sent.match(/555/g)).toHaveLength(1)
  })

  test('the studio\'s own email goes on the from address of a label when it has one, and never the customer\'s', async () => {
    await quoteLabel({ ...one, from: { ...from, email: 'studio@example.test' } }, undefined, opts())
    const [asked] = await shipments()
    const body = asked.body as { address_from: Record<string, unknown>; address_to: Record<string, unknown> }
    expect(body.address_from.email).toBe('studio@example.test')
    expect(Object.keys(body.address_to)).not.toContain('email')
    await control('reset', {})
    await quoteLabel(one, undefined, opts())
    expect(Object.keys(((await shipments())[0].body as { address_from: Record<string, unknown> }).address_from)).not.toContain('email')
  })

  test('a purchase carries the rate, a synchronous answer, the label type and the mark, nothing else', async () => {
    const rate = await priced()
    await purchaseLabel({ rateId: rate.rateId, shipmentId: 'ship-1', parcelCount: 1 }, opts())
    const purchase = (await calls()).find((c) => c.path === '/transactions/')!
    expect(purchase.body).toEqual({ rate: rate.rateId, async: false, label_file_type: 'PDF', metadata: 'squarage-shipment:ship-1' })
    expect(rate.amountCents).toBe(1210)
    expect(purchaseMark('ship-1')).toBe('squarage-shipment:ship-1')
  })

  test('every call sends the key as ShippoToken and nothing of the customer is in a failure', async () => {
    await control('answer', { mode: 'error' })
    const error = await quoteLabel(one, undefined, opts()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ShippoError)
    expect(String((error as Error).message)).toBe('Shippo: server (500)')
    for (const word of ['Pat', 'Austin', 'Test Ave', '78701', TEST]) expect(String((error as Error).message)).not.toContain(word)
  })
})

describe('rates', () => {
  test('a quote lists the rates with their ids, cheapest service names as Shippo gives them', async () => {
    const { rates } = await quoteLabel(one, undefined, opts())
    expect(rates.map((r) => [r.carrier, r.serviceToken, r.amountCents])).toEqual([
      ['UPS', 'ups_ground', 1210],
      ['UPS', 'ups_second_day_air', 3480],
      ['USPS', 'usps_priority', 2655],
    ])
    expect(new Set(rates.map((r) => r.rateId)).size).toBe(3)
  })

  test('a rate is read back by its id with its price; an id Shippo does not know is a refusal', async () => {
    const rate = await priced()
    expect(await getRate(rate.rateId, opts())).toMatchObject({ rateId: rate.rateId, amountCents: 1210, carrier: 'UPS', serviceToken: 'ups_ground' })
    await expect(getRate('rate_nope', opts())).rejects.toMatchObject({ kind: 'rejected', status: 404 })
  })
})

describe('a purchase', () => {
  test('bought: one transaction with its tracking number and https label and tracking addresses', async () => {
    const rate = await priced()
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's1', parcelCount: 1 }, opts())
    expect(bought.kind).toBe('bought')
    if (bought.kind !== 'bought') return
    expect(bought.transactions).toHaveLength(1)
    const [tx] = bought.transactions
    expect(tx).toMatchObject({ state: 'success', amountCents: 1210, carrier: 'UPS', mark: 'squarage-shipment:s1' })
    expect(tx.trackingNumber).toMatch(/^FAKE/)
    expect(tx.labelUrl).toMatch(/^https:\/\/fake-shippo\.test\/labels\//)
    expect(tx.trackingUrl).toMatch(/^https:\/\/fake-carrier\.test\/track\//)
  })

  test('several boxes: one transaction a box, every label kept, whether the answer is the first or a list', async () => {
    for (const mode of ['ok', 'results'] as const) {
      await control('reset', {})
      const rate = await priced(two)
      await control('purchase', { mode })
      const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's2', parcelCount: 2 }, opts())
      expect(bought.kind).toBe('bought')
      if (bought.kind !== 'bought') return
      expect(bought.transactions).toHaveLength(2)
      expect(new Set(bought.transactions.map((t) => t.labelUrl)).size).toBe(2)
    }
  })

  test('Shippo says it failed (a transaction in ERROR): the failure with its own words', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'declined' })
    expect(await purchaseLabel({ rateId: rate.rateId, shipmentId: 's3', parcelCount: 1 }, opts())).toEqual({ kind: 'failed', messages: ['The address could not be found by the carrier.'] })
  })

  test('a 400 is a plain refusal: nothing was bought', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'rejected' })
    expect(await purchaseLabel({ rateId: rate.rateId, shipmentId: 's4', parcelCount: 1 }, opts())).toEqual({ kind: 'failed', messages: ['The label was refused.'] })
  })

  test('a throttle or a refused key is a plain refusal too', async () => {
    const answers = [429, 401]
    for (const status of answers) {
      const fake = (async () => new Response(JSON.stringify({ detail: 'no' }), { status })) as unknown as typeof fetch
      const answer = await purchaseLabel({ rateId: 'r', shipmentId: 's', parcelCount: 1 }, { env: { SHIPPO_API_KEY: TEST }, fetch: fake })
      expect(answer.kind).toBe('failed')
    }
  })

  test.each([
    ['a 500', 'error', 'server'],
    ['a dropped connection', 'lostafter', 'network'],
    ['an answer that is not JSON', 'notjson', 'malformed'],
  ] as const)('%s throws: the caller must treat the purchase as maybe made', async (_name, mode, kind) => {
    const rate = await priced()
    await control('purchase', { mode })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 's5', parcelCount: 1 }, opts())).rejects.toMatchObject({ kind })
  })

  test('a slow answer times out, and the purchase exists at Shippo all the same', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'slowafter', delayMs: 600 })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 's6', parcelCount: 1 }, opts({ timeoutMs: 100 }))).rejects.toMatchObject({ kind: 'timeout' })
    const found = await findPurchase('s6', new Date(), opts())
    expect(found.kind).toBe('found')
  })

  test('a purchase still being made is pending, with its transaction id', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'queued' })
    const answer = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's7', parcelCount: 1 }, opts())
    expect(answer).toMatchObject({ kind: 'pending' })
    if (answer.kind !== 'pending') return
    expect((await getTransaction(answer.transactionId!, opts())).state).toBe('waiting')
    await control('finish', {})
    expect((await getTransaction(answer.transactionId!, opts())).state).toBe('success')
  })
})

describe('a rate tied to its order, and what Shippo holds for it (C1, I2)', () => {
  test('a rate names its shipment, and the shipment is read back with its mark, address and parcels', async () => {
    const rate = await priced(two)
    expect(rate.shipmentId).toMatch(/^shp_fake_/)
    expect(await getShipment(rate.shipmentId!, opts())).toEqual({
      mark: 'squarage-order:o1',
      to: { name: 'Pat Q. Customer', street1: '2 Test Ave', street2: 'Apt 4', city: 'Austin', state: 'TX', zip: '78701' },
      parcels: [{ lengthIn: 40, widthIn: 20, heightIn: 8.5, weightLb: 35 }, { lengthIn: 40, widthIn: 20, heightIn: 8.5, weightLb: 35 }],
    })
    await expect(getShipment('shp_nope', opts())).rejects.toMatchObject({ kind: 'rejected', status: 404 })
  })

  test('a rate that has been bought lists its transaction; one never bought lists none', async () => {
    const rate = await priced()
    expect(await listRateTransactions(rate.rateId, opts())).toEqual([])
    await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-used', parcelCount: 1 }, opts())
    expect(await listRateTransactions(rate.rateId, opts())).toHaveLength(1)
  })

  test('a transaction read by its id comes with the other labels of its rate', async () => {
    const rate = await priced(two)
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-two', parcelCount: 2 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    expect((await getTransactionWithSiblings(bought.transactions[0].id, opts())).map((t) => t.id).sort()).toEqual(bought.transactions.map((t) => t.id).sort())
  })

  test('the rate\'s list is not taken on trust: a row of another rate, a row that names no rate, a row that cannot be read or a list with more pages THROWS, never a shorter list that looks whole (re-review R1)', async () => {
    const rate = await priced()
    const foreign = { object_id: 'tx-other', status: 'SUCCESS', rate: 'rate_of_another_order', metadata: '', tracking_number: 'T', label_url: 'https://l.test/x.pdf' }
    const mine = { object_id: 'tx-mine', status: 'SUCCESS', rate: rate.rateId, metadata: '', tracking_number: 'T2', label_url: 'https://l.test/y.pdf' }
    const answering = (body: unknown) => ({ env: { SHIPPO_API_KEY: TEST }, fetch: (async () => Response.json(body)) as unknown as typeof fetch })
    // whole and this rate's: taken (a row's rate as an object is read too)
    expect((await listRateTransactions(rate.rateId, answering({ results: [mine, { ...mine, object_id: 'tx-2', rate: { object_id: rate.rateId } }], next: null }))).map((t) => t.id)).toEqual(['tx-mine', 'tx-2'])
    expect(await listRateTransactions(rate.rateId, answering({ results: [], next: null }))).toEqual([])
    // the filter ignored: another rate's row is in the answer
    await expect(listRateTransactions(rate.rateId, answering({ results: [foreign, mine], next: null }))).rejects.toMatchObject({ kind: 'malformed' })
    // the page size ignored and the pages never end (every answer names a next page): past the few pages followed it is refused, never a part taken as the whole
    await expect(listRateTransactions(rate.rateId, answering({ results: [mine], next: 'https://api.goshippo.com/transactions/?page=2' }))).rejects.toMatchObject({ kind: 'malformed' })
    // a row that does not say whose it is, and a row with no id
    await expect(listRateTransactions(rate.rateId, answering({ results: [mine, { object_id: 'tx-3', status: 'SUCCESS' }] }))).rejects.toMatchObject({ kind: 'malformed' })
    await expect(listRateTransactions(rate.rateId, answering({ results: [mine, { status: 'SUCCESS', rate: rate.rateId }] }))).rejects.toMatchObject({ kind: 'malformed' })
    // the request asks for a page that holds every label a shipment can have (20 boxes)
    const asked: string[] = []
    await listRateTransactions(rate.rateId, { env: { SHIPPO_API_KEY: TEST }, fetch: (async (url: string) => (asked.push(String(url)), Response.json({ results: [] }))) as unknown as typeof fetch })
    expect(Number(new URL(asked[0]).searchParams.get('results'))).toBeGreaterThanOrEqual(MAX_LABEL_BOXES)
    // and where the read is best effort (the purchase, a recovery), a list that cannot be trusted adds nothing: none of another order's labels is pulled in
    const first = { ...mine, object_id: 'tx-first' }
    const sibling = (async (url: string) => (String(url).includes('?rate=') ? Response.json({ results: [foreign, first] }) : Response.json(first))) as unknown as typeof fetch
    const all = await getTransactionWithSiblings('tx-first', { env: { SHIPPO_API_KEY: TEST }, fetch: sibling })
    expect(all.map((t) => t.id)).toEqual(['tx-first'])
  })

  test('the read of the other labels at a purchase or a recovery never takes a label that carries ANOTHER shipment\'s mark; Shippo\'s siblings carry none and are taken (re-review R3)', async () => {
    const rate = await priced()
    const row = (id: string, metadata: string) => ({ object_id: id, status: 'SUCCESS', rate: rate.rateId, metadata, tracking_number: `T-${id}`, label_url: `https://l.test/${id}.pdf` })
    const first = row('tx-first', 'squarage-shipment:s-mine')
    const listed = [first, row('tx-sibling', ''), row('tx-theirs', 'squarage-shipment:s-other'), row('tx-mine-too', 'squarage-shipment:s-mine')]
    const answering = (async (url: string) => (String(url).includes('?rate=') ? Response.json({ results: listed }) : Response.json(first))) as unknown as typeof fetch
    const all = await getTransactionWithSiblings('tx-first', { env: { SHIPPO_API_KEY: TEST }, fetch: answering })
    expect(all.map((t) => t.id)).toEqual(['tx-first', 'tx-sibling', 'tx-mine-too'])
  })

  test('a list that comes in pages is followed, a few pages at most, by asking for each page itself: the address Shippo hands back is never fetched, and past the limit it is refused (re-review 2, S1)', async () => {
    const rate = await priced()
    const row = (n: number) => ({ object_id: `tx-${n}`, status: 'SUCCESS', rate: rate.rateId, metadata: '', tracking_number: `T${n}`, label_url: `https://l.test/${n}.pdf` })
    const asked: URL[] = []
    // a Shippo that pages at 5 whatever `results` says, over `rows` rows; its `next` names another host, which must never be asked
    const paging = (rows: number, per = 5) =>
      (async (url: string) => {
        const at = new URL(String(url))
        asked.push(at)
        const page = Number(at.searchParams.get('page') ?? 1)
        const all = Array.from({ length: rows }, (_, n) => row(n + 1))
        return Response.json({ results: all.slice((page - 1) * per, page * per), next: page * per < rows ? `https://elsewhere.invalid/transactions/?page=${page + 1}` : null })
      }) as unknown as typeof fetch
    const through = (fetch: typeof globalThis.fetch) => ({ env: { SHIPPO_API_KEY: TEST }, fetch })
    // 12 rows at 5 a page: three asks, every row, in order
    expect((await listRateTransactions(rate.rateId, through(paging(12)))).map((t) => t.id)).toEqual(Array.from({ length: 12 }, (_, n) => `tx-${n + 1}`))
    expect(asked.map((at) => at.searchParams.get('page'))).toEqual([null, '2', '3'])
    // each ask is our own: Shippo's host, this rate, the page size asked again
    for (const at of asked) {
      expect(at.host).toBe('api.goshippo.com')
      expect(at.pathname).toBe('/transactions/')
      expect(at.searchParams.get('rate')).toBe(rate.rateId)
      expect(Number(at.searchParams.get('results'))).toBeGreaterThanOrEqual(MAX_LABEL_BOXES)
    }
    // the most a shipment can hold (20 boxes) at Shippo's default page of 5 is inside the limit
    expect(await listRateTransactions(rate.rateId, through(paging(MAX_LABEL_BOXES)))).toHaveLength(MAX_LABEL_BOXES)
    // more pages than are followed: refused, and no more asks than the limit
    asked.length = 0
    await expect(listRateTransactions(rate.rateId, through(paging(40)))).rejects.toMatchObject({ kind: 'malformed' })
    expect(asked).toHaveLength(5)
    // a page that repeats a row already read means the list moved between two asks, and a row may have slipped between the pages unseen: the whole
    // read is refused (the press is tried again), never counted once and carried on (re-review 3, T3)
    const moved = (async (url: string) => {
      const page = Number(new URL(String(url)).searchParams.get('page') ?? 1)
      return Response.json(page === 1 ? { results: [row(1), row(2)], next: 'x' } : { results: [row(2), row(3)], next: null })
    }) as unknown as typeof fetch
    await expect(listRateTransactions(rate.rateId, through(moved))).rejects.toMatchObject({ kind: 'malformed' })
    // a Shippo that ignores `page` hands back the same rows: refused at the second ask, not after the limit
    asked.length = 0
    const deaf = (async (url: string) => {
      asked.push(new URL(String(url)))
      return Response.json({ results: [row(1), row(2)], next: 'x' })
    }) as unknown as typeof fetch
    await expect(listRateTransactions(rate.rateId, through(deaf))).rejects.toMatchObject({ kind: 'malformed' })
    expect(asked).toHaveLength(2)
    // the same row twice on one page is no list of labels either
    const twice = (async () => Response.json({ results: [row(1), row(1)], next: null })) as unknown as typeof fetch
    await expect(listRateTransactions(rate.rateId, through(twice))).rejects.toMatchObject({ kind: 'malformed' })
    // a later page that fails, or holds another rate's row, fails the whole read
    const second = (answer: () => Response) => (async (url: string) => (new URL(String(url)).searchParams.get('page') === '2' ? answer() : Response.json({ results: [row(1)], next: 'x' }))) as unknown as typeof fetch
    await expect(listRateTransactions(rate.rateId, through(second(() => new Response('{}', { status: 500 }))))).rejects.toMatchObject({ kind: 'server' })
    await expect(listRateTransactions(rate.rateId, through(second(() => Response.json({ results: [{ ...row(2), rate: 'rate_of_another_order' }], next: null }))))).rejects.toMatchObject({ kind: 'malformed' })
  })

  test('the fake paging at 5 whatever page size is asked: six boxes are all read, at the purchase and by the void\'s read (re-review 2, S1)', async () => {
    const six: LabelShipment = { from, to, parcels: [box, box, box, box, box, box], mark: 'squarage-order:o6' }
    await control('list', { mode: 'pagesof5' })
    const rate = await priced(six)
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-six', parcelCount: 6 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    expect(bought.transactions).toHaveLength(6)
    expect(await listRateTransactions(rate.rateId, opts())).toHaveLength(6)
    expect((await listLabelsOf(bought.transactions[0].id, opts())).map((t) => t.id).sort()).toEqual(bought.transactions.map((t) => t.id).sort())
    // two asks for the list: the first page and page 2, both of this rate
    const lists = (await calls()).filter((call) => call.method === 'GET' && call.path.startsWith('/transactions/?')).slice(-2)
    expect(lists.map((call) => new URL(call.path, base).searchParams.get('page'))).toEqual([null, '2'])
    // a row a page: two boxes are two pages and are read whole; six are more pages than are followed, and the read is refused
    await control('list', { mode: 'smallpages' })
    await expect(listRateTransactions(rate.rateId, opts())).rejects.toMatchObject({ kind: 'malformed' })
    const pair = await priced(two)
    const both = await purchaseLabel({ rateId: pair.rateId, shipmentId: 's-pair', parcelCount: 2 }, opts())
    expect(both.kind === 'bought' && both.transactions.length).toBe(2)
  })

  test('the fake answering as a Shippo that ignored the rate filter: the check before a buy, the void\'s read and the read after a purchase all refuse or keep what is in hand (re-review R1)', async () => {
    // another order's label is in the account
    const other = await priced()
    await purchaseLabel({ rateId: other.rateId, shipmentId: 's-other', parcelCount: 1 }, opts())
    const rate = await priced(two)
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-two', parcelCount: 2 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    expect(bought.transactions).toHaveLength(2)
    await control('list', { mode: 'nofilter' })
    await expect(listRateTransactions(rate.rateId, opts())).rejects.toMatchObject({ kind: 'malformed' })
    await expect(listLabelsOf(bought.transactions[0].id, opts())).rejects.toMatchObject({ kind: 'malformed' })
    // a purchase made while the list answers this way keeps the one label in hand (the record is then short, and says so)
    const next = await priced(two)
    await expect(listRateTransactions(next.rateId, opts()), 'a fresh rate looks used: the buy is refused, not made twice').rejects.toMatchObject({ kind: 'malformed' })
    const again = await purchaseLabel({ rateId: next.rateId, shipmentId: 's-three', parcelCount: 2 }, opts())
    expect(again.kind === 'bought' && again.transactions.length).toBe(1)
  })

  test('a 408 and a 409 do not say nothing was made: the purchase throws, the row would stay', async () => {
    for (const status of [408, 409]) {
      const fake = (async () => new Response(JSON.stringify({ detail: 'x' }), { status })) as unknown as typeof fetch
      await expect(purchaseLabel({ rateId: 'r', shipmentId: 's', parcelCount: 1 }, { env: { SHIPPO_API_KEY: TEST }, fetch: fake })).rejects.toMatchObject({ kind: 'rejected', status })
    }
    // and the statuses that say Shippo made nothing release: 400, 401, 403, 404, 422, 429
    for (const status of [400, 401, 403, 404, 422, 429]) {
      const fake = (async () => new Response(JSON.stringify({ detail: 'x' }), { status })) as unknown as typeof fetch
      expect((await purchaseLabel({ rateId: 'r', shipmentId: 's', parcelCount: 1 }, { env: { SHIPPO_API_KEY: TEST }, fetch: fake })).kind).toBe('failed')
    }
  })

  test('a purchase that lands after the answer was dropped is found when it does', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'late' })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 's-late', parcelCount: 1 }, opts())).rejects.toMatchObject({ kind: 'network' })
    expect(await findPurchase('s-late', new Date(), opts())).toEqual({ kind: 'absent' })
    await control('land', {})
    expect((await findPurchase('s-late', new Date(), opts())).kind).toBe('found')
  })

  test('a refund the carrier has not settled reads as refunded; REFUNDERROR is a state we do not know, with its word', async () => {
    const rate = await priced()
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-r', parcelCount: 1 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    const id = bought.transactions[0].id
    await refundLabel(id, opts())
    expect((await getTransaction(id, opts())).state).toBe('refunded')
    await control('refund', { mode: 'refunderror' })
    const second = await purchaseLabel({ rateId: (await priced()).rateId, shipmentId: 's-r2', parcelCount: 1 }, opts())
    if (second.kind !== 'bought') throw new Error('not bought')
    await refundLabel(second.transactions[0].id, opts())
    expect(await getTransaction(second.transactions[0].id, opts())).toMatchObject({ state: 'unknown', word: 'REFUNDERROR' })
  })
})

describe('what the real list looks like: a row\'s rate is a string id (S-N1)', () => {
  test('the mark path, the sibling match by rate and the rate guard all work when the list says rate as a string; the cost comes from the rate then', async () => {
    const rate = await priced(two)
    await control('purchase', { mode: 'lostafter' })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 's-str', parcelCount: 2 }, opts())).rejects.toBeInstanceOf(ShippoError)
    // the fake's list rows carry `rate` as a string, as Shippo's do
    const raw = (await (await fetch(`${base}/transactions/?results=100`, { headers: { Authorization: `ShippoToken ${TEST}` } })).json()) as { results: { rate: unknown }[] }
    expect(raw.results.every((row) => typeof row.rate === 'string')).toBe(true)
    const found = await findPurchase('s-str', new Date(), opts())
    expect(found.kind).toBe('found')
    if (found.kind !== 'found') return
    expect(found.transactions).toHaveLength(2)
    // a string rate carries no amount: the cost is read from the rate by the rule (buy.ts), not guessed here
    expect(found.transactions.every((t) => t.rateId === rate.rateId && t.amountCents === null)).toBe(true)
    expect((await listRateTransactions(rate.rateId, opts())).map((t) => t.id).sort()).toEqual(found.transactions.map((t) => t.id).sort())
  })
})

describe('several boxes when the read of the other labels fails or comes back short (review 2, I2)', () => {
  test.each(['short', 'siblingserror'] as const)('the list %s: the purchase keeps the one label in hand, and listLabelsOf later reads every label of the rate from Shippo', async (mode) => {
    const rate = await priced(two)
    await control('list', { mode })
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-short', parcelCount: 2 }, opts())
    expect(bought.kind).toBe('bought')
    if (bought.kind !== 'bought') return
    // two labels were made and paid for; this answer holds one
    expect(((await control('transactions')) as unknown[]).length).toBe(2)
    expect(bought.transactions).toHaveLength(1)
    await control('list', { mode: 'ok' })
    const all = await listLabelsOf(bought.transactions[0].id, opts())
    expect(all).toHaveLength(2)
    expect(all[0].id).toBe(bought.transactions[0].id)
    expect(all.every((one) => one.state === 'success' && one.rateId === rate.rateId)).toBe(true)
    expect(new Set(all.map((one) => one.labelUrl)).size).toBe(2)
  })

  test('listLabelsOf THROWS when the list cannot be read (never the one label in hand, on a guess), and when the transaction itself cannot be', async () => {
    const rate = await priced(two)
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-down', parcelCount: 2 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    await control('list', { mode: 'siblingserror' })
    await expect(listLabelsOf(bought.transactions[0].id, opts())).rejects.toMatchObject({ kind: 'server' })
    await control('list', { mode: 'ok' })
    await expect(listLabelsOf('txn_never', opts())).rejects.toMatchObject({ kind: 'rejected' })
  })

  test('a transaction that does not name its rate cannot have its other labels read: it throws', async () => {
    const fake = (async () => new Response(JSON.stringify({ object_id: 'tx-1', status: 'SUCCESS' }), { status: 200 })) as unknown as typeof fetch
    await expect(listLabelsOf('tx-1', { env: { SHIPPO_API_KEY: TEST }, fetch: fake })).rejects.toMatchObject({ kind: 'malformed' })
  })

  test('a label still being made is in the list as waiting, with no file yet; another rate\'s labels are never in it', async () => {
    const other = await priced()
    await purchaseLabel({ rateId: other.rateId, shipmentId: 's-other', parcelCount: 1 }, opts())
    const rate = await priced(two)
    await control('purchase', { mode: 'slowsecond' })
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 's-slow', parcelCount: 2 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    expect(bought.transactions).toHaveLength(1)
    const all = await listLabelsOf(bought.transactions[0].id, opts())
    expect(all.map((one) => [one.state, one.labelUrl === null])).toEqual([['success', false], ['waiting', true]])
    await control('finish', {})
    expect((await listLabelsOf(bought.transactions[0].id, opts())).map((one) => one.state)).toEqual(['success', 'success'])
  })
})

describe('the parcels as the real Shippo gives them back (F1)', () => {
  test('a tall box sent 18 x 18 x 34 reads back longest first, 34 x 18 x 18, as numbers from four-decimal text; 12 x 20 x 8 comes back 20 x 12 x 8', async () => {
    const tall: LabelShipment = { from, to, parcels: [{ lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }, { lengthIn: 12, widthIn: 20, heightIn: 8, weightLb: 5 }], mark: 'squarage-order:o1' }
    const rate = await priced(tall)
    const held = await getShipment(rate.shipmentId!, opts())
    expect(held.parcels).toEqual([{ lengthIn: 34, widthIn: 18, heightIn: 18, weightLb: 22 }, { lengthIn: 20, widthIn: 12, heightIn: 8, weightLb: 5 }])
    const raw = (await (await fetch(`${base}/shipments/${rate.shipmentId}`, { headers: { Authorization: `ShippoToken ${TEST}` } })).json()) as { parcels: { length: string }[] }
    expect(raw.parcels[0].length).toBe('34.0000')
  })

  test('a quote carries Shippo\'s own messages, and an empty one has none', async () => {
    await control('answer', { mode: 'norates' })
    expect(await quoteLabel(one, undefined, opts())).toEqual({ rates: [], messages: [] })
  })
})

describe('refund words (S-N1)', () => {
  test('a refund Shippo answers ERROR is refused, never accepted; QUEUED, PENDING and SUCCESS are accepted; any other word throws (never success)', async () => {
    for (const [word, want] of [['QUEUED', 'accepted'], ['PENDING', 'accepted'], ['SUCCESS', 'accepted'], ['ERROR', 'refused']] as const) {
      const fake = (async () => Response.json({ status: word, messages: [] })) as unknown as typeof fetch
      expect((await refundLabel('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: fake })).kind).toBe(want)
    }
    const odd = (async () => Response.json({ status: 'REFUNDREJECTED' })) as unknown as typeof fetch
    await expect(refundLabel('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: odd })).rejects.toMatchObject({ kind: 'malformed' })
  })

  test('a refund REJECTED by Shippo is its own state: the label stands, and it is never counted as refunded or as a plain success', async () => {
    const fake = (async () => Response.json({ object_id: 'tx', status: 'REFUNDREJECTED' })) as unknown as typeof fetch
    const held = await getTransaction('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: fake })
    expect(held.state).toBe('refund_rejected')
    expect(held.state).not.toBe('refunded')
    expect(held.state).not.toBe('success')
    expect(labelStands(held)).toBe(true)
    expect(labelStands({ state: 'refunded' })).toBe(false)
  })

  test('an unknown refund word throws carrying the word, and only a clean upper-case word', async () => {
    const odd = (word: string) => (async () => Response.json({ status: word })) as unknown as typeof fetch
    await expect(refundLabel('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: odd('REFUNDWEIRD') })).rejects.toMatchObject({ kind: 'malformed', word: 'REFUNDWEIRD' })
    const bad = await refundLabel('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: odd('has spaces <b>') }).catch((e: ShippoError) => e)
    expect((bad as ShippoError).word).toBeUndefined()
  })

  test('a transaction\'s own refund words are kept as Shippo wrote them', async () => {
    for (const word of ['REFUNDED', 'REFUNDPENDING', 'REFUNDREJECTED']) {
      const fake = (async () => Response.json({ object_id: 'tx', status: word })) as unknown as typeof fetch
      expect((await getTransaction('tx', { env: { SHIPPO_API_KEY: TEST }, fetch: fake })).word).toBe(word)
    }
  })
})

describe('finding a purchase again', () => {
  test('a purchase whose answer was lost is found by its mark, with its labels', async () => {
    const rate = await priced(two)
    await control('purchase', { mode: 'lostafter' })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 'lost-1', parcelCount: 2 }, opts())).rejects.toMatchObject({ kind: 'network' })
    const found = await findPurchase('lost-1', new Date(), opts())
    expect(found.kind).toBe('found')
    if (found.kind === 'found') {
      expect(found.transactions).toHaveLength(2)
      expect(found.transactions.every((t) => t.state === 'success')).toBe(true)
    }
  })

  test('a purchase that never happened is absent only when the whole list was read', async () => {
    const rate = await priced()
    await control('purchase', { mode: 'lostbefore' })
    await expect(purchaseLabel({ rateId: rate.rateId, shipmentId: 'never-1', parcelCount: 1 }, opts())).rejects.toBeInstanceOf(ShippoError)
    expect(await findPurchase('never-1', new Date(), opts())).toEqual({ kind: 'absent' })
  })

  test('a list that cannot be read is an error, never absent', async () => {
    await control('list', { mode: 'error' })
    await expect(findPurchase('anything', new Date(), opts())).rejects.toMatchObject({ kind: 'server' })
  })

  test('a list read page after page is read to its end', async () => {
    const rate = await priced()
    // 120 other transactions first, then ours: the mark is on the second page of 100
    await control('purchase', { mode: 'ok' })
    for (let n = 0; n < 120; n += 1) await purchaseLabel({ rateId: rate.rateId, shipmentId: `filler-${n}`, parcelCount: 1 }, opts())
    await purchaseLabel({ rateId: rate.rateId, shipmentId: 'target', parcelCount: 1 }, opts())
    expect((await findPurchase('target', new Date(), opts())).kind).toBe('found')
    expect((await findPurchase('missing', new Date(), opts())).kind).toBe('absent')
  }, 60_000)
})

describe('tracking, and giving a label back', () => {
  test('a transaction carries the carrier\'s tracking word', async () => {
    const rate = await priced()
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 't1', parcelCount: 1 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    const id = bought.transactions[0].id
    expect((await getTransaction(id, opts())).trackingStatus).toBe('UNKNOWN')
    await control('track', { status: 'DELIVERED' })
    expect(await getTransaction(id, opts())).toMatchObject({ trackingStatus: 'DELIVERED', trackingDate: new Date('2026-12-16T10:00:00.000Z') })
  })

  test('a refund is accepted, refused (the label was used), or not answered', async () => {
    const rate = await priced()
    const bought = await purchaseLabel({ rateId: rate.rateId, shipmentId: 'r1', parcelCount: 1 }, opts())
    if (bought.kind !== 'bought') throw new Error('not bought')
    const id = bought.transactions[0].id
    await control('refund', { mode: 'refused' })
    expect(await refundLabel(id, opts())).toMatchObject({ kind: 'refused' })
    await control('refund', { mode: 'error' })
    await expect(refundLabel(id, opts())).rejects.toMatchObject({ kind: 'server' })
    await control('refund', { mode: 'ok' })
    expect(await refundLabel(id, opts())).toEqual({ kind: 'accepted' })
    expect((await getTransaction(id, opts())).state).toBe('refunded')
  })
})

describe('words from Shippo', () => {
  test('messages are cleaned and capped; an address that is not https is dropped', () => {
    expect(messagesOf({ messages: [{ text: ' Bad address ' }, { text: 'Bad address' }, { text: '' }, 'plain'] })).toEqual(['Bad address', 'plain'])
    expect(messagesOf({ detail: 'Nope' })).toEqual(['Nope'])
    expect(messagesOf(null)).toEqual([])
    expect(messagesOf({ messages: [{ text: 'x'.repeat(500) }] })[0]).toHaveLength(300)
    expect(httpsAddress('https://a.test/x')).toBe('https://a.test/x')
    for (const bad of ['http://a.test', 'javascript:alert(1)', 'data:text/html,x', '//a.test', '', null, 5]) expect(httpsAddress(bad)).toBeNull()
  })
})
