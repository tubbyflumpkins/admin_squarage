import type { Day } from '@/kit/days'
import type { Delivery, OrderStep, StepDays } from './order'
import { CUSTOMER_STEP_LABELS, STEP_RANK, stepOf, trackerOf } from './steps'

// What a customer is told of an order: the website's order page (the status answer, src/store/orderStatus.ts)
// and the receipt email read these, so the two never disagree. Pure and client-safe. Nothing here is the
// customer's own: no name, email, phone or address.

/** The order's facts these are worked out from, as stored. */
export type CustomerFacts = {
  delivery: Delivery
  /** The stored step (orders.step), or null: placed. */
  step: string | null
  stepDays: StepDays
  placedDay: Day
  paidDay: Day | null
  /** orders.paid_via, or null. */
  paidVia: string | null
  cancelled: boolean
  /** What Stripe took, in cents, or null when it took none. */
  paidCents: number | null
  /** What Stripe refunded, in cents, or null. */
  refundedCents: number | null
}

/** How an order was paid, as a customer is told: never the name of a payment company. */
export type PaidHow = 'cash' | 'transfer' | 'online'
export type CustomerPayment = { status: 'paid' | 'unpaid' | 'refunded'; day: Day | null; how: PaidHow | null; refundedCents: number }
export type CustomerStep = { key: OrderStep; label: string; reached: boolean; day: Day | null }
/** The one word for where an order is. `unpaid` is said only of an order that is not paid, which only a caller that asks for it is ever told of. */
export type CustomerState = 'paid' | 'shipped' | 'delivered' | 'refunded' | 'cancelled' | 'unpaid'

const HOW: Record<string, PaidHow> = { cash: 'cash', transfer: 'transfer', stripe: 'online', shopify: 'online' }

/** The money facts of an order. The day and the way it was paid may be left out by a caller that does not hold them: Stripe's money then counts, as it always did. */
export type MoneyFacts = Pick<CustomerFacts, 'paidCents' | 'refundedCents'> & { paidDay?: Day | null; paidVia?: string | null }

/**
 * Whether what Stripe took is NOT this order's payment: the order is paid, and by something else (cash, a
 * transfer). A stray Stripe payment on such an order is the office's to refund: the customer's page and receipt
 * never count it, as the office's own Refunded mark does not (refundedInFull, ./rules). An order that is not
 * paid now (a Stripe payment refunded, the order marked not paid) and one that does not say how it was paid
 * still read Stripe's money as theirs.
 */
export function strayStripe(facts: Pick<MoneyFacts, 'paidDay' | 'paidVia'>): boolean {
  return facts.paidDay != null && facts.paidVia != null && facts.paidVia !== 'stripe'
}

/** Stripe was paid for this order and gave all of it back. Said before cancelled: it is the fact a customer most wants. */
export function refundedAll(facts: MoneyFacts): boolean {
  return !strayStripe(facts) && facts.paidCents !== null && facts.paidCents > 0 && (facts.refundedCents ?? 0) >= facts.paidCents
}

/** The total a customer is shown: what Stripe took when Stripe was paid for the order, else the lines, shipping and tax less the discount (`added`). */
export function customerTotalOf(facts: MoneyFacts, added: number): number {
  return !strayStripe(facts) && facts.paidCents !== null ? facts.paidCents : Math.max(0, added)
}

/** The order's money: refunded once Stripe gave all of it back, else paid (with its day, and how when that is known), else unpaid. A stray Stripe payment's refund is not the customer's: 0. */
export function customerPaymentOf(facts: Pick<CustomerFacts, 'paidDay' | 'paidVia' | 'paidCents' | 'refundedCents'>): CustomerPayment {
  const refundedCents = strayStripe(facts) ? 0 : Math.max(0, facts.refundedCents ?? 0)
  const paid = { day: facts.paidDay, how: facts.paidDay === null ? null : (HOW[facts.paidVia ?? ''] ?? null), refundedCents }
  if (refundedAll(facts)) return { status: 'refunded', ...paid }
  return { status: facts.paidDay !== null ? 'paid' : 'unpaid', ...paid }
}

/** The row of steps to draw: the delivery's steps in order, each reached or not, with its day. None for an order cancelled or refunded in full. */
export function customerStepsOf(facts: Pick<CustomerFacts, 'delivery' | 'step' | 'stepDays' | 'placedDay' | 'cancelled'> & MoneyFacts): CustomerStep[] {
  if (facts.cancelled || refundedAll(facts)) return []
  return trackerOf({ delivery: facts.delivery, step: stepOf(facts.delivery, facts.step), placedDay: facts.placedDay, stepDays: facts.stepDays }).map((step) => ({
    key: step.key,
    label: CUSTOMER_STEP_LABELS[step.key],
    reached: step.reached,
    day: step.day,
  }))
}

/**
 * The one word, read from the step: refunded (before cancelled: the fact a customer most wants), cancelled,
 * delivered (delivered or picked up), shipped, else paid; `unpaid` for an order that is not paid and is none of
 * those. Ready for pickup is `paid`: nothing has shipped, and the steps say the rest.
 */
export function customerStateOf(facts: Pick<CustomerFacts, 'delivery' | 'step' | 'paidDay' | 'paidVia' | 'cancelled' | 'paidCents' | 'refundedCents'>): CustomerState {
  if (refundedAll(facts)) return 'refunded'
  if (facts.cancelled) return 'cancelled'
  if (facts.paidDay === null) return 'unpaid'
  const step = stepOf(facts.delivery, facts.step)
  if (STEP_RANK[step] === 4) return 'delivered'
  return step === 'shipped' ? 'shipped' : 'paid'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A day as a receipt writes it, always with its year: "Dec 5, 2026". Anything that is no day is ''. */
export function receiptDay(day: string | null): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? '')
  if (!parts) return ''
  const month = MONTHS[Number(parts[2]) - 1]
  return month === undefined ? '' : `${month} ${Number(parts[3])}, ${Number(parts[1])}`
}

// The same words as the website's order page (its lib/orderReceipt.ts): a customer reads one sentence in both places
const HOW_WORDS: Record<PaidHow, string> = { cash: ' in cash', transfer: ' by bank transfer', online: ' online' }

/** The money in a few words, as the receipt email says it: "Paid Dec 5, 2026 in cash", "Refunded", "Not paid yet". */
export function paymentWords(payment: CustomerPayment): string {
  if (payment.status === 'refunded') return 'Refunded'
  if (payment.status === 'unpaid') return 'Not paid yet'
  const day = receiptDay(payment.day)
  return `Paid${day === '' ? '' : ` ${day}`}${payment.how ? HOW_WORDS[payment.how] : ''}`
}

/** The studio's number for texts, as an email shows it: "(310) 555-0100" from ten digits (a leading 1 is dropped). Anything else is no number: null. */
export function textNumberOf(setting: string | undefined | null): string | null {
  const digits = (setting ?? '').replace(/\D/g, '')
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : null
}
