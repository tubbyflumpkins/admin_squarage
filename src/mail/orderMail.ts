import { customerPaymentOf, customerTotalOf, paymentWords, refundedAll } from '@/orders/customer'
import { stepOf } from '@/orders/steps'
import { answerLines } from '@/store/orderStatus'
import type { MailMessage, MailResult } from './send'
import { builtEmail, confirmationEmail, inProductionEmail, readyForPickupEmail, receiptEmail, shippedEmail, type RenderedEmail } from './orderEmails.email'
import { orderPageOn } from './orderPage'
import { emailPhoto, wordmarkOf } from './pictures'

// The sender of order_emails rows. One row, one send: the row is CLAIMED in one statement that returns it (two
// senders can never both take it), the template is built from the order as it is now, the message goes through
// the one guarded function (send.ts) with the row's id as the idempotency key, and the row records what became of
// it. Pure of the database and of Resend: both are handed in, so every test uses a fake.
//
// The status column holds only 'queued', 'sent' or 'failed' (no migration here), so the two states in between
// are marked in `error` while the status stays 'queued':
// - `sending <time>`: claimed by a sender that has not finished (taken again after SENDING_STALE_MS);
// - `Held: ...` (HELD_WORDS): the guard refused the address on this machine; the email is fine and goes in production.

export { SENDING_PREFIX, SENDING_STALE_MS } from './marks'
export const NOT_SET_UP = 'Email is not set up yet.'

/**
 * The emails an order can send (order_emails.kind; the schema's list, held equal by a test). `confirmation` is
 * queued by a website payment and `shipped` by a shipment; the rest only by a press in the office (queueOrderEmail):
 * the three a status offers, and the receipt.
 */
export const EMAIL_KINDS = ['confirmation', 'shipped', 'in_production', 'built', 'ready_for_pickup', 'receipt'] as const
export type EmailKind = (typeof EMAIL_KINDS)[number]
/** The kinds the office queues by hand, from an order's page. */
export const OFFICE_KINDS = ['in_production', 'built', 'ready_for_pickup', 'receipt'] as const satisfies readonly EmailKind[]
export type OfficeKind = (typeof OFFICE_KINDS)[number]
/** A stored kind as one of the list, or null (a row written by newer code than this). */
export const emailKindOf = (value: unknown): EmailKind | null => (typeof value === 'string' && (EMAIL_KINDS as readonly string[]).includes(value) ? (value as EmailKind) : null)

/** `mark` is the `sending <time>` the claim wrote: the outcome is recorded only while the row still holds it. `kind` is null for a kind this code does not know: never sent. */
export type EmailRow = { id: string; orderId: string; shipmentId: string | null; kind: EmailKind | null; toEmail: string; mark: string }

/** The order as the sender reads it: the fields the status call shows, plus what the customer needs written. */
export type OrderFacts = {
  number: number
  customerName: string
  delivery: 'shipping' | 'local_delivery' | 'pickup'
  /** The stored step (orders.step), or null: placed. An email about a step is sent only while the order is at it */
  step: string | null
  shippingCents: number
  taxCents: number
  discountCents: number
  shippingService: string | null
  /** orders.address, lines of text */
  address: string
  shipToName: string | null
  statusToken: string | null
  cancelled: boolean
  paidCents: number | null
  refundedCents: number | null
  /** The day it was paid ('YYYY-MM-DD') and how (orders.paid_via), or null: the receipt says them */
  paidDay?: string | null
  paidVia?: string | null
  lines: { title: string; quantity: number; unitCents: number }[]
  /** The checkout's frozen lines (JSON text), or null: they carry the variant's title and the photo */
  frozen: string | null
  /** The shipment a `shipped` row names, or null. `status` is the shipment's: a voided one, or one still being bought, is never announced */
  shipment: { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null; status: string } | null
}

export type Recorded =
  | { status: 'sent'; resendId: string | null; at: Date }
  | { status: 'failed'; error: string }
  | { status: 'queued'; error: string | null }

export interface MailStore {
  /** Takes the row if it is waiting (or failed, held, or claimed so long ago that its sender died): one statement, so only one caller gets it. */
  claim(id: string, now: Date): Promise<EmailRow | null>
  load(row: EmailRow): Promise<OrderFacts | null>
  /** Writes the outcome, only while the row still holds this sender's own claim (`mark`): a sender that overran the limit cannot write over a newer claim's result. */
  record(id: string, mark: string, recorded: Recorded): Promise<void>
}

export type MailDeps = {
  store: MailStore
  sendMail: (message: MailMessage) => Promise<MailResult>
  /** The site's origin (storeOrigin of STORE_SITE_URL), or null */
  siteUrl: string | null
  /** Whether a mail key is set on this machine (nothing is claimed without one) */
  configured: () => boolean
  now: () => Date
  /** The studio's number for texts as an email shows it (textNumberOf of STUDIO_TEXT_NUMBER), or null: the ready-for-pickup email names it */
  textNumber?: string | null
  /** The origin this app's own photo addresses are built on (photoOriginOf), or null: a line's photo there is shown from the website instead (emailPhoto) */
  photoOrigin?: string | null
}

export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'held' }
  | { kind: 'failed'; reason: string }
  | { kind: 'not_sent'; reason: string }
  | { kind: 'taken' }
  | { kind: 'off' }

/** The order's page on the website. */
export const orderUrl = (siteUrl: string, token: string) => `${siteUrl}/order/${encodeURIComponent(token)}`

const short = (text: string) => text.slice(0, 200)

export const NOT_AT_STEP = 'Not sent: the order is not at that step now.'

/**
 * The email for this order as it is NOW, or the reason it cannot be made. `textNumber` is the studio's number
 * for texts as shown, or null. Every send comes through here (a row just queued, the tab's Send again, a retry),
 * so what is checked here holds for all of them:
 * - an order cancelled, or whose payment was refunded in full, is sent nothing;
 * - an email about a step (in production, built, ready for pickup) is sent only while the order is at that step,
 *   read as the office reads it (stepOf; the queue's statement checks the same, queueOfficeEmail): a row that
 *   failed last week is never sent after the order moved on;
 * - the money is the customer's (src/orders/customer.ts, the status answer's own rules): a Stripe payment on an
 *   order paid another way is not its total and not its refund.
 */
export function buildOrderEmail(
  kind: EmailRow['kind'],
  facts: OrderFacts,
  siteUrl: string | null,
  textNumber: string | null = null,
  photoOrigin: string | null = null,
): { email: RenderedEmail } | { problem: string } {
  if (kind === null) return { problem: 'Not sent: this kind of email is not known here.' }
  const money = { paidDay: facts.paidDay ?? null, paidVia: facts.paidVia ?? null, paidCents: facts.paidCents, refundedCents: facts.refundedCents }
  // (facts read by older code say nothing of how the order was paid: Stripe's money then counts, as it always did)
  if (refundedAll(money)) return { problem: 'Not sent: the order was refunded in full.' }
  if (facts.cancelled) return { problem: 'Not sent: the order was cancelled.' }
  // The same test the webhook asks before it queues an office order's confirmation (orderPage.ts)
  if (!orderPageOn(siteUrl)) return { problem: "Not sent: the website's order page is not switched on yet." }
  if (facts.statusToken === null) return { problem: 'Not sent: the order has no page to link to.' }
  const link = orderUrl(siteUrl, facts.statusToken)
  // A photo on this app's own photo route is shown from the website's path for it: never this app's host (pictures.ts)
  const lines = answerLines({ lines: facts.lines, frozen: facts.frozen }).map((line) => ({ ...line, imageSrc: emailPhoto(line.imageSrc, siteUrl, photoOrigin) }))
  // The wordmark loads from the website, as the order's page does: never from this app's host (pictures.ts)
  const wordmarkUrl = wordmarkOf(siteUrl)
  const whose = { number: facts.number, customerName: facts.customerName, orderUrl: link, wordmarkUrl }
  if (kind === 'in_production' || kind === 'built' || kind === 'ready_for_pickup') {
    // The delivery changed after the press: a shipped order is never told to come and get it
    if (kind === 'ready_for_pickup' && facts.delivery !== 'pickup') return { problem: 'Not sent: the order is not a pickup.' }
    // The order moved on (or back) since the row was queued
    if (stepOf(facts.delivery, facts.step) !== kind) return { problem: NOT_AT_STEP }
    if (kind === 'in_production') return { email: inProductionEmail(whose) }
    if (kind === 'built') return { email: builtEmail({ ...whose, delivery: facts.delivery }) }
    return { email: readyForPickupEmail({ ...whose, textNumber }) }
  }
  if (kind === 'shipped') {
    if (facts.shipment === null) return { problem: 'Not sent: the shipment is gone.' }
    if (facts.shipment.status === 'voided') return { problem: 'Not sent: the label was voided.' }
    if (facts.shipment.status === 'buying') return { problem: 'Not sent: the label is not confirmed yet.' }
    const { carrier, trackingNumber, trackingUrl } = facts.shipment
    return { email: shippedEmail({ number: facts.number, customerName: facts.customerName, carrier, trackingNumber, trackingUrl, lines, orderUrl: link, wordmarkUrl }) }
  }
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0)
  // What Stripe took when Stripe was paid for the order, else the lines, shipping and tax less the discount: the status answer's own total
  const totalCents = customerTotalOf(money, subtotalCents + facts.shippingCents + facts.taxCents - facts.discountCents)
  if (kind === 'receipt') {
    const payment = customerPaymentOf(money)
    return {
      email: receiptEmail({
        ...whose,
        lines,
        subtotalCents,
        discountCents: facts.discountCents,
        shippingCents: facts.shippingCents,
        shippingLabel: facts.shippingService,
        taxCents: facts.taxCents,
        totalCents,
        delivery: facts.delivery,
        paidWords: paymentWords(payment),
        unpaid: payment.status === 'unpaid',
        refundedCents: payment.refundedCents,
      }),
    }
  }
  return {
    email: confirmationEmail({
      number: facts.number,
      customerName: facts.customerName,
      lines,
      subtotalCents,
      discountCents: facts.discountCents,
      shippingCents: facts.shippingCents,
      shippingLabel: facts.shippingService,
      taxCents: facts.taxCents,
      totalCents,
      delivery: facts.delivery,
      shipTo: facts.delivery === 'pickup' || facts.address.trim() === '' ? null : { name: facts.shipToName ?? facts.customerName, address: facts.address },
      orderUrl: link,
      wordmarkUrl,
    }),
  }
}

/**
 * Sends one order_emails row. Never throws. Without a mail key nothing is claimed (`off`). A row someone else
 * holds, or that is sent already, is `taken`. Whatever else happens the row says so afterwards.
 */
export async function sendOrderEmail(id: string, deps: MailDeps): Promise<SendOutcome> {
  if (!deps.configured()) return { kind: 'off' }
  let row: EmailRow | null = null
  try {
    row = await deps.store.claim(id, deps.now())
    if (row === null) return { kind: 'taken' }
    const facts = await deps.store.load(row)
    const built = facts === null ? { problem: 'Not sent: the order is gone.' } : buildOrderEmail(row.kind, facts, deps.siteUrl, deps.textNumber ?? null, deps.photoOrigin ?? null)
    if ('problem' in built) {
      await deps.store.record(row.id, row.mark, { status: 'failed', error: built.problem })
      return { kind: 'not_sent', reason: built.problem }
    }
    const result = await deps.sendMail({ to: row.toEmail, ...built.email, idempotencyKey: `order-email/${row.id}`, refId: `order-email/${row.id}`, tags: [{ name: 'category', value: 'transactional' }] })
    switch (result.kind) {
      case 'sent':
        await deps.store.record(row.id, row.mark, { status: 'sent', resendId: result.id, at: deps.now() })
        return { kind: 'sent' }
      case 'held':
        await deps.store.record(row.id, row.mark, { status: 'queued', error: short(result.reason) })
        return { kind: 'held' }
      case 'off':
        await deps.store.record(row.id, row.mark, { status: 'queued', error: null })
        return { kind: 'off' }
      case 'failed':
        await deps.store.record(row.id, row.mark, { status: 'failed', error: short(result.reason) })
        return { kind: 'failed', reason: result.reason }
    }
  } catch {
    // Nothing from the error: a database error carries its parameters, the customer's address among them
    if (row !== null) await deps.store.record(row.id, row.mark, { status: 'failed', error: 'The send failed.' }).catch(() => {})
    return { kind: 'failed', reason: 'The send failed.' }
  }
}

/** The ids of the confirmation rows waiting for an order, by its number. */
export type WaitingReader = (orderNumber: number) => Promise<string[]>

/**
 * What runs after the webhook has answered Stripe: sends the confirmation waiting for this order. Never rejects,
 * so a failure here is only a line in the log (the order's number, never an address).
 */
export function afterPayment(orderNumber: number, waiting: WaitingReader, send: (id: string) => Promise<SendOutcome>, log: (line: string) => void = console.error): () => Promise<void> {
  return async () => {
    try {
      for (const id of await waiting(orderNumber)) await send(id)
    } catch {
      log(`Order #${orderNumber}: the confirmation could not be sent now. It stays in the Emails tab.`)
    }
  }
}
