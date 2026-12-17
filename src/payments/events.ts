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
//   (an id, unexpanded in an event), `currency`, `metadata.order_id` (Session.metadata, on the Checkout.Session
//   every checkout.session.* event carries: Events.d.ts), `amount_total`, `total_details.amount_tax`, `automatic_tax.enabled` and
//   `.status` ('complete' when Stripe Tax worked it out), `customer_details.email`, and the shipping address at
//   `collected_information.shipping_details.address` (this API version's place for it; there is no top-level
//   `shipping_details` on the session any more).
// - Charge (Charges.d.ts; docs.stripe.com/api/charges/object): `id`, `currency`, `payment_intent`, `amount_refunded`,
//   and `metadata.order_id` (the session's payment_intent_data.metadata, which the charge inherits: seen on real
//   refunds, 2026-12-15).
// - Dispute (Disputes.d.ts; docs.stripe.com/api/disputes/object): `id`, `currency`, `payment_intent`. A Dispute's
//   own `metadata` is not its charge's (empty on a real one), and its `charge` is only an id in an event, so a
//   dispute cannot name its order without asking Stripe: it names none. `charge.dispute.closed` ("a dispute is
//   closed and the dispute status changes to lost, warning_closed, or won": docs.stripe.com/api/events/types)
//   also reads `status` and `amount` (the disputed amount, in cents).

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

/** How a dispute ended: Stripe's `lost`, `won` and `warning_closed`. */
export type DisputeResult = 'lost' | 'won' | 'closed'
const DISPUTE_RESULTS: Record<string, DisputeResult> = { lost: 'lost', won: 'won', warning_closed: 'closed' }

export type Effect =
  | { kind: 'pay'; paid: PaidSession }
  | { kind: 'pending'; sessionId: string; paymentIntentId: string; orderId: string | null }
  | { kind: 'fail'; sessionId: string; paymentIntentId: string; orderId: string | null }
  | { kind: 'expired'; sessionId: string; orderId: string | null }
  /** `orderId`: the order the charge's metadata.order_id names, or null. Only for an early refund (webhook.ts): refunds match by the payment. */
  | { kind: 'refund'; chargeId: string; paymentIntentId: string; refundedCents: number; orderId: string | null }
  | { kind: 'dispute'; disputeId: string; paymentIntentId: string }
  /** A dispute closed. `result`: `lost` (the bank kept the money), `won`, or `closed` (an inquiry closed with no chargeback: Stripe's `warning_closed`). `amountCents`: the disputed amount, or null when the event carries none. */
  | { kind: 'dispute_closed'; disputeId: string; paymentIntentId: string; result: DisputeResult; amountCents: number | null }
  /** A charge's event not in USD: no payment of ours. Recorded as matching no order, nothing changed. */
  | { kind: 'unmatched' }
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
  currency: z.string().nullish(),
  client_reference_id: id.nullable(),
  metadata: z.object({ order_id: z.string().nullish() }).nullish(),
  payment_intent: id.nullable(),
  amount_total: cents.nullable(),
  total_details: z.object({ amount_tax: cents }).nullish(),
  automatic_tax: z.object({ enabled: z.boolean(), status: z.string().nullish() }).nullish(),
  customer_details: z.object({ email: text }).nullish(),
  collected_information: z.object({ shipping_details: z.object({ address: address.nullish() }).nullish() }).nullish(),
})
type Session = z.infer<typeof session>

const charge = z.object({ id, currency: z.string(), payment_intent: id.nullable(), amount_refunded: cents, metadata: z.unknown().optional() })
/** The order a charge's metadata names (an id of ours, at most 255 characters), or null. */
const chargeOrderOf = (metadata: unknown): string | null => {
  const parsed = z.object({ order_id: id }).safeParse(metadata)
  return parsed.success ? parsed.data.order_id : null
}
const dispute = z.object({ id, currency: z.string(), payment_intent: id.nullable() })
const closedDispute = dispute.extend({ status: z.string(), amount: z.unknown().optional() })

/** Every session and charge the app makes is in US dollars. */
const isUsd = (currency: string | null | undefined) => currency?.toLowerCase() === 'usd'

/**
 * The order a session names, or null when it names none, or when it is not a session the app made: the app sets
 * both client_reference_id and metadata.order_id on every session (session.ts), always equal and in USD. A
 * Dashboard Payment Link can take client_reference_id from its address but cannot set metadata, so it never
 * names an order: its payment is counted as matching none.
 */
function orderNamed(found: Session): string | null {
  const reference = found.client_reference_id
  if (reference === null || found.metadata?.order_id !== reference || !isUsd(found.currency)) return null
  return reference
}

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
    orderId: orderNamed(found),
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
 * - `charge.refunded` → `refund`, with the charge's amount_refunded (its total refunded so far) and the order its
 *   metadata names;
 * - `charge.dispute.created` → `dispute`;
 * - `charge.dispute.closed` → `dispute_closed`, with how it ended (lost, won, or an inquiry closed) and the
 *   disputed amount; a status that is none of those is `ignore`;
 * - anything else, a session not in payment mode, or one missing a field needed → `ignore`.
 * A session names its order only when it is one the app made (orderNamed: client_reference_id equal to
 * metadata.order_id, in USD); any other is for no order, recorded as matching none. A charge's event not in USD
 * is `unmatched`.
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
      const { id: sessionId, payment_intent: paymentIntentId } = found
      const orderId = orderNamed(found)
      if (event.type === 'checkout.session.expired') return { kind: 'expired', sessionId, orderId }
      if (event.type === 'checkout.session.async_payment_failed') {
        return paymentIntentId === null ? IGNORE : { kind: 'fail', sessionId, paymentIntentId, orderId }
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
      if (!isUsd(parsed.data.currency)) return { kind: 'unmatched' }
      return {
        kind: 'refund',
        chargeId: parsed.data.id,
        paymentIntentId: parsed.data.payment_intent,
        refundedCents: parsed.data.amount_refunded,
        orderId: chargeOrderOf(parsed.data.metadata),
      }
    }
    case 'charge.dispute.created': {
      const parsed = dispute.safeParse(object)
      if (!parsed.success || parsed.data.payment_intent === null) return IGNORE
      if (!isUsd(parsed.data.currency)) return { kind: 'unmatched' }
      return { kind: 'dispute', disputeId: parsed.data.id, paymentIntentId: parsed.data.payment_intent }
    }
    case 'charge.dispute.closed': {
      const parsed = closedDispute.safeParse(object)
      if (!parsed.success || parsed.data.payment_intent === null) return IGNORE
      if (!isUsd(parsed.data.currency)) return { kind: 'unmatched' }
      const result = Object.hasOwn(DISPUTE_RESULTS, parsed.data.status) ? DISPUTE_RESULTS[parsed.data.status] : null
      if (result === null) return IGNORE
      const amount = cents.safeParse(parsed.data.amount)
      return { kind: 'dispute_closed', disputeId: parsed.data.id, paymentIntentId: parsed.data.payment_intent, result, amountCents: amount.success ? amount.data : null }
    }
    default:
      return IGNORE
  }
}

/**
 * The id of the object an event is about, as stripe_events.object_id records it: a checkout event's is the
 * session's id (cs_…), charge.refunded's the charge's (ch_…, py_…), charge.dispute.created's and charge.dispute.closed's the
 * dispute's (du_…, dp_…). '' when it has none Stripe would write.
 */
export function objectIdOf(event: StripeEvent): string {
  const parsed = z.object({ id }).safeParse(event.data.object)
  return parsed.success ? parsed.data.id : ''
}
