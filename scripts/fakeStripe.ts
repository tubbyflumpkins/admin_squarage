/**
 * The browser tests' stand-in for Stripe (npm run e2e; never under src/, never in production). scripts/e2e-server.ts
 * starts it on 127.0.0.1, and the run's server is pointed at it by STRIPE_API_BASE with an invented test key
 * (scripts/e2eEnv.ts; src/payments/stripe.ts honours that only with a test key and outside production).
 *
 * It answers the five calls admin makes, as docs.stripe.com documents them:
 * - POST /v1/checkout/sessions: a new open session, id `cs_test_fake…`, as an embedded one answers (ui_mode
 *   `embedded_page`, no url, a client secret `<id>_secret_fake…`, the return_url, automatic_tax, expires_at and metadata sent)
 * - POST /v1/checkout/sessions/:id/expire: an open one is expired; any other is refused (400); one it never
 *   made is 404 resource_missing
 * - GET /v1/checkout/sessions/:id: the session as it is (its client secret too), or 404
 * - GET /v1/tax/settings: Stripe Tax's settings, `active` by default (`pending`, with `head_office` missing, when told)
 * - GET /v1/tax/registrations: the active registrations, one California one by default (none when told)
 *
 * A spec reads and steers it under /__fake/ (fakeStripe in tests/e2e/pay.ts):
 * - GET /__fake/requests: every Stripe call so far, `{ method, path, form }` (the form-encoded body as pairs)
 * - POST /__fake/reset: no calls, no sessions, every answer back to normal
 * - POST /__fake/answer `{ create?: 'ok' | 'error' | 'nosecret', expire?: 'ok' | 'error', tax?: 'active' | 'pending' | 'error',
 *   registration?: boolean }`: what comes next, until reset (`nosecret`: a session with no client secret;
 *   `error`: a 500 Stripe says not to retry; `tax`: the tax settings' status, or both tax reads failing;
 *   `registration` false: no active tax registration)
 * - POST /__fake/sessions `{ id, status }`: a session it holds, made or invented (`open`, `complete`, `expired`); an
 *   invented one is embedded with a client secret, no return address, no tax and no metadata, expiring in a day
 * Nothing it holds is real: no key reaches it but the invented one.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

type Status = 'open' | 'complete' | 'expired'
export type FakeCall = { method: string; path: string; form: [string, string][] }
/** A session the fake holds: what retrieve answers. */
type Held = { status: Status; clientSecret: string | null; returnUrl: string | null; automaticTax: boolean; expiresAt: number; metadata: Record<string, string> }
type State = {
  calls: FakeCall[]
  sessions: Map<string, Held>
  create: 'ok' | 'error' | 'nosecret'
  expire: 'ok' | 'error'
  tax: 'active' | 'pending' | 'error'
  registration: boolean
  made: number
}

const STATUSES: readonly Status[] = ['open', 'complete', 'expired']
const SESSION_PATH = /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)(\/expire)?$/

function fresh(): State {
  return { calls: [], sessions: new Map(), create: 'ok', expire: 'ok', tax: 'active', registration: true, made: 0 }
}

function reply(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_fake', ...headers })
  response.end(JSON.stringify(body))
}

const sessionOf = (id: string, held: Held) => ({
  id,
  object: 'checkout.session',
  status: held.status,
  ui_mode: 'embedded_page',
  url: null,
  client_secret: held.clientSecret,
  return_url: held.returnUrl,
  automatic_tax: { enabled: held.automaticTax, status: null },
  expires_at: held.expiresAt,
  metadata: held.metadata,
})
const inADay = () => Math.floor(Date.now() / 1000) + 24 * 60 * 60
/** Stripe Tax's settings as GET /v1/tax/settings answers them (docs.stripe.com/api/tax/settings/retrieve). */
const taxSettingsOf = (status: 'active' | 'pending') => ({
  object: 'tax.settings',
  defaults: { tax_behavior: null, tax_code: 'txcd_10000000' },
  head_office: status === 'active' ? { address: { country: 'US', state: 'CA', city: null, line1: null, line2: null, postal_code: null } } : null,
  livemode: false,
  status,
  status_details: status === 'active' ? { active: {} } : { pending: { missing_fields: ['head_office'] } },
})
const missing = { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout.session' } }
const failing = { error: { type: 'api_error', message: 'The fake Stripe was told to fail.' } }

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 1_000_000) request.destroy()
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

function control(state: State, request: IncomingMessage, path: string, body: string, response: ServerResponse): boolean {
  if (request.method === 'GET' && path === '/__fake/requests') {
    reply(response, 200, state.calls)
    return true
  }
  if (request.method !== 'POST') return false
  const asked = (body ? JSON.parse(body) : {}) as Record<string, unknown>
  if (path === '/__fake/reset') {
    Object.assign(state, fresh())
  } else if (path === '/__fake/answer') {
    if (asked.create === 'ok' || asked.create === 'error' || asked.create === 'nosecret') state.create = asked.create
    if (asked.expire === 'ok' || asked.expire === 'error') state.expire = asked.expire
    if (asked.tax === 'active' || asked.tax === 'pending' || asked.tax === 'error') state.tax = asked.tax
    if (typeof asked.registration === 'boolean') state.registration = asked.registration
  } else if (path === '/__fake/sessions') {
    if (typeof asked.id !== 'string' || !STATUSES.includes(asked.status as Status)) {
      reply(response, 400, { error: 'id and status (open, complete, expired)' })
      return true
    }
    const held = state.sessions.get(asked.id)
    const status = asked.status as Status
    state.sessions.set(asked.id, held ? { ...held, status } : { status, clientSecret: `${asked.id}_secret_fakeInvented`, returnUrl: null, automaticTax: false, expiresAt: inADay(), metadata: {} })
  } else {
    return false
  }
  reply(response, 200, { ok: true })
  return true
}

/** Answers one Stripe call. */
function stripe(state: State, request: IncomingMessage, path: string, body: string, response: ServerResponse) {
  const noRetry = { 'stripe-should-retry': 'false' }
  if (request.method === 'POST' && path === '/v1/checkout/sessions') {
    if (state.create === 'error') return reply(response, 500, failing, noRetry)
    state.made += 1
    const id = `cs_test_fake${state.made}_${Math.random().toString(36).slice(2, 10)}`
    const form = new URLSearchParams(body)
    const held: Held = {
      status: 'open',
      clientSecret: state.create === 'nosecret' ? null : `${id}_secret_fake${Math.random().toString(36).slice(2, 10)}`,
      returnUrl: form.get('return_url'),
      automaticTax: form.get('automatic_tax[enabled]') === 'true',
      expiresAt: Number(form.get('expires_at') ?? inADay()),
      // metadata[key]=value pairs, as sent
      metadata: Object.fromEntries([...form].flatMap(([key, value]) => {
        const named = /^metadata\[([^\]]+)\]$/.exec(key)
        return named ? [[named[1], value]] : []
      })),
    }
    state.sessions.set(id, held)
    return reply(response, 200, sessionOf(id, held))
  }
  if (request.method === 'GET' && (path === '/v1/tax/settings' || path === '/v1/tax/registrations')) {
    if (state.tax === 'error') return reply(response, 500, failing, noRetry)
    if (path === '/v1/tax/settings') return reply(response, 200, taxSettingsOf(state.tax))
    const data = state.registration ? [{ id: 'taxreg_fake1', object: 'tax.registration', country: 'US', country_options: { us: { state: 'CA', type: 'state_sales_tax' } }, status: 'active' }] : []
    return reply(response, 200, { object: 'list', url: '/v1/tax/registrations', has_more: false, data })
  }
  const match = SESSION_PATH.exec(path)
  if (!match) return reply(response, 404, { error: { type: 'invalid_request_error', message: 'The fake Stripe has no such route.' } })
  const [, id, expire] = match
  const held = state.sessions.get(id)
  if (expire && request.method === 'POST') {
    if (state.expire === 'error') return reply(response, 500, failing, noRetry)
    if (!held) return reply(response, 404, missing)
    if (held.status !== 'open') return reply(response, 400, { error: { type: 'invalid_request_error', message: 'Only Checkout Sessions with a status of open can be expired.' } })
    held.status = 'expired'
    return reply(response, 200, sessionOf(id, held))
  }
  if (!expire && request.method === 'GET') return held ? reply(response, 200, sessionOf(id, held)) : reply(response, 404, missing)
  return reply(response, 404, { error: { type: 'invalid_request_error', message: 'The fake Stripe has no such route.' } })
}

/** Starts the fake on 127.0.0.1:`port` (0: any free port). Resolves once it listens; rejects if the port is taken. */
export function startFakeStripe(port: number): Promise<Server> {
  const state = fresh()
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    readBody(request)
      .then((body) => {
        if (path.startsWith('/__fake/')) {
          if (!control(state, request, path, body, response)) reply(response, 404, { error: 'no such control' })
          return
        }
        state.calls.push({ method: request.method ?? '', path, form: [...new URLSearchParams(body)] })
        stripe(state, request, path, body, response)
      })
      .catch(() => reply(response, 400, { error: 'unreadable request' }))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
