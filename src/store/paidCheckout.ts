import { z } from 'zod'
import { orderNumber } from '@/orders/order'
import { addressText } from '@/payments/events'
import type { StripeEvent } from '@/payments/stripe'
import type { Offer } from '@/shipping/rates'
import type { ShipAddress, ShipTo } from './checkout'
import type { CheckoutRow } from './checkoutRows'
import { holdsLines, linesHashOf } from './linesHash'

// What a Stripe event means for a website checkout, and whether the money that came is what the checkout asked
// for. Pure: no database, no Stripe, no clock. The webhook (src/payments/webhook.ts) hands an event here first:
// a session naming a `metadata.checkout_id` is a checkout's event and takes this path; any other session takes
// the old one, untouched.
//
// The session's fields are read with zod and only the ones named here. Field names are the Checkout Session's
// at the pinned API version (the same ones events.ts reads): `amount_total`, `amount_subtotal`,
// `total_details.{amount_tax, amount_discount}`, `discounts[].promotion_code`, `shipping_cost.{amount_subtotal,
// shipping_rate}`, `customer_details.{email,name}`, and the address at `collected_information.shipping_details`.
//
// The checks fail closed. Each takes the row (the truth) and the paid session and answers whether the two
// agree. A disagreement never stops the order: the money came, so the order is made from what STRIPE says was
// paid, and a task for the owner says what to look at. Tax is never compared: it is stored as what Stripe took.
//
// A discount (a promotion code the customer applied on the page, which only a cart's session takes) is always
// Stripe's own figure, `total_details.amount_discount`: never the browser's, never a sum of ours. `amount_subtotal`
// is before it and `amount_total` after it. The pre-tax check takes it off (amountMatches); on a link's session,
// which is made to take no code, any discount at all is an amount mismatch.

const id = z.string().min(1).max(255)
const cents = z.number().int().min(0)
const text = z.string().nullish()
const address = z.object({ line1: text, line2: text, city: text, state: text, postal_code: text, country: text })

// The session's own id is not asked for here: a session naming a checkout whose id cannot be read is still this checkout's event
const named = z.object({ mode: z.string(), metadata: z.object({ checkout_id: id }) })

// The core of a paid session, read strictly: without it there is no payment to make an order of. Every other part
// is read on its own below, and a part that cannot be read is "absent" to the checks, which fail closed on it.
const core = z.object({ id, payment_status: z.string(), payment_intent: id, amount_total: cents })
const head = z.object({ id, payment_status: z.string() })
const orderNamed = z.object({ metadata: z.object({ order_id: z.string().min(1).max(255) }) })
const details = z.object({ amount_tax: cents, amount_shipping: cents.nullish().catch(null), amount_discount: cents.nullish().catch(null) })
// One entry of `discounts`: the promotion code as its id, or as the object when the session was read expanded
const discount = z.object({ promotion_code: z.union([id, z.object({ id })]) })
const shippingCost = z.object({ amount_subtotal: cents.nullish().catch(null), shipping_rate: z.union([id, z.object({ id })]).nullish() })
const customer = z.object({ email: text })
const collected = z.object({ shipping_details: z.object({ name: text, address: address.nullish() }).nullish() })

/** One part of a session as `schema` reads it, or null: absent, or not what Stripe documents. */
function part<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const found = schema.safeParse(value)
  return found.success ? found.data : null
}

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
  /** `metadata.lines_hash`: the hash of the lines the session was last written with (linesHash.ts), or null on a session made before it was written. */
  linesHash: string | null
  /** total_details.amount_tax: what Stripe took as tax (0 when none). */
  taxCents: number
  /** Whether `total_details` could be read: when not, the tax is taken as 0 and the amount check fails (the order says so). */
  amountsReadable: boolean
  /** total_details.amount_discount: what Stripe took off for a discount code (0 when none, or when it cannot be read: the lowered total then fails the amount check). */
  discountCents: number
  /** Whether the session carries a discount at all: an entry in `discounts`, or an amount taken off. A link's session never may. */
  discounted: boolean
  /** The Stripe promotion code the discount came by (`promo_…`), or null: no discount, a coupon with no code, or an entry that cannot be read. */
  promotionCodeId: string | null
  /**
   * Whether the session says it was made to take promotion codes (`allow_promotion_codes` exactly true): a cart's
   * is, a link's never (elementsSession.ts). Read only where no checkout row can say whose session it was.
   */
  takesCodes: boolean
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
  /** The event names a checkout but is no payment to make an order of (an unpaid session that cannot be read, an expiry or a failure with no id): recorded `ignored`, nothing else. */
  | { kind: 'ignored' }
  /**
   * A completed session that says it is paid, or whose `payment_status` cannot be read, whose core (its id, its
   * payment intent, what it took) cannot be read; or one that completed as anything but `paid` or `unpaid`
   * (`no_payment_required`: a checkout that came to $0, which nothing here makes an order of yet): recorded
   * `unreadable` with a task for the owner. `reference`: the payment intent's id (a `Payment`), else the session's
   * (a `Checkout session`), else null (the event), for the task to name by its last six characters. Never
   * `ignored`: a customer finished a checkout, and money may have arrived.
   */
  | { kind: 'unreadable_paid'; reference: { kind: 'Payment' | 'Checkout session'; id: string } | null }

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

/** The session's `discounts` as a list (anything else is none), and the first promotion code id that can be read among them. */
function discountsOf(value: unknown): { entries: number; promotionCodeId: string | null } {
  const list = Array.isArray(value) ? value : []
  for (const entry of list) {
    const found = part(discount, entry)
    if (found !== null) return { entries: list.length, promotionCodeId: rateIdOf(found.promotion_code) }
  }
  return { entries: list.length, promotionCodeId: null }
}

/** A shipping address as Stripe holds one, as the order keeps it, or null when it has no street, city or state. */
function addressOf(from: z.infer<typeof address> | null | undefined): ShipAddress | null {
  if (!from) return null
  const line2 = clean(from.line2)
  // A country other than the US is carried as it is (cast: the type says US, the sessions allow only US), so it never compares equal to a row's
  const shipped: ShipAddress = { line1: clean(from.line1), city: clean(from.city), state: clean(from.state), postal_code: clean(from.postal_code), country: (clean(from.country).toUpperCase() || 'US') as 'US' }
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
 * What a session event naming a checkout means: `paid` (completed or async succeeded, payment_status `paid`),
 * `expired`, `not_paid` (unpaid, or an async payment that failed), `unreadable_paid` (says paid and its core is not
 * readable, or completed as anything but paid or unpaid: `no_payment_required`) or `ignored`. A paid session needs only its core strict (id, status, payment intent, amount_total);
 * every other part is read alone and one that cannot be read is absent to the checks, which fail closed on it.
 * Only for an event checkoutIdOf named.
 */
export function checkoutEffectOf(event: StripeEvent): CheckoutEffect {
  const raw = event.data.object as Record<string, unknown>
  const checkoutId = (raw.metadata as { checkout_id: string }).checkout_id
  const first = head.safeParse(raw)
  const paying = event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded'
  const says = (value: unknown) => (typeof value === 'string' && value !== '' && value.length <= 255 ? value : null)
  /** What the task names: the payment intent when its id can be read, else the session. */
  const referenceOf = (intent: unknown, session: unknown): { kind: 'Payment' | 'Checkout session'; id: string } | null => {
    const payment = says(intent)
    if (payment !== null) return { kind: 'Payment', id: payment }
    const checkout = says(session)
    return checkout === null ? null : { kind: 'Checkout session', id: checkout }
  }
  if (!first.success) {
    // Only `unpaid` is known to be no payment. Any other word, or none that can be read, on a completed session may be money or an order owed
    const unpaid = raw.payment_status === 'unpaid'
    return paying && !unpaid ? { kind: 'unreadable_paid', reference: referenceOf(raw.payment_intent, raw.id) } : { kind: 'ignored' }
  }
  const sessionId = first.data.id
  if (event.type === 'checkout.session.expired') return { kind: 'expired', sessionId, checkoutId }
  if (event.type === 'checkout.session.async_payment_failed' || first.data.payment_status === 'unpaid') return { kind: 'not_paid', sessionId, checkoutId }
  // Completed as something other than paid or unpaid (`no_payment_required`, a cart a discount took to $0; or a word this
  // code does not know): the customer finished, so it is never ignored. No order is made of it yet: the owner gets a task
  if (first.data.payment_status !== 'paid') return { kind: 'unreadable_paid', reference: referenceOf(raw.payment_intent, sessionId) }
  const base = core.safeParse(raw)
  if (!base.success) return { kind: 'unreadable_paid', reference: referenceOf(raw.payment_intent, sessionId) }

  const totals = part(details, raw.total_details)
  const cost = part(shippingCost, raw.shipping_cost)
  const rate = rateIdOf(cost?.shipping_rate)
  const shipping = cost?.amount_subtotal ?? totals?.amount_shipping ?? 0
  const sent = part(collected, raw.collected_information)?.shipping_details
  const currency = typeof raw.currency === 'string' && raw.currency !== '' ? raw.currency.toLowerCase() : null
  const subtotal = cents.safeParse(raw.amount_subtotal)
  const discounts = discountsOf(raw.discounts)
  const discountCents = totals?.amount_discount ?? 0
  return {
    kind: 'paid',
    facts: {
      sessionId,
      checkoutId,
      orderId: part(orderNamed, raw)?.metadata.order_id.trim() || null,
      paymentIntentId: base.data.payment_intent,
      currency,
      totalCents: base.data.amount_total,
      subtotalCents: subtotal.success ? subtotal.data : null,
      linesHash: linesHashOf(raw.metadata),
      taxCents: totals?.amount_tax ?? 0,
      amountsReadable: totals !== null,
      discountCents,
      discounted: discounts.entries > 0 || discountCents > 0,
      promotionCodeId: discounts.promotionCodeId,
      takesCodes: raw.allow_promotion_codes === true,
      shippingCents: shipping,
      hasShippingCost: cost !== null,
      rateId: rate,
      email: emailOf(part(customer, raw.customer_details)?.email),
      shipTo: sent ? { name: clean(sent.name), address: addressOf(sent.address) } : null,
    },
  }
}

// The row a paid session is checked against

/** What the checks read of the checkout's row. */
export type PaidRow = Pick<CheckoutRow, 'id' | 'kind' | 'status' | 'orderId' | 'sessionId' | 'lines' | 'subtotalCents' | 'delivery' | 'shipTo' | 'offers' | 'contact'>

/**
 * The tasks a paid checkout can raise, each at most once per order. Each is the order's title text after
 * "Order #N": `taskTitle` puts them together, and the SQL builds the same text (paidStatements.ts).
 */
export const CHECKOUT_FLAGS = ['amount', 'delivery_choice', 'delivery', 'lines', 'other_lines', 'late', 'old_session', 'no_email', 'link_changed'] as const
export type Flag = (typeof CHECKOUT_FLAGS)[number]

const TASK_ENDS: Record<Flag, string> = {
  amount: ' was paid an amount that does not match its checkout. Check it before building.',
  delivery_choice: ' was paid without a known delivery choice. Check what was charged for shipping.',
  delivery: ': the paid delivery does not match the checkout. Check the address and shipping before building.',
  lines: ": the paid amount does not match the checkout's lines.",
  other_lines: ": the lines paid for in Stripe are not the order's lines. The amounts match. Check them in Stripe before building.",
  late: ' was paid after its checkout expired. Check it before building.',
  old_session: ' was paid through an old checkout session. Check the amount.',
  no_email: ' has no email address. The confirmation was not queued.',
  link_changed: ': the link changed while it was being paid. Check the price and the design.',
}

/** The words of a flag's task after "Order #N" (never a customer's name or address). */
export const taskEnd = (flag: Flag): string => TASK_ENDS[flag]

/** A flag's task for an order, as the SQL titles it: "Order #0012 was paid after its checkout expired. Check it before building." (the number as orderNumber writes it) */
export const taskTitle = (flag: Flag, number: number): string => `Order ${orderNumber(number)}${TASK_ENDS[flag]}`

/** The task for a payment that arrived for a checkout that does not exist: names the payment by its last six characters, as the dispute task does. */
export const unknownCheckoutTitle = (paymentIntentId: string): string => `A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`

/**
 * The owner's task when admin's own discount code could not be switched off after a payment used it (both tries;
 * "a payment", since it is also raised where the payment made no order of its own: a second payment, no checkout):
 * it names the promotion code by its whole id, which is what Stripe's Dashboard finds it by, and nothing of a customer.
 */
export const codeLeftOnTitle = (promotionCodeId: string): string => `A discount code could not be switched off after a payment used it. Switch it off in Stripe: promotion code ${promotionCodeId}.`

/** The task for a payment that arrived for a checkout whose row cannot be used (unreadable, no order id, no lines, or a link's with no token or option): the same naming. */
export const unusableCheckoutTitle = (paymentIntentId: string): string => `A payment arrived for a checkout that could not be read. Look at it in Stripe. Payment …${paymentIntentId.slice(-6)}.`

/** The task for a paid session whose core could not be read: "Payment …xxxxxx" only for a payment intent's id, "Checkout session …xxxxxx" when only the session's could be read, else "Event …xxxxxx". */
export const unreadablePaymentTitle = (reference: { kind: 'Payment' | 'Checkout session' | 'Event'; id: string }): string => `A payment arrived that could not be read. Look at it in Stripe. ${reference.kind} …${reference.id.slice(-6)}.`

/**
 * The flags that make an order's outcome `paid_differs` (the Money card says Stripe took other than the order): the rest only raise a task.
 * `other_lines` is not one: the money is the order's, only the lines Stripe names are not.
 */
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
 * The pre-tax check, as settled: `amount_total` minus the tax Stripe took must equal the frozen subtotal, less
 * Stripe's discount, plus the stored offer's amount (0 for a pickup). A delivery whose offer cannot be found cannot
 * be compared, so it does not match (the delivery check says why). Not in US dollars: it does not match either.
 *
 * A discount is Stripe's figure and comes off the lines only: it is never more than the subtotal (more would have
 * come off the shipping), and the session's own subtotal must then be ours (a discount worked out on other lines
 * is not this checkout's). Only a cart takes one: a link's session is made to take no code, so any discount on it,
 * even one that took nothing off, does not match. With no discount the check is exactly what it was before
 * discount codes (the subtotal is then the lines check's to compare).
 */
export function amountMatches(row: PaidRow, facts: PaidFacts): boolean {
  if (facts.currency !== 'usd' || !facts.amountsReadable) return false
  const shipping = row.delivery === 'pickup' ? 0 : matchedOffer(row, facts)?.amountCents
  if (shipping === undefined) return false
  if (facts.discounted) {
    if (row.kind !== 'cart') return false
    if (facts.discountCents > row.subtotalCents || facts.subtotalCents !== row.subtotalCents) return false
  }
  return facts.totalCents - facts.taxCents === row.subtotalCents - facts.discountCents + shipping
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

/** The lines' money: Stripe's subtotal against the row's frozen one. */
export function linesMatch(row: PaidRow, facts: PaidFacts): boolean {
  return facts.subtotalCents !== null && facts.subtotalCents === row.subtotalCents
}

/**
 * The lines themselves: the hash the session was last written with against the row's lines (linesHash.ts). Two carts
 * of one price (the same piece in another finish, two pieces at one price) agree on every amount and differ only
 * here: the session then took the money for lines the order does not hold (a line update the row has and Stripe
 * never got, or the other way). A session with no hash (made before it was written) cannot say: it matches.
 */
export function sameLinesPaid(row: PaidRow, facts: PaidFacts): boolean {
  return holdsLines(facts.linesHash, row.lines)
}

/** Whether the row had been ended (`expired`, by the clock or an emptied cart) when its session was paid. */
export const paidLate = (row: PaidRow): boolean => row.status === 'expired'

/** Whether the paid session is not the row's current one (a replaced session paid, or one the row never kept), or names another order than the row's. */
export function paidThroughOldSession(row: PaidRow, facts: PaidFacts): boolean {
  return facts.sessionId !== row.sessionId || (facts.orderId !== null && facts.orderId !== row.orderId)
}

/**
 * Every check over (the row, the paid session): the flags that need a task, in a fixed order. Empty: the money is what the checkout asked for.
 * `linkChanged`: the checkout is a link's and the link is no longer as it was when the checkout was made (re-priced, another design, revoked, gone):
 * the money still makes the order, and the owner is told to check the price and the design.
 */
export function checkPaid(row: PaidRow, facts: PaidFacts, linkChanged = false): Flag[] {
  const flags: Flag[] = []
  if (!amountMatches(row, facts)) flags.push('amount')
  if (row.delivery === 'ship' && matchedOffer(row, facts) !== null && !shippingAmountMatches(row, facts)) flags.push('delivery_choice')
  if (!deliveryMatches(row, facts)) flags.push('delivery')
  if (!linesMatch(row, facts)) flags.push('lines')
  // Only when the subtotal agrees: a subtotal that differs has said so already (`lines`), in the stronger words
  else if (!sameLinesPaid(row, facts)) flags.push('other_lines')
  if (paidLate(row)) flags.push('late')
  if (paidThroughOldSession(row, facts)) flags.push('old_session')
  if (facts.email === '' && emailOf(row.contact.email) === '') flags.push('no_email')
  if (linkChanged) flags.push('link_changed')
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
  /** What Stripe took off for a discount code (`orders.discount_cents`): Stripe's figure, 0 with none. */
  discountCents: number
  /**
   * The order's `discount_code`: the code's text when admin made the code (a subscriber's row holds its promotion
   * code id; read before the batch, paidFulfil.ts), else the Stripe promotion code's id (a code made in Stripe's
   * Dashboard, or a text that could not be read). Null with no promotion code.
   */
  discountCode: string | null
}

/** The name an order made from a website checkout has when no one gave one. */
export const FALLBACK_NAME = 'Website customer'

/**
 * The order's own fields. Amounts are Stripe's. The address is the row's when the delivery check passed (it equals
 * Stripe's, and the row keeps the phone and the name as typed); otherwise Stripe's own, since that is what was
 * paid for. The discount is Stripe's too, on any order (a link's that was discounted all the same adds up to the money that came, and its task says to look). The name is the shipping name, else the contact's, else a link's customer name (`linkName`: only for a
 * link's checkout), else "Website customer". The email is Stripe's, else the contact's when it is a valid one.
 * `codeText` is the discount code's text as admin holds it, when it does (null otherwise: the promotion code's id is kept).
 */
export function orderRecordOf(row: PaidRow, facts: PaidFacts, flags: readonly Flag[], linkName = '', codeText: string | null = null): OrderRecord {
  const offer = matchedOffer(row, facts)
  const pickup = row.delivery === 'pickup'
  const verified = !flags.includes('delivery')
  let shipTo: ShipTo | null = null
  if (!pickup) {
    // The name is what the customer last gave Stripe, else the row's (a name alone is no mismatch)
    if (verified && row.shipTo !== null) shipTo = { ...row.shipTo, name: clean(facts.shipTo?.name) || row.shipTo.name }
    else if (facts.shipTo?.address) shipTo = { name: facts.shipTo.name || row.shipTo?.name || '', ...(row.contact.phone ? { phone: row.contact.phone } : {}), address: facts.shipTo.address }
  }
  const name = clean(shipTo?.name) || clean(row.contact.name) || clean(linkName) || FALLBACK_NAME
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
    discountCents: facts.discountCents,
    discountCode: facts.promotionCodeId === null ? null : clean(codeText) || facts.promotionCodeId,
  }
}
