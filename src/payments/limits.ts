import { createRateLimit } from '@/lib/rateLimit'

// How often a customer's payment link may be opened and paid from, per running server instance (in memory,
// fixed windows: src/lib/rateLimit.ts). Pure: the middleware counts the page, the checkout route counts Pay.

/** What a visitor over a limit is answered, with 429. */
export const TOO_MANY_TRIES = 'Too many tries. Wait a minute and try again.'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A path segment is never longer than this as a key: a pay token is 22 characters. */
const KEY_MAX = 64

/**
 * The pay link's limits: Pay (the checkout) 5 a minute per address and 20 an hour per link, the link counted
 * only once the address has passed; the page 60 a minute per address.
 */
export function payLimits() {
  const checkoutByAddress = createRateLimit({ windowMs: MINUTE, max: 5 })
  const checkoutByLink = createRateLimit({ windowMs: HOUR, max: 20 })
  const pageByAddress = createRateLimit({ windowMs: MINUTE, max: 60 })
  return {
    /** True if this Pay may go on; counts it. */
    checkout(address: string, token: string, nowMs: number): boolean {
      return checkoutByAddress.allow(address, nowMs) && checkoutByLink.allow(token.slice(0, KEY_MAX), nowMs)
    },
    /** True if this page view may go on; counts it. */
    page(address: string, nowMs: number): boolean {
      return pageByAddress.allow(address, nowMs)
    },
  }
}
