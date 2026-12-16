import { createRateLimit } from '@/lib/rateLimit'

// How often a customer's payment link may be opened and paid from, per running server instance (in memory,
// fixed windows: src/lib/rateLimit.ts). Pure: the middleware counts the page, the checkout route counts Pay.

/** What a visitor over a minute's limit is answered, with 429. */
export const TOO_MANY_TRIES = 'Too many tries. Wait a minute and try again.'
/** What Pay on a link over its hour's limit of new sessions is answered, with 429. */
export const TOO_MANY_TRIES_HOUR = 'Too many tries. Try again in an hour.'

/** A refused Pay: the words, and the seconds left in the window it met (Retry-After). */
export type Refusal = { words: string; retryAfterSeconds: number }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A path segment is never longer than this as a key: a pay token is 22 characters. */
const KEY_MAX = 64

/**
 * The pay link's limits: Pay (the checkout) 5 a minute per address, and 20 new sessions an hour per link (counted
 * only once the address has passed, and only when the checkout is about to make a new session: handing back the
 * link's open session again costs nothing); the page 60 a minute per address. A refused Pay says which it met:
 * the minute's words, or the hour's, with the seconds left (the hour's whole 3600 if the count cannot say).
 */
export function payLimits() {
  const checkoutByAddress = createRateLimit({ windowMs: MINUTE, max: 5 })
  const checkoutByLink = createRateLimit({ windowMs: HOUR, max: 20 })
  const pageByAddress = createRateLimit({ windowMs: MINUTE, max: 60 })
  const left = (ms: number | null, whole: number) => Math.max(1, Math.ceil((ms ?? whole) / 1000))
  return {
    /** Null if this Pay from `address` may go on (it is counted), or the minute's refusal. */
    checkout(address: string, nowMs: number): Refusal | null {
      if (checkoutByAddress.allow(address, nowMs)) return null
      return { words: TOO_MANY_TRIES, retryAfterSeconds: left(checkoutByAddress.msLeft(address, nowMs), MINUTE) }
    },
    /** Null if the link `token` may have a new session made (it is counted), or the hour's refusal. */
    newSession(token: string, nowMs: number): Refusal | null {
      const link = token.slice(0, KEY_MAX)
      if (checkoutByLink.allow(link, nowMs)) return null
      return { words: TOO_MANY_TRIES_HOUR, retryAfterSeconds: left(checkoutByLink.msLeft(link, nowMs), HOUR) }
    },
    /** True if this page view may go on; counts it. */
    page(address: string, nowMs: number): boolean {
      return pageByAddress.allow(address, nowMs)
    },
  }
}
