import { z } from 'zod'
import { addressText } from '@/payments/events'
import type { StripeEvent } from '@/payments/stripe'
import type { Offer } from '@/shipping/rates'
import type { ShipAddress, ShipTo } from './checkout'
import type { CheckoutRow } from './checkoutRows'

// What a Stripe event means for a website checkout, and whether the money that came is what the checkout asked
// for. Pure: no database, no Stripe, no clock. The webhook (src/payments/webhook.ts) hands an event here first:
// a session naming a `metadata.checkout_id` is a checkout's event and takes this path; any other session takes
// the old one, untouched.
//
// The session's fields are read with zod and only the ones named here. Field names are the Checkout Session's
// at the pinned API version (the same ones events.ts reads): `amount_total`, `amount_subtotal`,
// `total_details.amount_tax`, `shipping_cost.{amount_subtotal, shipping_rate}`, `customer_details.{email,name}`,
// and the address at `collected_information.shipping_details`.
//
// The checks fail closed. Each takes the row (the truth) and the paid session and answers whether the two
// agree. A disagreement never stops the order: the money came, so the order is made from what STRIPE says was
// paid, and a task for the owner says what to look at. Tax is never compared: it is stored as what Stripe took.

const id = z.string().min(1).max(255)
const cents = z.number().int().min(0)
const text = z.string().nullish()
const address = z.object({ line1: text, line2: text, city: text, state: text, postal_code: text, country: text })

const named = z.object({ id, mode: z.string(), metadata: z.object({ checkout_id: id }) })

const session = z.object({
  id,
  mode: z.string(),
  payment_status: z.string(),
  currency: text,
  metadata: z.object({ checkout_id: id, order_id: text }),
  payment_intent: id.nullable(),
  amount_total: cents.nullable(),
  amount_subtotal: cents.nullish(),
  total_details: z.object({ amount_tax: cents.nullish(), amount_shipping: cents.nullish() }).nullish(),
  shipping_cost: z.object({ amount_subtotal: cents.nullish(), shipping_rate: z.union([id, z.object({ id })]).nullish() }).nullish(),
  customer_details: z.object({ email: text, name: text }).nullish(),
  collected_information: z.object({ shipping_details: z.object({ name: text, address: address.nullish() }).nullish() }).nullish(),
})

/** An address as Stripe's session holds one, with every part cleaned to what the order keeps. */
export type StripeAddress = { name: string; address: ShipAddress | null }

/** What a paid session says, as the checks and the order read it. Never logged: it holds the customer's email and address. */
export type PaidFacts = {
  sessionId: string
  checkoutId: string
  /** `metadata.order_id`, or null when the session names none. */
  orderId: string | null
  paymentIntentId: string
  /** Lower case, or null when the session names none. */
  currency: string | null
  /** amount_total: everything Stripe took. */
  totalCents: number
  /** amount_subtotal: the lines, before shipping and tax. Null when the event carries none. */
  subtotalCents: number | null
  /** total_details.amount_tax: what Stripe took as tax (0 when none). */
  taxCents: number
  /** What Stripe took for shipping, before tax: the chosen rate's amount, else total_details.amount_shipping, else 0. */
  shippingCents: number
  /** Whether the session carries a chosen shipping rate at all. */
  hasShippingCost: boolean
  /** The shipping rate id Stripe names, or null. */
  rateId: string | null
  /** The customer's email when it is one an order may hold, else ''. */
  email: string
  /** The session's shipping name and address, or null when it has none. */
  shipTo: StripeAddress | null
}

/** What a checkout's session event means (src/payments/webhook.ts acts on it). */
export type CheckoutEffect =
  | { kind: 'paid'; facts: PaidFacts }
  /** A completed session that is unpaid (a bank payment started), or an async payment that failed: recorded, nothing else. */
  | { kind: 'not_paid'; sessionId: string; checkoutId: string }
  | { kind: 'expired'; sessionId: string; checkoutId: string }
  /** The event names a checkout but the session is not one this code can read: recorded, nothing else. */
  | { kind: 'unreadable' }

const EMAIL_MAX = 320
const NAME_MAX = 200

const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim()

function emailOf(value: string | null | undefined): string {
  const email = (value ?? '').trim()
  return email.length <= EMAIL_MAX && z.email().safeParse(email).success ? email : ''
}

function rateIdOf(value: string | { id: string } | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return typeof value === 'string' ? value : value.id
}

/** A shipping address as Stripe holds one, as the order keeps it, or null when it has no street, city or state. */
function addressOf(from: z.infer<typeof address> | null | undefined): ShipAddress | null {
  if (!from) return null
  const line2 = clean(from.line2)
  const shipped: ShipAddress = { line1: clean(from.line1), city: clean(from.city), state: clean(from.state), postal_code: clean(from.postal_code), country: 'US' }
  if (shipped.line1 === '' && shipped.city === '' && shipped.state === '' && shipped.postal_code === '') return null
  return line2 === '' ? shipped : { ...shipped, line2 }
}

const SESSION_TYPES = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired'] as const

/** The checkout a session event names (`metadata.checkout_id`), or null: not a checkout's event, so the old path handles it. */
export function checkoutIdOf(event: StripeEvent): string | null {
  if (!(SESSION_TYPES as readonly string[]).includes(event.type)) return null
  const found = named.safeParse(event.data.object)
  return found.success && found.data.mode === 'payment' ? found.data.metadata.checkout_id : null
}

/**
 * What a session event naming a checkout means: `paid` (completed or async succeeded, payment_status `paid`, with
 * a payment and an amount), `expired`, `not_paid` (unpaid, or an async payment that failed), or `unreadable`.
 * Only for an event checkoutIdOf named.
 */
export function checkoutEffectOf(event: StripeEvent): CheckoutEffect {
  const parsed = session.safeParse(event.data.object)
  if (!parsed.success) return { kind: 'unreadable' }
  const found = parsed.data
  const checkoutId = found.metadata.checkout_id
  if (event.type === 'checkout.session.expired') return { kind: 'expired', sessionId: found.id, checkoutId }
  if (event.type === 'checkout.session.async_payment_failed' || found.payment_status === 'unpaid') return { kind: 'not_paid', sessionId: found.id, checkoutId }
  if (found.payment_status !== 'paid' || found.payment_intent === null || found.amount_total === null) return { kind: 'unreadable' }
  const rate = rateIdOf(found.shipping_cost?.shipping_rate)
  const shipping = found.shipping_cost?.amount_subtotal ?? found.total_details?.amount_shipping ?? 0
  const details = found.collected_information?.shipping_details
  const where = addressOf(details?.address)
  return {
    kind: 'paid',
    facts: {
      sessionId: found.id,
      checkoutId,
      orderId: found.metadata.order_id?.trim() || null,
      paymentIntentId: found.payment_intent,
      currency: found.currency ? found.currency.toLowerCase() : null,
      totalCents: found.amount_total,
      subtotalCents: found.amount_subtotal ?? null,
      taxCents: found.total_details?.amount_tax ?? 0,
      shippingCents: shipping,
      hasShippingCost: found.shipping_cost != null,
      rateId: rate,
      email: emailOf(found.customer_details?.email),
      shipTo: details ? { name: clean(details.name), address: where } : null,
    },
  }
}

// The row a paid session is checked against

/** What the checks read of the checkout's row. */
export type PaidRow = Pick<CheckoutRow, 'id' | 'status' | 'orderId' | 'sessionId' | 'subtotalCents' | 'delivery' | 'shipTo' | 'offers' | 'contact'>

/**
 * The tasks a paid checkout can raise, each at most once per order. Each is the order's title text after
 * "Order #N": `taskTitle` puts them together, and the SQL builds the same text (paidStatements.ts).
 */
export const CHECKOUT_FLAGS = ['amount', 'delivery_choice', 'delivery', 'lines', 'late', 'old_session'] as const
export type Flag = (typeof CHECKOUT_FLAGS)[number]

const TASK_ENDS: Record<Flag, string> = {
  amount: ' was paid an amount that does not match its checkout. Check it before building.',
  delivery_choice: ' was paid without a known delivery choice. Check what was charged for shipping.',
  delivery: ': the paid delivery does not match the checkout. Check the address and shipping before building.',
  lines: ": the paid amount does not match the checkout's lines.",
  late: ' was paid after its checkout expired. Check it before building.',
  old_session: ' was paid through an old checkout session. Check the amount.',
}

/** The words of a flag's task after "Order #N" (never a customer's name or address). */
export const taskEnd = (flag: Flag): string => TASK_ENDS[flag]

/** A flag's task for an order, as the SQL titles it: "Order #12 was paid after its checkout expired. Check it before building." */
export const taskTitle = (flag: Flag, number: number): string => `Order #${number}${TASK_ENDS[flag]}`

/** The task for a payment that arrived for a checkout that does not exist: names the payment by its last six characters, as the dispute task does. */
export const unknownCheckoutTitle = (paymentIntentId: string): string => `A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`

/** The flags that make an order's outcome `paid_differs` (the Money card says Stripe took other than the order): the rest only raise a task. */
const DIFFERS: readonly Flag[] = ['amount', 'delivery_choice', 'delivery', 'lines']
export const differs = (flags: readonly Flag[]): boolean => flags.some((flag) => DIFFERS.includes(flag))

// Comparing an address

const same = (a: string | undefined, b: string | undefined) => clean(a).toLowerCase() === clean(b).toLowerCase()

/** Two addresses are one when every part is, trimmed and case-insensitive, a line 2 that is empty equal to none. */
export function sameAddress(a: ShipAddress, b: ShipAddress): boolean {
  return same(a.line1, b.line1) && same(a.line2, b.line2) && same(a.city, b.city) && same(a.state, b.state) && same(a.postal_code, b.postal_code) && same(a.country, b.country)
}

// The checks

/** The stored offer whose Stripe rate id the paid session names: null for a pickup, no offers stored, no rate named, or a rate that is none of them. */
export function matchedOffer(row: PaidRow, facts: PaidFacts): Offer | null {
  if (row.delivery !== 'ship' || row.offers === null || facts.rateId === null) return null
  return row.offers.options.find((offer) => offer.id === facts.rateId) ?? null
}

/**
 * The pre-tax check, as settled: `amount_total` minus the tax Stripe took must equal the frozen subtotal plus the
 * stored offer's amount (0 for a pickup). A delivery whose offer cannot be found cannot be compared, so it does not
 * match (the delivery check says why). Not in US dollars: it does not match either.
 */
export function amountMatches(row: PaidRow, facts: PaidFacts): boolean {
  if (facts.currency !== 'usd') return false
  const shipping = row.delivery === 'pickup' ? 0 : matchedOffer(row, facts)?.amountCents
  if (shipping === undefined) return false
  return facts.totalCents - facts.taxCents === row.subtotalCents + shipping
}

/**
 * The delivery check, fail closed. For a `ship` checkout the rate id Stripe names must be one of the row's stored
 * offers and the session's shipping address must equal the row's `ship_to`; the row may legitimately say "address
 * in flight" (`ship_to` set, `offers` null: a session paid in that window was paid with the OLD address and
 * offers, which the row no longer holds), and that is a mismatch too, as is no shipping on a delivery. A `pickup`
 * session carries no address and takes no shipping.
 */
export function deliveryMatches(row: PaidRow, facts: PaidFacts): boolean {
  if (row.delivery === 'pickup') return facts.shippingCents === 0 && (facts.shipTo?.address ?? null) === null
  if (row.shipTo === null || row.offers === null || !facts.hasShippingCost) return false
  if (matchedOffer(row, facts) === null) return false
  const paidTo = facts.shipTo?.address ?? null
  return paidTo !== null && sameAddress(paidTo, row.shipTo.address)
}

/** What Stripe took for shipping against what the matched offer says it costs; true when there is no matched offer (the delivery check has said so). */
export function shippingAmountMatches(row: PaidRow, facts: PaidFacts): boolean {
  const offer = matchedOffer(row, facts)
  return offer === null || offer.amountCents === facts.shippingCents
}

/** The lines: Stripe's subtotal against the row's frozen one. */
export function linesMatch(row: PaidRow, facts: PaidFacts): boolean {
  return facts.subtotalCents !== null && facts.subtotalCents === row.subtotalCents
}

/** Whether the row had been ended (`expired`, by the clock or an emptied cart) when its session was paid. */
export const paidLate = (row: PaidRow): boolean => row.status === 'expired'

/** Whether the paid session is not the row's current one (a replaced session paid, or one the row never kept), or names another order than the row's. */
export function paidThroughOldSession(row: PaidRow, facts: PaidFacts): boolean {
  return facts.sessionId !== row.sessionId || (facts.orderId !== null && facts.orderId !== row.orderId)
}

/** Every check over (the row, the paid session): the flags that need a task, in a fixed order. Empty: the money is what the checkout asked for. */
export function checkPaid(row: PaidRow, facts: PaidFacts): Flag[] {
  const flags: Flag[] = []
  if (!amountMatches(row, facts)) flags.push('amount')
  if (row.delivery === 'ship' && matchedOffer(row, facts) !== null && !shippingAmountMatches(row, facts)) flags.push('delivery_choice')
  if (!deliveryMatches(row, facts)) flags.push('delivery')
  if (!linesMatch(row, facts)) flags.push('lines')
  if (paidLate(row)) flags.push('late')
  if (paidThroughOldSession(row, facts)) flags.push('old_session')
  return flags
}

// The order a paid checkout becomes

/** What the order is made with. Never logged. */
export type OrderRecord = {
  customerName: string
  customerEmail: string
  customerPhone: string | null
  delivery: 'shipping' | 'local_delivery' | 'pickup'
  /** The address as one text for the order's address field; '' for a pickup. */
  address: string
  /** The address as data (`orders.ship_to`), or null for a pickup. */
  shipTo: ShipTo | null
  /** The matched offer's label, or null (a pickup, or a delivery the row does not hold the choice for). */
  shippingService: string | null
  shippingCents: number
  taxCents: number
}

/** The name an order made from a website checkout has when no one gave one. */
export const FALLBACK_NAME = 'Website customer'

/**
 * The order's own fields. Amounts are Stripe's. The address is the row's when the delivery check passed (it equals
 * Stripe's, and the row keeps the phone and the name as typed); otherwise Stripe's own, since that is what was
 * paid for. The name is the shipping name, else the contact's, else "Website customer". The email is Stripe's,
 * else the contact's when it is a valid one.
 */
export function orderRecordOf(row: PaidRow, facts: PaidFacts, flags: readonly Flag[]): OrderRecord {
  const offer = matchedOffer(row, facts)
  const pickup = row.delivery === 'pickup'
  const verified = !flags.includes('delivery')
  let shipTo: ShipTo | null = null
  if (!pickup) {
    if (verified && row.shipTo !== null) shipTo = row.shipTo
    else if (facts.shipTo?.address) shipTo = { name: facts.shipTo.name || row.shipTo?.name || '', ...(row.contact.phone ? { phone: row.contact.phone } : {}), address: facts.shipTo.address }
  }
  const name = clean(shipTo?.name) || clean(row.contact.name) || FALLBACK_NAME
  const phone = clean(row.contact.phone) || clean(row.shipTo?.phone)
  return {
    customerName: name.slice(0, NAME_MAX),
    customerEmail: facts.email || emailOf(row.contact.email),
    customerPhone: phone === '' ? null : phone,
    delivery: pickup ? 'pickup' : offer?.kind === 'local_delivery' ? 'local_delivery' : 'shipping',
    address: shipTo === null ? '' : addressText(shipTo.address),
    shipTo,
    shippingService: pickup ? null : (offer?.label ?? null),
    shippingCents: facts.shippingCents,
    taxCents: facts.taxCents,
  }
}
