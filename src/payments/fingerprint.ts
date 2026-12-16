import 'server-only'
import { createHash } from 'node:crypto'
import type { SessionRequest } from './session'

// A session's fingerprint: what the checkout reuses a stored session by (checkout.ts). A stored open session is
// handed back only when it was built from the request the order makes now, so a deploy that changes
// sessionRequest (a tax code, say), a changed STRIPE_TAX_PICKUP_LOCATION, or any change to the order's lines,
// shipping or email never leaves a customer paying under the old request.

/** The one key the fingerprint goes under in the session's own metadata (never the payment intent's). */
export const FINGERPRINT_KEY = 'request_fingerprint'

/** A value with every object's keys sorted, so the same content serializes the same whatever the key order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
  }
  return value
}

/**
 * The fingerprint of a session request: SHA-256, hex, of its canonical JSON, with `expires_at` (a clock, not
 * content) and the fingerprint itself left out.
 */
export function requestFingerprint(request: SessionRequest): string {
  const { expires_at: _expires, metadata, ...rest } = request
  const { [FINGERPRINT_KEY]: _own, ...ownMetadata } = metadata as Record<string, string>
  return createHash('sha256').update(JSON.stringify(canonical({ ...rest, metadata: ownMetadata }))).digest('hex')
}

/** The request with its fingerprint in the session's metadata, as the checkout sends it. */
export function fingerprinted(request: SessionRequest): SessionRequest {
  return { ...request, metadata: { ...request.metadata, [FINGERPRINT_KEY]: requestFingerprint(request) } }
}
