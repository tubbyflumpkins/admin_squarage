import { expect } from '@playwright/test'
import { E2E_FAKE_STRIPE } from '../../scripts/e2eEnv'
import type { FakeCall } from '../../scripts/fakeStripe'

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
  answer: (next: { create?: 'ok' | 'error' | 'nosecret'; expire?: 'ok' | 'error'; tax?: 'active' | 'pending' | 'error'; registration?: boolean }) => control('answer', next),
  /** A session the fake holds, made by it or invented. */
  session: (id: string, status: 'open' | 'complete' | 'expired') => control('sessions', { id, status }),
  /** A session's client secret as the fake holds it (read straight from it, as Stripe's GET answers; recorded as a call). */
  clientSecretOf: async (id: string): Promise<string | null> => {
    const response = await fetch(`${E2E_FAKE_STRIPE}/v1/checkout/sessions/${id}`)
    expect(response.ok, `the fake Stripe holds ${id.slice(-6)}`).toBe(true)
    return ((await response.json()) as { client_secret: string | null }).client_secret
  },
}

/** A call's form as an object (the SDK's form-encoded body, `line_items[0][quantity]` and so on). */
export const formOf = (call: FakeCall) => Object.fromEntries(call.form)
