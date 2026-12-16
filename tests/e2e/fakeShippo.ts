import { expect } from '@playwright/test'
import { E2E_FAKE_SHIPPO } from '../../scripts/e2eEnv'
import type { FakeShippoMode, FakeShippoRequest } from '../../scripts/fakeShippo'

// The fake Shippo the run's servers talk to (scripts/fakeShippo.ts, started by scripts/e2e-server.ts). A spec reads
// what it was asked and sets how it answers next. One worker: the specs take it one at a time.

async function control(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${E2E_FAKE_SHIPPO}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
  expect(response.ok, `the fake Shippo's ${path}`).toBe(true)
  return response.json()
}

export const fakeShippo = {
  /** No requests, every answer normal. */
  reset: () => control('reset', {}),
  /** Every shipment asked for since the last reset. */
  requests: async () => (await control('requests')) as FakeShippoRequest[],
  /** How the next shipments are answered, until reset. */
  answer: (mode: FakeShippoMode, delayMs?: number) => control('answer', { mode, delayMs }),
}
