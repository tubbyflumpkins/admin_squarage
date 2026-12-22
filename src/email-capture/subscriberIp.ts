import { bearerMatches } from '@/store/auth'
import { customerAddress } from '@/store/clientAddress'
import { clientIp } from './request'

// Its own file, not request.ts: the bearer check needs `node:crypto`, and the middleware imports request.ts.

/**
 * Whose sign-up this is, for the rate limit and the row. The website, in admin mode, relays the popup's sign-up
 * from its own server, so the caller is then the website and the visitor's address is in `X-Store-Client-IP`. That
 * header is believed when, and only when, the request also carries the store's bearer secret (`secret`:
 * STORE_API_SECRET), exactly as the checkout's routes believe it: anyone can send a header. Without the bearer,
 * with a wrong one, with no secret set here, or with a header that is no address, it is the caller's own
 * (clientIp): the browser's own call, as the popup has always made it. The bearer changes nothing else: the
 * capture key is still what lets a request in.
 */
export function subscriberIp(headers: Headers, secret: string | undefined): string {
  const caller = clientIp(headers)
  if (!bearerMatches(headers.get('authorization'), secret)) return caller
  return customerAddress(headers.get('x-store-client-ip'), caller)
}
