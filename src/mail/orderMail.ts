import { answerLines, orderStateOf } from '@/store/orderStatus'
import type { MailMessage, MailResult } from './send'
import { confirmationEmail, shippedEmail, type RenderedEmail } from './orderEmails.email'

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
export const NOT_SET_UP = 'Email is not set up on this machine.'

/** `mark` is the `sending <time>` the claim wrote: the outcome is recorded only while the row still holds it. */
export type EmailRow = { id: string; orderId: string; shipmentId: string | null; kind: 'confirmation' | 'shipped'; toEmail: string; mark: string }

/** The order as the sender reads it: the fields the status call shows, plus what the customer needs written. */
export type OrderFacts = {
  number: number
  customerName: string
  delivery: 'shipping' | 'local_delivery' | 'pickup'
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

/** The email for this order, or the reason it cannot be made. */
export function buildOrderEmail(kind: EmailRow['kind'], facts: OrderFacts, siteUrl: string | null): { email: RenderedEmail } | { problem: string } {
  const state = orderStateOf({ cancelled: facts.cancelled, paidCents: facts.paidCents, refundedCents: facts.refundedCents, shipments: [] })
  if (state === 'refunded') return { problem: 'Not sent: the order was refunded in full.' }
  if (state === 'cancelled') return { problem: 'Not sent: the order was cancelled.' }
  if (siteUrl === null) return { problem: 'Not sent: STORE_SITE_URL is not set, so the order link cannot be made.' }
  if (facts.statusToken === null) return { problem: 'Not sent: the order has no page to link to.' }
  const link = orderUrl(siteUrl, facts.statusToken)
  const lines = answerLines({ lines: facts.lines, frozen: facts.frozen })
  if (kind === 'shipped') {
    if (facts.shipment === null) return { problem: 'Not sent: the shipment is gone.' }
    if (facts.shipment.status === 'voided') return { problem: 'Not sent: the label was voided.' }
    if (facts.shipment.status === 'buying') return { problem: 'Not sent: the label is not confirmed yet.' }
    const { carrier, trackingNumber, trackingUrl } = facts.shipment
    return { email: shippedEmail({ number: facts.number, customerName: facts.customerName, carrier, trackingNumber, trackingUrl, lines, orderUrl: link }) }
  }
  const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0)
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
      totalCents: facts.paidCents ?? Math.max(0, subtotalCents + facts.shippingCents + facts.taxCents - facts.discountCents),
      delivery: facts.delivery,
      shipTo: facts.delivery === 'pickup' || facts.address.trim() === '' ? null : { name: facts.shipToName ?? facts.customerName, address: facts.address },
      orderUrl: link,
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
    const built = facts === null ? { problem: 'Not sent: the order is gone.' } : buildOrderEmail(row.kind, facts, deps.siteUrl)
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
