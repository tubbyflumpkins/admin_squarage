import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { STRIPE_RETRIES, STRIPE_TIMEOUT_MS } from '@/payments/stripe'

// The function limits (maxDuration, seconds) of the routes that call Stripe, Shippo or Resend, read from the files:
// a route module pulls in the database client, so the text is read rather than the module imported.
const root = join(__dirname, '..', 'app', 'api')
const limitOf = (route: string) => {
  const found = /^export const maxDuration = (\d+)$/m.exec(readFileSync(join(root, route, 'route.ts'), 'utf8'))
  return found ? Number(found[1]) : null
}
const oneStripeCall = (STRIPE_TIMEOUT_MS / 1000) * (1 + STRIPE_RETRIES)

test.each([
  ['stripe/webhook', 60],
  ['store/checkout', 60],
  ['store/checkout/[checkoutId]/shipping', 60],
  ['store/order/[[...token]]', 30],
])('%s may run %i seconds: past one Stripe call with its retry, within what a project not on Fluid may set', (route, seconds) => {
  expect(limitOf(route)).toBe(seconds)
  expect(seconds).toBeGreaterThan(oneStripeCall)
  expect(seconds).toBeLessThanOrEqual(60)
})
