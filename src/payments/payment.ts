// Stripe payments' types and constants. Pure and client-safe: no database, no Stripe.

/** What handling a Stripe event did, as stripe_events.outcome records it (varchar(40), no check: a new one needs no migration). */
export const OUTCOMES = ['paid', 'pending', 'failed', 'refunded', 'disputed', 'already_paid', 'cancelled', 'no_order', 'ignored'] as const
export type Outcome = (typeof OUTCOMES)[number]

/** The least Stripe charges in US dollars: 50 cents. An order totalling less has no payment link. */
export const MIN_CHARGE_CENTS = 50

/** A payment link's token: 22 url-safe characters (16 random bytes, base64url), as labs' share tokens are. */
export const PAY_TOKEN = /^[A-Za-z0-9_-]{22}$/

/** A new payment link's token: 16 random bytes from the platform's secure source, base64url without padding. */
export function newPayToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A payment link's address on this site, from its token: the customer's page (/pay/[token]). */
export function payPath(token: string): string {
  return `/pay/${token}`
}
