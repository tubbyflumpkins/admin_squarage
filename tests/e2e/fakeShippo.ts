import { expect } from '@playwright/test'
import { E2E_FAKE_SHIPPO } from '../../scripts/e2eEnv'
import type { FakeListMode, FakePurchaseMode, FakeShippoMode, FakeShippoRequest } from '../../scripts/fakeShippo'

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
  /** How the next label purchases are answered (see scripts/fakeShippo.ts), until reset. */
  purchase: (mode: FakePurchaseMode, delayMs?: number) => control('purchase', { mode, delayMs }),
  /** How a refund is answered: ok, refused (the label was used), error. */
  refund: (mode: 'ok' | 'refused' | 'error' | 'refunderror' | 'refusesecond' | 'lost') => control('refund', { mode }),
  /** A purchase dropped in 'late' mode reaches Shippo's books now. */
  land: () => control('land', {}),
  /** How the list of transactions is answered: ok, error (every list), short or siblingserror (only the list of a rate that has labels), nofilter, smallpages or pagesof5 (a Shippo that ignored the rate filter, or the page size: a row a page, or 5 a page): see scripts/fakeShippo.ts. */
  list: (mode: FakeListMode) => control('list', { mode }),
  /** Labels still being made (WAITING) are made now. */
  finish: () => control('finish', {}),
  /** Refunds that were asked are final now (REFUNDPENDING becomes REFUNDED). */
  settle: () => control('settle', {}),
  /** The carrier rejected that transaction's refund: its word is REFUNDREJECTED, and a second ask for it is refused. */
  reject: (id: string) => control('reject', { id }),
  /** The tracking word the labels carry now: TRANSIT, DELIVERED, ... */
  track: (status: string) => control('track', { status }),
  /** Every label call so far: `{ method, path, body }`. */
  calls: async () => (await control('calls')) as { method: string; path: string; body: unknown }[],
  /** The transactions the fake holds (labels made), with their marks. */
  transactions: async () => (await control('transactions')) as { id: string; metadata: string; status: string; tracking: string }[],
  /** The rates it gave in quotes. */
  rates: async () => (await control('rates')) as { id: string; token: string; amount: string }[],
}
