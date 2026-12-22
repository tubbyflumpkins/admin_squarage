import { dayOfInstant } from '@/kit/days'
import { HELD_PREFIX, SENDING_PREFIX, SENDING_STALE_MS } from './marks'

// What the Emails tab says of a row, in plain words. The status column holds 'queued', 'sent' or 'failed'; the two
// states between are marked in `error` (orderMail.ts), read only here.

export type EmailState = 'waiting' | 'sending' | 'held' | 'sent' | 'failed'

export const STATE_WORDS: Record<EmailState, string> = {
  waiting: 'Waiting',
  sending: 'Sending',
  held: 'Held on this machine',
  sent: 'Sent',
  failed: 'Failed',
}

export const STATE_TONES: Record<EmailState, 'neutral' | 'green' | 'orange' | 'red' | 'blue'> = {
  waiting: 'neutral',
  sending: 'blue',
  held: 'orange',
  sent: 'green',
  failed: 'red',
}

export const KIND_WORDS: Record<string, string> = { confirmation: 'Order confirmation', shipped: 'Shipped', in_production: 'In production', built: 'Built', ready_for_pickup: 'Ready for pickup', receipt: 'Receipt' }

/**
 * A `sending <time>` mark older than SENDING_STALE_MS is a sender that died: the claim statement takes such a row
 * again (the same limit, the same comparison), so the screen reads it as Waiting and offers Send now. A mark whose
 * time cannot be read is never taken, so it stays Sending.
 */
export function isStaleClaim(error: string | null, now: Date): boolean {
  if (error === null || !error.startsWith(SENDING_PREFIX)) return false
  const at = Date.parse(error.slice(SENDING_PREFIX.length))
  return !Number.isNaN(at) && at < now.getTime() - SENDING_STALE_MS
}

export function stateOf(row: { status: string; error: string | null }, now: Date): EmailState {
  if (row.status === 'sent') return 'sent'
  if (row.status === 'failed') return 'failed'
  if (row.error?.startsWith(HELD_PREFIX)) return 'held'
  if (row.error?.startsWith(SENDING_PREFIX)) return isStaleClaim(row.error, now) ? 'waiting' : 'sending'
  return 'waiting'
}

/** The words of the action a row offers, or null: a waiting or held row is sent now, a failed one again. */
export function actionOf(state: EmailState): 'Send now' | 'Send again' | null {
  return state === 'waiting' || state === 'held' ? 'Send now' : state === 'failed' ? 'Send again' : null
}

/** What `error` says to a person: a claim's mark is no error. */
export function errorWords(row: { status: string; error: string | null }): string | null {
  if (row.error === null || row.error === '' || row.error.startsWith(SENDING_PREFIX) || row.error.startsWith(HELD_PREFIX)) return null
  return row.error
}

/**
 * An order's own page's line about one of its emails, named by `what`: "Confirmation sent 12/16", "Receipt
 * waiting", "Receipt failed". Null when the order has no such row. `sentWords` is how a sent one is said: the
 * receipt, which can be sent again and keeps only its last send, says "last emailed" (RECEIPT_SENT_WORDS), never
 * a word that reads as the whole history.
 */
export function emailLine(what: string, row: { status: string; error: string | null; sentAt: Date | null } | null, now: Date, sentWords = 'sent'): string | null {
  if (row === null) return null
  const state = stateOf(row, now)
  if (state === 'sent') {
    if (row.sentAt === null) return `${what} ${sentWords}`
    const [, month, day] = dayOfInstant(row.sentAt).split('-')
    return `${what} ${sentWords} ${Number(month)}/${Number(day)}`
  }
  if (state === 'failed') return `${what} failed`
  return `${what} waiting`
}

/** How the receipt's line says a send: an order keeps one receipt row, made new by each send, so only the last is known. */
export const RECEIPT_SENT_WORDS = 'last emailed'

/**
 * What an order's page shows of one of its emails: the line, and whether a press can still send it (`again`:
 * none was asked for yet, or the one there waits, was held or failed; false once sent or while being sent).
 */
export function mailStanding(what: string, row: { status: string; error: string | null; sentAt: Date | null } | null, now: Date): { line: string | null; again: boolean } {
  return { line: emailLine(what, row, now), again: row === null || actionOf(stateOf(row, now)) !== null }
}


/** Why a held row was held: not an error (the email is fine and sends in production), so the screen shows it quietly. */
export function heldWords(row: { status: string; error: string | null }): string | null {
  return row.status === 'queued' && row.error?.startsWith(HELD_PREFIX) ? row.error : null
}
