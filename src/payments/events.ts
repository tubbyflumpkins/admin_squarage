import { z } from 'zod'
import type { StripeEvent } from './stripe'

// What a Stripe event means for an order. Pure: no database, no Stripe, no clock.
//
// Events are snapshot events at the account's API version (pinned 2026-11-18.endive), and only the fields below
// are read, each checked with zod before it is used; an event missing one the handler needs is `ignore`, never
// a throw. Field names, checked against the installed SDK's types (node_modules/stripe/esm/resources) and the
// object pages on docs.stripe.com:
// - Checkout Session (Checkout/Sessions.d.ts; docs.stripe.com/api/checkout/sessions/object): `id`, `mode`,
//   `payment_status` ('paid' | 'unpaid' | 'no_payment_required'), `client_reference_id`, `payment_intent`
//   (an id, unexpanded in an event), `amount_total`, `total_details.amount_tax`, `automatic_tax.enabled` and
//   `.status` ('complete' when Stripe Tax worked it out), `customer_details.email`, and the shipping address at
//   `collected_information.shipping_details.address` (this API version's place for it; there is no top-level
//   `shipping_details` on the session any more).
// - Charge (Charges.d.ts; docs.stripe.com/api/charges/object): `id`, `payment_intent`, `amount_refunded`.
// - Dispute (Disputes.d.ts; docs.stripe.com/api/disputes/object): `id`, `payment_intent`.

/** A paid Checkout Session, as the webhook pays an order from it. `orderId` null: the session named no order. */
export type PaidSession = {
  sessionId: string
  paymentIntentId: string
  orderId: string | null
  /** What Stripe took (amount_total). */
  amountCents: number
  /** The tax Stripe Tax worked out (total_details.amount_tax), or null when it did not. */
  taxCents: number | null
  /** The customer's email from Stripe, or '' (fills the order's only when it has none). */
  email: string
  /** The shipping address from Stripe as one text, or '' (fills the order's only when it has none). */
  address: string
}

export type Effect =
  | { kind: 'pay'; paid: PaidSession }
  | { kind: 'pending'; sessionId: string; paymentIntentId: string; orderId: string | null }
  | { kind: 'fail'; sessionId: string; paymentIntentId: string; orderId: string }
  | { kind: 'expired'; sessionId: string; orderId: string }
  | { kind: 'refund'; chargeId: string; paymentIntentId: string; refundedCents: number }
  | { kind: 'dispute'; disputeId: string; paymentIntentId: string }
  | { kind: 'ignore' }

const IGNORE: Effect = { kind: 'ignore' }

/** The longest email and address an order keeps (saveOrderDetails' own limits). */
const EMAIL_MAX = 320
const ADDRESS_MAX = 2_000

const id = z.string().min(1).max(255)
const cents = z.number().int().min(0)
const text = z.string().nullish()

const address = z.object({ line1: text, line2: text, city: text, state: text, postal_code: text, country: text })

const session = z.object({
  id,
  mode: z.string(),
  payment_status: z.string(),
  client_reference_id: id.nullable(),
  payment_intent: id.nullable(),
  amount_total: cents.nullable(),
  total_details: z.object({ amount_tax: cents }).nullish(),
  automatic_tax: z.object({ enabled: z.boolean(), status: z.string().nullish() }).nullish(),
  customer_details: z.object({ email: text }).nullish(),
  collected_information: z.object({ shipping_details: z.object({ address: address.nullish() }).nullish() }).nullish(),
})
type Session = z.infer<typeof session>

const charge = z.object({ id, payment_intent: id.nullable(), amount_refunded: cents })
const dispute = z.object({ id, payment_intent: id.nullable() })

/** Stripe's address as the order keeps one: the street lines, then "City, ST 10001", then the country unless US. */
export function addressText(from: z.infer<typeof address> | null | undefined): string {
  if (!from) return ''
  const part = (value: string | null | undefined) => value?.trim() ?? ''
  const city = [part(from.city) + (part(from.state) ? `, ${part(from.state)}` : ''), part(from.postal_code)].filter(Boolean).join(' ').replace(/^, /, '')
  const country = part(from.country).toUpperCase() === 'US' ? '' : part(from.country)
  const lines = [part(from.line1), part(from.line2), city, country].filter(Boolean).join('\n')
  return lines.length > ADDRESS_MAX ? '' : lines
}

function emailOf(found: Session): string {
  const email = found.customer_details?.email?.trim() ?? ''
  return email.length <= EMAIL_MAX && z.email().safeParse(email).success ? email : ''
}

/** The paid session, or null when a field paying needs is missing. */
function paidOf(found: Session): PaidSession | null {
  if (found.payment_intent === null || found.amount_total === null) return null
  const taxed = found.automatic_tax?.enabled === true && found.automatic_tax.status === 'complete'
  if (taxed && !found.total_details) return null
  return {
    sessionId: found.id,
    paymentIntentId: found.payment_intent,
    orderId: found.client_reference_id,
    amountCents: found.amount_total,
    taxCents: taxed ? found.total_details!.amount_tax : null,
    email: emailOf(found),
    address: addressText(found.collected_information?.shipping_details?.address),
  }
}

/**
 * What an event means (the webhook acts on it, webhook.ts):
 * - `checkout.session.completed`, payment_status `paid` → `pay`; `unpaid` (a bank payment started) → `pending`;
 * - `checkout.session.async_payment_succeeded` → `pay`; `checkout.session.async_payment_failed` → `fail`;
 * - `checkout.session.expired` → `expired`;
 * - `charge.refunded` → `refund`, with the charge's amount_refunded (its total refunded so far);
 * - `charge.dispute.created` → `dispute`;
 * - anything else, a session not in payment mode, or one missing a field needed → `ignore`.
 * A paid session naming no order is still a payment (for no order); the later events need the order named.
 */
export function effectOf(event: StripeEvent): Effect {
  const object = event.data.object
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const parsed = session.safeParse(object)
      if (!parsed.success || parsed.data.mode !== 'payment') return IGNORE
      const found = parsed.data
      const { id: sessionId, payment_intent: paymentIntentId, client_reference_id: orderId } = found
      if (event.type === 'checkout.session.expired') return orderId === null ? IGNORE : { kind: 'expired', sessionId, orderId }
      if (event.type === 'checkout.session.async_payment_failed') {
        return orderId === null || paymentIntentId === null ? IGNORE : { kind: 'fail', sessionId, paymentIntentId, orderId }
      }
      if (event.type === 'checkout.session.completed' && found.payment_status === 'unpaid') {
        return paymentIntentId === null ? IGNORE : { kind: 'pending', sessionId, paymentIntentId, orderId }
      }
      if (found.payment_status !== 'paid') return IGNORE
      const paid = paidOf(found)
      return paid ? { kind: 'pay', paid } : IGNORE
    }
    case 'charge.refunded': {
      const parsed = charge.safeParse(object)
      if (!parsed.success || parsed.data.payment_intent === null) return IGNORE
      return { kind: 'refund', chargeId: parsed.data.id, paymentIntentId: parsed.data.payment_intent, refundedCents: parsed.data.amount_refunded }
    }
    case 'charge.dispute.created': {
      const parsed = dispute.safeParse(object)
      if (!parsed.success || parsed.data.payment_intent === null) return IGNORE
      return { kind: 'dispute', disputeId: parsed.data.id, paymentIntentId: parsed.data.payment_intent }
    }
    default:
      return IGNORE
  }
}

/**
 * The id of the object an event is about, as stripe_events.object_id records it: a checkout event's is the
 * session's id (cs_…), charge.refunded's the charge's (ch_…, py_…), charge.dispute.created's the dispute's
 * (du_…, dp_…). '' when it has none Stripe would write.
 */
export function objectIdOf(event: StripeEvent): string {
  const parsed = z.object({ id }).safeParse(event.data.object)
  return parsed.success ? parsed.data.id : ''
}
