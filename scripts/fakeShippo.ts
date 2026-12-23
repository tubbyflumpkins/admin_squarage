/**
 * A stand-in for Shippo (tests and local runs; never under src/, never in production). The shipping tests point
 * src/shipping/shippo.ts at it with SHIPPO_API_BASE=http://127.0.0.1:<port> and an invented test key. Nothing it
 * holds is real: no key reaches it but the invented one, and it buys nothing.
 *
 * It answers the one call admin makes, as docs.goshippo.com documents it:
 * - POST /shipments/: a shipment with `status: SUCCESS` and `rates`, three of them for any shipment (UPS Ground,
 *   UPS 2nd Day Air and USPS Priority Mail, in dollars as strings, each with `servicelevel { name, token }`,
 *   `currency: USD` and `estimated_days`), priced by the number of parcels. A request without `Authorization:
 *   ShippoToken <key>`, or without address_from, address_to and parcels, is refused (401, 400).
 *
 * Labels (task A6) are bought, found and given back as docs.goshippo.com documents them:
 * - POST /shipments/ also remembers each rate it gave (`object_id`, the parcel count), so a rate can be read and bought.
 * - GET /rates/<id>: that rate, 404 when it was never given.
 * - POST /transactions/ `{ rate, async, label_file_type, metadata }`: a purchase. One transaction a parcel, all of the rate; the answer is the
 *   first (SUCCESS, a tracking number, an https label and tracking address, `metadata` as sent). No Authorization: 401.
 * - GET /transactions/<id>, and GET /transactions/?rate=&results=&page=: transactions, `{ next, results }`. As Shippo's real list does, a row's `rate` is the rate's id (a STRING), where a single transaction's is an object.
 * - POST /refunds/ `{ transaction }`: `{ status: QUEUED }` and the transaction becomes REFUNDPENDING.
 * - /__fake/purchase `{ mode, delayMs? }` steers the next purchases (ok; `declined`: a transaction in ERROR with a message; `rejected`: 400;
 *   `error`: 500 and nothing made; `lostafter`: the transaction is made and the connection dropped; `lostbefore`: connection dropped, nothing made;
 *   `slowafter`: made, answered only after `delayMs`; `notjson`: made, a 200 that is not JSON; `queued`: made, WAITING until /__fake/finish; `results`:
 *   a multi-parcel answer as `{ results: [...] }`; `late`: the connection is dropped and nothing made until /__fake/land; `slowsecond`: a multi-parcel
 *   purchase whose first label is made and whose others are WAITING until /__fake/finish; `failsecond`: a multi-parcel purchase whose first label is made and whose others are in ERROR, no label made), /__fake/refund `{ mode: ok | refused | error | refunderror | refusesecond | lost }` (lost: the refund is answered QUEUED and the transaction stays SUCCESS; refunderror: the transaction becomes REFUNDERROR; refusesecond: the second refund asked is refused), /__fake/land, /__fake/list `{ mode: ok | error | short | siblingserror }` (the
 *   transactions list. `error`: every list is a 500. The next two touch only the list of a rate that HAS transactions, so the check before a purchase still
 *   passes and the read of the other labels after it does not: `short` answers with the rate's first transaction alone, as if the others were not listed
 *   yet; `siblingserror` answers 500. Answers of a Shippo that did not do as asked, of which no part may read as the whole list: `nofilter` gives every transaction of the account whatever `rate` says; `smallpages` gives a rate's list one row a page and `pagesof5` gives every list 5 rows a page, each with a `next` and each answering the `page` asked for), /__fake/track `{ status }` (the tracking word a transaction now carries: TRANSIT, DELIVERED, ...), /__fake/finish (waiting
 *   transactions become SUCCESS), /__fake/settle (refunds that were asked become final: REFUNDPENDING becomes REFUNDED), /__fake/reject `{ id }` (the carrier rejected that transaction's refund: REFUNDREJECTED, and a second ask for it is refused), /__fake/calls (every label call: `{ method, path, body }`, no key), /__fake/transactions (what the fake holds).
 *
 * A test reads and steers it under /__fake/:
 * - GET /__fake/requests: every shipment asked for so far, `{ auth, body }` (the JSON as sent)
 * - POST /__fake/reset: no requests, every answer back to normal
 * - POST /__fake/answer `{ mode, delayMs? }`: what comes next, until reset. `mode`: `ok`; `error` (500); `ratelimit` (429);
 *   `unauthorized` (401); `rejected` (400); `norates` (SUCCESS with an empty list); `noratesbusy` (the same, with a carrier's message that it timed out); `noratestoomany` (the same, with what UPS answers when it is asked too often: two messages of code 10429 among others); `otheronly` (rates, none of them UPS's: USPS and FedEx); `nonusd` (the first rate in CAD);
 *   `mixed` (the three good rates, a non-USD one, one with an amount that is not cents, one with no service level);
 *   `malformed` (an answer with no `rates` list); `notjson` (200 and not JSON); `slow` (the ok answer after `delayMs`, default 30000).
 *   `delayMs` delays any mode.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type FakeShippoRequest = { auth: string | null; body: unknown }
/** What Shippo's test key answered when UPS was asked too often (2026-12-22): no rates, status SUCCESS, and these among its messages. */
const TOO_MANY = [
  { source: 'UPS', code: '10429', text: 'Hard: Too Many Requests' },
  { source: 'Shippo', code: '', text: "Carrier account shippo_fake_account doesn't support one or more shipment options" },
  { source: 'UPS', code: '', text: 'Shipment origin is out of service area for UPS Master account from CA' },
  { source: 'UPS', code: '10429', text: 'Hard: Too Many Requests' },
]

export type FakeShippoMode = 'ok' | 'error' | 'ratelimit' | 'unauthorized' | 'rejected' | 'norates' | 'noratesbusy' | 'noratestoomany' | 'otheronly' | 'nonusd' | 'mixed' | 'malformed' | 'notjson' | 'slow'

export type FakePurchaseMode = 'ok' | 'declined' | 'rejected' | 'error' | 'lostafter' | 'lostbefore' | 'slowafter' | 'notjson' | 'queued' | 'results' | 'late' | 'slowsecond' | 'failsecond'
export type FakeListMode = 'ok' | 'error' | 'short' | 'siblingserror' | 'nofilter' | 'smallpages' | 'pagesof5'

type FakeRate = { id: string; amount: string; provider: string; name: string; token: string; parcels: number; shipment: string }
type FakeShipment = { id: string; metadata: string; address_to: unknown; parcels: unknown[] }
type FakeTransaction = {
  id: string
  rate: string
  metadata: string
  status: 'SUCCESS' | 'ERROR' | 'WAITING' | 'REFUNDPENDING' | 'REFUNDERROR' | 'REFUNDED' | 'REFUNDREJECTED'
  tracking: string
  trackingStatus: string
  amount: string
  provider: string
  name: string
  token: string
  messages: unknown[]
  createdAt: string
}

type State = {
  requests: FakeShippoRequest[]
  mode: FakeShippoMode
  delayMs: number
  rates: Map<string, FakeRate>
  transactions: FakeTransaction[]
  calls: { method: string; path: string; body: unknown }[]
  purchase: { mode: FakePurchaseMode; delayMs: number }
  refund: 'ok' | 'refused' | 'error' | 'refunderror' | 'refusesecond' | 'lost'
  refundCalls: number
  shipments: Map<string, FakeShipment>
  late: Record<string, unknown> | null
  list: FakeListMode
  track: string
  counter: number
}

const fresh = (): State => ({
  requests: [],
  mode: 'ok',
  delayMs: 0,
  rates: new Map(),
  transactions: [],
  calls: [],
  purchase: { mode: 'ok', delayMs: 0 },
  refund: 'ok',
  refundCalls: 0,
  shipments: new Map(),
  late: null,
  list: 'ok',
  track: 'UNKNOWN',
  counter: 0,
})

function rate(provider: string, name: string, token: string, amount: string, days: number | null, currency = 'USD') {
  return {
    object_id: `rate_fake_${token}`,
    amount,
    currency,
    provider,
    servicelevel: { name, token },
    estimated_days: days,
    carrier_account: 'ca_fake',
    test: true,
  }
}

/** The three rates for a shipment of `parcels` parcels: each service costs more for each parcel. */
function goodRates(parcels: number) {
  const cents = (base: number) => ((base * parcels) / 100).toFixed(2)
  return [
    rate('UPS', 'Ground', 'ups_ground', cents(1210), 5),
    rate('UPS', 'Second Day Air', 'ups_second_day_air', cents(3480), 2),
    rate('USPS', 'Priority Mail', 'usps_priority', cents(2655), 3),
  ]
}

function read(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(typeof body === 'string' ? body : JSON.stringify(body))
}

const money = (amount: string) => amount
/** A parcel as Shippo's own answer gives it back: the three sides sorted longest first, and every measure as text with four decimals (sent 18x18x34, read back 34.0000 x 18.0000 x 18.0000). */
function realParcel(shipmentId: string, at: number, sent: Record<string, unknown>) {
  const sides = [sent.length, sent.width, sent.height].map(Number).sort((a, b) => b - a)
  return { object_id: `prc_${shipmentId}_${at}`, length: sides[0].toFixed(4), width: sides[1].toFixed(4), height: sides[2].toFixed(4), distance_unit: sent.distance_unit ?? 'in', weight: Number(sent.weight).toFixed(4), mass_unit: sent.mass_unit ?? 'lb' }
}
const wholeAnswer = (one: FakeTransaction, state: State) => {
  const tracked = one.status === 'SUCCESS' || one.status === 'REFUNDPENDING' ? { status: state.track, status_details: '', status_date: '2026-12-16T10:00:00.000Z' } : { status: 'UNKNOWN', status_details: '', status_date: null }
  const unmade = one.status === 'ERROR' || one.status === 'WAITING'
  return {
    object_id: one.id,
    object_state: 'VALID',
    status: one.status,
    object_created: one.createdAt,
    test: true,
    rate: { object_id: one.rate, amount: money(one.amount), currency: 'USD', provider: one.provider, servicelevel_name: one.name, servicelevel_token: one.token },
    // A label that failed, or is still being made, has no number and no file yet
    tracking_number: unmade ? '' : one.tracking,
    tracking_status: tracked,
    tracking_url_provider: unmade ? '' : `https://fake-carrier.test/track/${one.tracking}`,
    label_url: unmade ? '' : `https://fake-shippo.test/labels/${one.id}.pdf`,
    messages: one.messages,
    metadata: one.metadata,
  }
}

/** The label calls: rates, purchases, transactions and refunds. A request without the key is refused first. */
async function labelCalls(state: State, request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
  const url = new URL(request.url ?? '', 'http://fake')
  const text = request.method === 'POST' ? await read(request) : ''
  let body: Record<string, unknown> = {}
  try {
    body = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
  } catch {}
  const auth = request.headers.authorization ?? null
  state.calls.push({ method: request.method ?? '', path: `${url.pathname}${url.search}`, body: request.method === 'POST' ? body : null })
  if (!auth || !/^ShippoToken \S+$/.test(auth)) return reply(response, 401, { detail: 'Invalid token' })

  const rateMatch = /^\/rates\/([^/]+)$/.exec(path)
  if (rateMatch && request.method === 'GET') {
    const found = state.rates.get(decodeURIComponent(rateMatch[1]))
    if (!found) return reply(response, 404, { detail: 'Not found' })
    return reply(response, 200, { object_id: found.id, amount: found.amount, currency: 'USD', provider: found.provider, servicelevel: { name: found.name, token: found.token }, estimated_days: 3, shipment: found.shipment, test: true })
  }

  const shipmentMatch = /^\/shipments\/([^/]+)$/.exec(path)
  if (shipmentMatch && request.method === 'GET') {
    const found = state.shipments.get(decodeURIComponent(shipmentMatch[1]))
    return found ? reply(response, 200, { object_id: found.id, metadata: found.metadata, address_to: found.address_to, parcels: found.parcels.map((one, at) => realParcel(found.id, at, one as Record<string, unknown>)) }) : reply(response, 404, { detail: 'Not found' })
  }

  if (path === '/transactions/' && request.method === 'POST') {
    const mode = state.purchase.mode
    if (mode === 'lostbefore') return void request.socket.destroy()
    if (mode === 'late') {
      state.late = body
      return void request.socket.destroy()
    }
    if (mode === 'error') return reply(response, 500, { detail: 'fake failure' })
    const rate = state.rates.get(String(body.rate ?? ''))
    if (mode === 'rejected' || !rate) return reply(response, 400, { detail: rate ? 'The label was refused.' : 'Rate not found.' })
    if (mode === 'declined') {
      state.counter += 1
      const one: FakeTransaction = { id: `txn_fake_${state.counter}`, rate: rate.id, metadata: String(body.metadata ?? ''), status: 'ERROR', tracking: '', trackingStatus: 'UNKNOWN', amount: rate.amount, provider: rate.provider, name: rate.name, token: rate.token, createdAt: new Date().toISOString(), messages: [{ source: rate.provider, code: 'address', text: 'The address could not be found by the carrier.' }] }
      state.transactions.push(one)
      return reply(response, 201, wholeAnswer(one, state))
    }
    const made: FakeTransaction[] = []
    for (let parcel = 0; parcel < rate.parcels; parcel += 1) {
      state.counter += 1
      made.push({ id: `txn_fake_${state.counter}`, rate: rate.id, metadata: parcel === 0 ? String(body.metadata ?? '') : '', status: mode === 'queued' || (mode === 'slowsecond' && parcel > 0) ? 'WAITING' : mode === 'failsecond' && parcel > 0 ? 'ERROR' : 'SUCCESS', tracking: `FAKE${100_000 + state.counter}`, trackingStatus: 'UNKNOWN', amount: rate.amount, provider: rate.provider, name: rate.name, token: rate.token, createdAt: new Date().toISOString(), messages: [] })
    }
    state.transactions.push(...made)
    if (mode === 'lostafter') return void request.socket.destroy()
    if (state.purchase.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.purchase.delayMs))
    if (mode === 'notjson') return reply(response, 200, '<html>not json</html>')
    if (mode === 'results') return reply(response, 200, { results: made.map((one) => wholeAnswer(one, state)) })
    return reply(response, 201, wholeAnswer(made[0], state))
  }

  const oneMatch = /^\/transactions\/([^/]+)$/.exec(path)
  if (oneMatch && request.method === 'GET') {
    const found = state.transactions.find((one) => one.id === decodeURIComponent(oneMatch[1]))
    return found ? reply(response, 200, wholeAnswer(found, state)) : reply(response, 404, { detail: 'Not found' })
  }
  if (path === '/transactions/' && request.method === 'GET') {
    if (state.list === 'error') return reply(response, 500, { detail: 'fake failure' })
    const rate = url.searchParams.get('rate')
    // The page size asked for is not honoured: `smallpages` gives a rate's list a row at a time, `pagesof5` gives every list Shippo's default of 5 a
    // page; both name a `next` and answer the `page` asked for. `nofilter`: the `rate` filter is not applied
    const size = rate !== null && state.list === 'smallpages' ? 1 : state.list === 'pagesof5' ? 5 : Math.min(100, Math.max(1, Number(url.searchParams.get('results') ?? 5)))
    const page = Math.max(1, Number(url.searchParams.get('page') ?? 1))
    let all = state.transactions.filter((one) => rate === null || state.list === 'nofilter' || one.rate === rate)
    // The read of a bought rate's labels, failing or short: the rate's other transactions are there, and this answer does not show them
    if (rate !== null && all.length > 0 && state.list === 'siblingserror') return reply(response, 500, { detail: 'fake failure' })
    if (rate !== null && state.list === 'short') all = all.slice(0, 1)
    const slice = all.slice((page - 1) * size, page * size)
    return reply(response, 200, { next: page * size < all.length ? `${url.origin}/transactions/?page=${page + 1}&results=${size}` : null, previous: null, results: slice.map((one) => ({ ...wholeAnswer(one, state), rate: one.rate })) })
  }

  if (path === '/refunds/' && request.method === 'POST') {
    const found = state.transactions.find((one) => one.id === body.transaction)
    if (!found) return reply(response, 400, { detail: 'Transaction not found.' })
    state.refundCalls += 1
    if (state.refund === 'error') return reply(response, 500, { detail: 'fake failure' })
    // A refund the carrier rejected (/__fake/reject) is not taken a second time
    if (found.status === 'REFUNDREJECTED') return reply(response, 200, { object_id: 'refund_fake', status: 'ERROR', transaction: found.id })
    if (state.refund === 'refunderror') {
      found.status = 'REFUNDERROR'
      return reply(response, 200, { object_id: 'refund_fake', status: 'QUEUED', transaction: found.id })
    }
    if (state.refund === 'refusesecond' && state.refundCalls === 2) return reply(response, 200, { object_id: 'refund_fake', status: 'ERROR', transaction: found.id })
    if (state.refund === 'refused') return reply(response, 200, { object_id: 'refund_fake', status: 'ERROR', transaction: found.id })
    // The refund is taken and then never registers: the transaction stays SUCCESS
    if (state.refund === 'lost') return reply(response, 200, { object_id: 'refund_fake', status: 'QUEUED', transaction: found.id })
    found.status = 'REFUNDPENDING'
    return reply(response, 200, { object_id: 'refund_fake', status: 'QUEUED', transaction: found.id })
  }
  reply(response, 404, { detail: 'not found' })
}

export function startFakeShippo(port: number): Promise<Server> {
  let state = fresh()
  const server = createServer(async (request, response) => {
    const path = (request.url ?? '').split('?')[0]
    try {
      if (path === '/__fake/requests' && request.method === 'GET') return reply(response, 200, state.requests)
      if (path === '/__fake/reset' && request.method === 'POST') {
        state = fresh()
        return reply(response, 200, {})
      }
      if (path === '/__fake/answer' && request.method === 'POST') {
        const asked = JSON.parse((await read(request)) || '{}') as { mode?: FakeShippoMode; delayMs?: number }
        state.mode = asked.mode ?? 'ok'
        state.delayMs = asked.delayMs ?? (state.mode === 'slow' ? 30_000 : 0)
        return reply(response, 200, {})
      }
      if (path === '/__fake/purchase' && request.method === 'POST') {
        const asked = JSON.parse((await read(request)) || '{}') as { mode?: FakePurchaseMode; delayMs?: number }
        state.purchase = { mode: asked.mode ?? 'ok', delayMs: asked.delayMs ?? 0 }
        return reply(response, 200, {})
      }
      if (path === '/__fake/refund' && request.method === 'POST') {
        state.refund = (JSON.parse((await read(request)) || '{}') as { mode?: State['refund'] }).mode ?? 'ok'
        return reply(response, 200, {})
      }
      if (path === '/__fake/list' && request.method === 'POST') {
        state.list = (JSON.parse((await read(request)) || '{}') as { mode?: State['list'] }).mode ?? 'ok'
        return reply(response, 200, {})
      }
      if (path === '/__fake/track' && request.method === 'POST') {
        state.track = (JSON.parse((await read(request)) || '{}') as { status?: string }).status ?? 'UNKNOWN'
        return reply(response, 200, {})
      }
      if (path === '/__fake/land' && request.method === 'POST') {
        // A purchase whose answer was dropped ('late') reaches Shippo's books only now: its transactions appear, marked as the press marked them
        const asked = state.late
        const rate = asked ? state.rates.get(String(asked.rate ?? '')) : undefined
        if (!asked || !rate) return reply(response, 400, { detail: 'nothing is late' })
        for (let parcel = 0; parcel < rate.parcels; parcel += 1) {
          state.counter += 1
          state.transactions.push({ id: `txn_fake_${state.counter}`, rate: rate.id, metadata: parcel === 0 ? String(asked.metadata ?? '') : '', status: 'SUCCESS', tracking: `FAKE${100_000 + state.counter}`, trackingStatus: 'UNKNOWN', amount: rate.amount, provider: rate.provider, name: rate.name, token: rate.token, createdAt: new Date().toISOString(), messages: [] })
        }
        state.late = null
        return reply(response, 200, {})
      }
      if (path === '/__fake/finish' && request.method === 'POST') {
        for (const one of state.transactions) if (one.status === 'WAITING') one.status = 'SUCCESS'
        return reply(response, 200, {})
      }
      if (path === '/__fake/reject' && request.method === 'POST') {
        const id = (JSON.parse((await read(request)) || '{}') as { id?: string }).id
        for (const one of state.transactions) if (one.id === id) one.status = 'REFUNDREJECTED'
        return reply(response, 200, {})
      }
      if (path === '/__fake/settle' && request.method === 'POST') {
        for (const one of state.transactions) if (one.status === 'REFUNDPENDING') one.status = 'REFUNDED'
        return reply(response, 200, {})
      }
      if (path === '/__fake/calls' && request.method === 'GET') return reply(response, 200, state.calls)
      if (path === '/__fake/rates' && request.method === 'GET') return reply(response, 200, [...state.rates.values()])
      if (path === '/__fake/transactions' && request.method === 'GET') return reply(response, 200, state.transactions)
      if (path === '/shipments/' && request.method === 'POST') {
        const auth = request.headers.authorization ?? null
        const text = await read(request)
        let body: { address_from?: unknown; address_to?: unknown; parcels?: unknown; metadata?: unknown } = {}
        try {
          body = JSON.parse(text)
        } catch {}
        state.requests.push({ auth, body })
        if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs))
        if (!auth || !/^ShippoToken \S+$/.test(auth) || state.mode === 'unauthorized') return reply(response, 401, { detail: 'Invalid token' })
        if (state.mode === 'error') return reply(response, 500, { detail: 'fake failure' })
        if (state.mode === 'ratelimit') return reply(response, 429, { detail: 'fake throttle' })
        if (state.mode === 'rejected' || !body.address_from || !body.address_to || !Array.isArray(body.parcels) || body.parcels.length === 0) return reply(response, 400, { detail: 'fake refusal' })
        if (state.mode === 'notjson') return reply(response, 200, '<html>not json</html>')
        if (state.mode === 'malformed') return reply(response, 200, { status: 'SUCCESS', messages: [] })
        const parcels = body.parcels.length
        let rates: unknown[] = goodRates(parcels)
        if (state.mode === 'norates' || state.mode === 'noratesbusy' || state.mode === 'noratestoomany') rates = []
        if (state.mode === 'otheronly') rates = [goodRates(parcels)[2], rate('FedEx', 'Ground', 'fedex_ground', '19.90', 4)]
        if (state.mode === 'nonusd') rates = [rate('UPS', 'Ground', 'ups_ground', '9.00', 5, 'CAD'), ...goodRates(parcels).slice(1)]
        if (state.mode === 'mixed') {
          rates = [
            ...goodRates(parcels),
            rate('FedEx', 'Ground', 'fedex_ground', '9.00', 4, 'CAD'),
            rate('FedEx', '2Day', 'fedex_2_day', '9.999', 2),
            { ...rate('DHL', 'x', 'dhl_x', '9.00', 4), servicelevel: {} },
          ]
        }
        // Each rate gets an id of its own and is remembered with the parcel count, so it can be read and bought later
        state.counter += 1
        const shipmentId = `shp_fake_${state.counter}`
        state.shipments.set(shipmentId, { id: shipmentId, metadata: String((body as { metadata?: unknown }).metadata ?? ''), address_to: body.address_to, parcels: body.parcels as unknown[] })
        const numbered = rates.map((one) => {
          const given = one as { object_id: string; amount: string; provider: string; servicelevel?: { name?: string; token?: string }; currency: string }
          const id = `rate_fake_${state.counter}_${given.servicelevel?.token ?? 'none'}`
          if (given.currency === 'USD' && given.servicelevel?.token) state.rates.set(id, { id, amount: given.amount, provider: given.provider, name: given.servicelevel.name ?? '', token: given.servicelevel.token, parcels, shipment: shipmentId })
          return { ...given, object_id: id, shipment: shipmentId }
        })
        const messages = state.mode === 'noratesbusy' ? [{ source: 'UPS', code: '', text: 'UPS: The request timed out.' }] : state.mode === 'noratestoomany' ? TOO_MANY : []
        return reply(response, 200, { object_id: shipmentId, status: 'SUCCESS', rates: numbered, messages, test: true })
      }
      return await labelCalls(state, request, response, path)
    } catch {
      reply(response, 500, { detail: 'fake crashed' })
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
