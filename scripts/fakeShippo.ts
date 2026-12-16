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
 * A test reads and steers it under /__fake/:
 * - GET /__fake/requests: every shipment asked for so far, `{ auth, body }` (the JSON as sent)
 * - POST /__fake/reset: no requests, every answer back to normal
 * - POST /__fake/answer `{ mode, delayMs? }`: what comes next, until reset. `mode`: `ok`; `error` (500); `ratelimit` (429);
 *   `unauthorized` (401); `rejected` (400); `norates` (SUCCESS with an empty list); `nonusd` (the first rate in CAD);
 *   `mixed` (the three good rates, a non-USD one, one with an amount that is not cents, one with no service level);
 *   `malformed` (an answer with no `rates` list); `notjson` (200 and not JSON); `slow` (the ok answer after `delayMs`, default 30000).
 *   `delayMs` delays any mode.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type FakeShippoRequest = { auth: string | null; body: unknown }
export type FakeShippoMode = 'ok' | 'error' | 'ratelimit' | 'unauthorized' | 'rejected' | 'norates' | 'nonusd' | 'mixed' | 'malformed' | 'notjson' | 'slow'

type State = { requests: FakeShippoRequest[]; mode: FakeShippoMode; delayMs: number }

const fresh = (): State => ({ requests: [], mode: 'ok', delayMs: 0 })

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
      if (path === '/shipments/' && request.method === 'POST') {
        const auth = request.headers.authorization ?? null
        const text = await read(request)
        let body: { address_from?: unknown; address_to?: unknown; parcels?: unknown } = {}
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
        if (state.mode === 'norates') rates = []
        if (state.mode === 'nonusd') rates = [rate('UPS', 'Ground', 'ups_ground', '9.00', 5, 'CAD'), ...goodRates(parcels).slice(1)]
        if (state.mode === 'mixed') {
          rates = [
            ...goodRates(parcels),
            rate('FedEx', 'Ground', 'fedex_ground', '9.00', 4, 'CAD'),
            rate('FedEx', '2Day', 'fedex_2_day', '9.999', 2),
            { ...rate('DHL', 'x', 'dhl_x', '9.00', 4), servicelevel: {} },
          ]
        }
        return reply(response, 200, { object_id: 'shp_fake', status: 'SUCCESS', rates, messages: [], test: true })
      }
      reply(response, 404, { detail: 'not found' })
    } catch {
      reply(response, 500, { detail: 'fake crashed' })
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
