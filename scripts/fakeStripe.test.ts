// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fingerprinted } from '@/payments/fingerprint'
import { sessionRequest } from '@/payments/session'
import { payments, taxReadiness, type Payments } from '@/payments/stripe'
import { E2E_STRIPE_KEY } from './e2eEnv'
import { startFakeStripe, type FakeCall } from './fakeStripe'

vi.mock('@/db', () => ({ db: null }))

// The real SDK, through src/payments/stripe.ts, against the browser tests' fake: what the e2e run relies on
let server: Server
let base: string
let stripe: Payments

const control = (path: string, body?: unknown) =>
  fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())

beforeAll(async () => {
  server = await startFakeStripe(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  stripe = payments({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base })!
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(async () => {
  await control('reset', {})
})

const request = sessionRequest(
  { id: 'order-1', customerEmail: '', delivery: 'pickup', shippingCents: 0, taxCents: 0, items: [{ title: 'Pin', quantity: 1, unitCents: 500 }] },
  { tax: false },
  { baseUrl: 'http://127.0.0.1:3101', token: 'e2eInventedPayTokenAAA', now: new Date() },
)

test('an embedded session is made with a client secret, read back as it was made, and the call is there to read', async () => {
  const made = await stripe.createSession(request)
  expect(made.id).toMatch(/^cs_test_fake/)
  expect(made.clientSecret).toMatch(new RegExp(`^${made.id}_secret_fake`))
  const calls = (await control('requests')) as FakeCall[]
  expect(calls).toHaveLength(1)
  expect(calls[0].path).toBe('/v1/checkout/sessions')
  expect(Object.fromEntries(calls[0].form)).toMatchObject({ mode: 'payment', ui_mode: 'embedded_page', integration_identifier: 'hosted_web_0001', client_reference_id: 'order-1', 'line_items[0][price_data][unit_amount]': '500' })
  expect(await stripe.readSession(made.id)).toEqual({ status: 'open', clientSecret: made.clientSecret, returnUrl: request.return_url, automaticTax: false, expiresAt: request.expires_at, fingerprint: null })
  // A fingerprinted request: read back with its fingerprint
  const sent = fingerprinted(request)
  const second = await stripe.createSession(sent)
  expect((await stripe.readSession(second.id)).fingerprint).toBe(sent.metadata.request_fingerprint)
  await stripe.expireSession(made.id)
  expect((await stripe.readSession(made.id)).status).toBe('expired')
  expect((await stripe.readSession('cs_test_e2eInventedNever')).status).toBe('gone')
})

test('expire: open is expired, complete says so, one it never made is gone, and an expired one stays expired', async () => {
  const { id } = await stripe.createSession(request)
  expect(await stripe.expireSession(id)).toBe('expired')
  expect(await stripe.expireSession(id)).toBe('expired')
  await control('sessions', { id: 'cs_test_e2eInventedPaid', status: 'complete' })
  expect(await stripe.expireSession('cs_test_e2eInventedPaid')).toBe('complete')
  expect(await stripe.expireSession('cs_test_e2eInventedNever')).toBe('gone')
})

test('told to fail, it fails at once (no retry), and told nosecret it makes a session with no client secret', async () => {
  await control('answer', { create: 'error', expire: 'error' })
  await expect(stripe.createSession(request)).rejects.toThrow()
  await expect(stripe.expireSession('cs_test_e2eInventedAny')).rejects.toThrow()
  expect(((await control('requests')) as FakeCall[]).length).toBe(2)
  await control('answer', { create: 'nosecret', expire: 'ok' })
  await expect(stripe.createSession(request)).rejects.toThrow('no client secret')
})

test("Stripe Tax's two reads: ready by default; told pending, not set up; told no registration, none; told to fail, unknown", async () => {
  const env = { STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_API_BASE: base }
  expect(await taxReadiness(env)).toBe('ready')
  const paths = ((await control('requests')) as FakeCall[]).map((call) => `${call.method} ${call.path}`).sort()
  expect(paths).toEqual(['GET /v1/tax/registrations', 'GET /v1/tax/settings'])
  await control('answer', { tax: 'pending' })
  expect(await taxReadiness(env)).toBe('not_set_up')
  await control('answer', { tax: 'active', registration: false })
  expect(await taxReadiness(env)).toBe('no_registration')
  await control('answer', { tax: 'error' })
  expect(await taxReadiness(env)).toBe('unknown')
  await control('reset', {})
  expect(await taxReadiness(env)).toBe('ready')
})
