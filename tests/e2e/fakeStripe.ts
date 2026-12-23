import { expect } from '@playwright/test'
import { E2E_FAKE_STRIPE, E2E_WEBHOOK_SECRET } from '../../scripts/e2eEnv'
import type { FakeCall, FakeEvent, FakePromotion, FakeRefund, PaidWith } from '../../scripts/fakeStripe'

// The fake Stripe the run's server talks to (scripts/fakeStripe.ts, started by scripts/e2e-server.ts). A spec
// reads what it was sent and sets what it answers next. One worker: the specs take it one at a time.

async function control(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${E2E_FAKE_STRIPE}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
  expect(response.ok, `the fake Stripe's ${path}`).toBe(true)
  return response.json()
}

export const fakeStripe = {
  /** No calls, no sessions, every answer normal. */
  reset: () => control('reset', {}),
  /** Every Stripe call since the last reset. */
  calls: async () => (await control('requests')) as FakeCall[],
  /** What the next calls answer, until reset. */
  answer: (next: { create?: 'ok' | 'error' | 'nosecret' | 'unselected'; expire?: 'ok' | 'error'; update?: 'ok' | 'error' | 'after'; address?: 'ok' | 'refuse'; read?: 'ok' | 'error'; tax?: 'active' | 'pending' | 'error'; registration?: boolean; promotion?: 'ok' | 'error'; refund?: 'ok' | 'disputed' | 'balance' | 'permission' | 'approval' | 'error' | 'pending' }) => control('answer', next),
  /** A session the fake holds, made by it or invented. */
  session: (id: string, status: 'open' | 'complete' | 'expired') => control('sessions', { id, status }),
  /**
   * A session made at the fake by the spec itself, not by the app (recorded as a call): the form as Stripe's API
   * takes it. For a stored session the app did not build as it builds one now (one from before fingerprints, say).
   */
  make: async (form: Record<string, string>): Promise<string> => {
    const response = await fetch(`${E2E_FAKE_STRIPE}/v1/checkout/sessions`, { method: 'POST', body: new URLSearchParams(form) })
    expect(response.ok, 'the fake Stripe made a session').toBe(true)
    return ((await response.json()) as { id: string }).id
  },
  /** Every session the fake holds, and its status. */
  sessions: async () => (await control('sessions')) as { id: string; status: 'open' | 'complete' | 'expired' }[],
  /**
   * From now until reset the fake sends `checkout.session.expired`, signed with the run's secret, to the server at
   * `base` for every session expired through its API, as Stripe does (ids `<prefix>…`, for the spec to delete).
   * `at_create`: delivered, and answered, before the next session is made; `held`: when deliverHeld is called.
   */
  sendsExpired: (base: string | undefined, when: 'at_create' | 'held', prefix: string) => control('events', { to: `${base}/api/stripe/webhook`, secret: E2E_WEBHOOK_SECRET, prefix, when }),
  /** Delivers the events held, now; what was delivered and what the server answered each. */
  deliverHeld: async () => ((await control('deliver', {})) as { sent: FakeEvent[] }).sent,
  /** Every event the fake has delivered since the last reset. */
  sent: async () => (await control('events')) as FakeEvent[],
  /**
   * The open session `id` paid (scripts/fakeStripe.ts, /__fake/complete): its completed event is held until deliverHeld.
   * `rate` `second` picks the second option, `none` takes the shipping off; the numbers can be replaced to make a wrong amount.
   */
  complete: async (id: string, over: { broken?: string[]; paymentStatus?: string; type?: string; rate?: 'second' | 'none'; taxCents?: number; email?: string | null; name?: string; intent?: string; subtotalCents?: number; shippingCents?: number; currency?: string } = {}) =>
    (await control('complete', { id, ...over })) as { event: string; intent: string },
  /**
   * The customer applies a discount code to the open session `id` on the page (/__fake/apply; no call of the app carries it):
   * `percentOff` off its lines (10 with none), by the promotion code `promotion`. Answers whether the session took it: a
   * session not made to take codes (a link's) refuses, as Stripe does, unless `force` (a session changed outside the app).
   */
  apply: async (id: string, over: { promotion?: string; percentOff?: number; force?: boolean } = {}): Promise<boolean> => {
    const response = await fetch(`${E2E_FAKE_STRIPE}/__fake/apply`, { method: 'POST', body: JSON.stringify({ id, ...over }) })
    return response.ok
  },
  /** Every promotion code the fake holds since the last reset: made by the app, or held by a spec. */
  promotions: async () => (await control('promotions')) as FakePromotion[],
  /** A promotion code that exists already at Stripe, active, with this id: one admin made earlier (its id stored beside a subscriber). */
  hold: async (id: string, code: string) => void (await control('hold', { id, code })),
  /** A refund or dispute for a payment intent, held until deliverHeld; the charge names `orderId` in its metadata when given. */
  charge: async (over: { type: 'refund' | 'dispute'; intent: string; orderId?: string; amount?: number; refunded?: number }) => (await control('charge', over)) as { event: string },
  /** A payment that exists already at Stripe (an order the spec wrote as paid), so the app can refund it; `method` is how it was paid (a card with none). */
  payment: async (over: { intent: string; amount: number; refunded?: number; orderId?: string; method?: PaidWith }) => void (await control('payment', over)),
  /** Every refund the app has made at the fake since the last reset: the payment, the cents, the idempotency key and the order named. */
  refunds: async () => (await control('refunds')) as FakeRefund[],
  /** The refunds asked for that wait for a reviewer at the fake (`answer({ refund: 'approval' })`): the payment and the cents of each. */
  approvals: async () => (await control('approvals')) as { intent: string; amount: number }[],
  /** A reviewer answers every request waiting: approved, each refund is made by the fake itself, with its `charge.refunded`; denied, nothing is. */
  approve: async (how: { deny?: boolean } = {}) => void (await control('approve', how)),
  /** A session's client secret as the fake holds it (read straight from it, as Stripe's GET answers; recorded as a call). */
  clientSecretOf: async (id: string): Promise<string | null> => {
    const response = await fetch(`${E2E_FAKE_STRIPE}/v1/checkout/sessions/${id}`)
    expect(response.ok, `the fake Stripe holds ${id.slice(-6)}`).toBe(true)
    return ((await response.json()) as { client_secret: string | null }).client_secret
  },
}

/** A call's form as an object (the SDK's form-encoded body, `line_items[0][quantity]` and so on). */
export const formOf = (call: FakeCall) => Object.fromEntries(call.form)
