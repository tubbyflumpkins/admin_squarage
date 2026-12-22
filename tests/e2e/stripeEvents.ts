import { createHmac } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import { E2E_WEBHOOK_SECRET } from '../../scripts/e2eEnv'

// How the specs that talk to Stripe's webhook sign and send an event (webhook.spec.ts, pay.spec.ts). Not a spec
// itself. Each event is signed with the run's invented secret (E2E_WEBHOOK_SECRET), by Stripe's documented
// scheme (docs.stripe.com/webhooks, "verify manually": t=<seconds>,v1=<HMAC-SHA256 of "t.body">), since a spec
// cannot import the SDK's own helper (only src/payments/stripe.ts may, and it is server-only); the server
// verifies each with the SDK. Every id, email and address is invented, and a spec names its own event ids so it
// can delete their stripe_events rows.

export const unique = () => crypto.randomUUID().replace(/-/g, '')

/** Stripe's signature header for a body, at a time (seconds; now by default), with a secret (the run's by default). */
export function signed(body: string, at = Math.floor(Date.now() / 1000), secret = E2E_WEBHOOK_SECRET): string {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`
}

/** Posts an event as Stripe would, signed (or with the header given); the status it answers. */
export async function deliver(request: APIRequestContext, body: string, signature = signed(body)): Promise<number> {
  const response = await request.post('/api/stripe/webhook', { data: body, headers: { 'content-type': 'application/json', 'stripe-signature': signature } })
  return response.status()
}

/** The API version the app is pinned to (STRIPE_API_VERSION in src/payments/stripe.ts, which a spec cannot import): the version every event here says it is at. */
export const PINNED_API_VERSION = '2026-11-18.endive'

/** An event's body as Stripe sends it (a snapshot event at the pinned API version, or at `apiVersion`). */
export function eventBody(type: string, object: Record<string, unknown>, over: { id: string; livemode?: boolean; apiVersion?: string | null }): { id: string; body: string } {
  const body = JSON.stringify({ id: over.id, object: 'event', api_version: over.apiVersion === undefined ? PINNED_API_VERSION : over.apiVersion, created: Math.floor(Date.now() / 1000), livemode: over.livemode ?? false, pending_webhooks: 1, request: null, type, data: { object } })
  return { id: over.id, body }
}

export type Payment = { orderId: string | null; session: string; intent: string; amount: number; tax?: number }

/** A Checkout Session as its events carry it (the fields events.ts reads, and some it does not). */
export function sessionObject(pay: Payment, paymentStatus: 'paid' | 'unpaid', who: { email: string; street: string }, status = 'complete') {
  return {
    id: pay.session,
    object: 'checkout.session',
    mode: 'payment',
    status,
    payment_status: paymentStatus,
    currency: 'usd',
    client_reference_id: pay.orderId,
    metadata: { order_id: pay.orderId },
    payment_intent: pay.intent,
    amount_total: pay.amount,
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: pay.tax ?? 0 },
    automatic_tax: { enabled: pay.tax !== undefined, status: pay.tax !== undefined ? 'complete' : null, liability: null, provider: null },
    customer_details: { email: who.email, address: null, name: 'Invented Person' },
    collected_information: { shipping_details: { name: 'Invented Person', address: { line1: who.street, line2: null, city: 'Testville', state: 'NY', postal_code: '10001', country: 'US' } } },
  }
}
