import { isProduction } from '@/lib/production'
import type { RateSource } from './rates'

// The one rate source until carrier rates are built (task A3): a flat test rate, for development only. On only
// when STORE_TEST_FLAT_RATE_CENTS holds a whole number AND the app is not running in production (isProduction,
// src/lib/production.ts: the same test the Stripe test-key guard uses, src/payments/stripe.ts). Unset, not a whole
// number, or in production: no rates, so nothing can be paid for delivery.

/** What the test offer is called: the word "test" is in it, so it is never taken for a real rate. */
export const TEST_FLAT_RATE_LABEL = 'Standard shipping (test)'

/** A whole number of cents, 0 to 9,999,999, and nothing else (no sign, no decimal point, no spaces inside). */
const WHOLE = /^\d{1,7}$/

/** The flat test rate in cents, or null when it is off (unset, not a whole number, or production). */
export function testFlatRateCents(env: { [name: string]: string | undefined }): number | null {
  if (isProduction(env)) return null
  const value = env.STORE_TEST_FLAT_RATE_CENTS?.trim() ?? ''
  return WHOLE.test(value) ? Number(value) : null
}

/** The flat test rate as a rate source: one carrier offer at that amount to any address, or `no_rates` while it is off. Read at each quote. */
export function testFlatRateSource(env: { [name: string]: string | undefined } = process.env): RateSource {
  return {
    async quote() {
      const cents = testFlatRateCents(env)
      return cents === null ? 'no_rates' : [{ kind: 'carrier', label: TEST_FLAT_RATE_LABEL, amountCents: cents }]
    },
  }
}
