import 'server-only'
import { createHash } from 'node:crypto'
import { elementsFixedPart, type ElementsSessionRequest } from './elementsSession'
import type { SessionRequest } from './session'

// A session's fingerprint: what the checkout reuses a stored session by (checkout.ts). A stored open session is
// handed back only when it was built from the request the order makes now, at the Stripe API version requests are
// made at now: so a deploy that changes sessionRequest (a tax code, say), a changed STRIPE_TAX_PICKUP_LOCATION,
// a bump of the API version alone (the same request can mean another session under another version), or any
// change to the order's lines, shipping or email never leaves a customer paying under the old request.

/** The one key the fingerprint goes under in the session's own metadata (never the payment intent's). */
export const FINGERPRINT_KEY = 'request_fingerprint'

/** A value with every object's keys sorted, so the same content serializes the same whatever the key order. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
  }
  return value
}

/**
 * The fingerprint of a session request made at the Stripe API version `apiVersion` (stripe.ts's STRIPE_API_VERSION:
 * the checkout passes it): SHA-256, hex, of the canonical JSON of the version and the request, with `expires_at`
 * (a clock, not content) and the fingerprint itself left out (JSON leaves out a key whose value is undefined).
 */
export function requestFingerprint(request: SessionRequest, apiVersion: string): string {
  const content = { ...request, expires_at: undefined, metadata: { ...request.metadata, [FINGERPRINT_KEY]: undefined } }
  return createHash('sha256').update(JSON.stringify(canonical({ api_version: apiVersion, request: content }))).digest('hex')
}

/** The request with its fingerprint in the session's metadata, as the checkout sends it. The version is not sent with it. */
export function fingerprinted(request: SessionRequest, apiVersion: string): SessionRequest {
  return { ...request, metadata: { ...request.metadata, [FINGERPRINT_KEY]: requestFingerprint(request, apiVersion) } }
}

/**
 * A website checkout's session fingerprint (the start call reuses a checkout's session by it): SHA-256, hex, of
 * the API version and what of the request cannot be updated in place (elementsFixedPart: the kind of session, the
 * delivery shape, the return address, the excluded methods, the Link flag, the tax switch's fields). Lines, the
 * address and the offers are updated in place and are not in it.
 */
export function elementsFingerprint(request: ElementsSessionRequest, apiVersion: string): string {
  return createHash('sha256').update(JSON.stringify(canonical({ api_version: apiVersion, request: elementsFixedPart(request) }))).digest('hex')
}

/** A website checkout's request with its fingerprint in the session's metadata (never the payment intent's). */
export function elementsFingerprinted(request: ElementsSessionRequest, apiVersion: string): ElementsSessionRequest {
  return { ...request, metadata: { ...request.metadata, [FINGERPRINT_KEY]: elementsFingerprint(request, apiVersion) } }
}
