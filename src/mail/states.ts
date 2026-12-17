import { dayOfInstant } from '@/kit/days'
import { HELD_PREFIX, SENDING_PREFIX } from './marks'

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

export const KIND_WORDS: Record<string, string> = { confirmation: 'Order confirmation', shipped: 'Shipped' }

export function stateOf(row: { status: string; error: string | null }): EmailState {
  if (row.status === 'sent') return 'sent'
  if (row.status === 'failed') return 'failed'
  if (row.error?.startsWith(HELD_PREFIX)) return 'held'
  if (row.error?.startsWith(SENDING_PREFIX)) return 'sending'
  return 'waiting'
}

/** The words of the action a row offers, or null: a waiting or held row is sent now, a failed one again. */
export function actionOf(state: EmailState): 'Send now' | 'Send again' | null {
  return state === 'waiting' || state === 'held' ? 'Send now' : state === 'failed' ? 'Send again' : null
}

/** What `error` says to a person: a claim's mark is no error. */
export function errorWords(row: { status: string; error: string | null }): string | null {
  if (row.error === null || row.error === '' || row.error.startsWith(SENDING_PREFIX)) return null
  return row.error
}

/** An order's own page's line about its confirmation: "Confirmation sent 12/16", "Confirmation waiting", "Confirmation failed". */
export function confirmationLine(row: { status: string; error: string | null; sentAt: Date | null } | null): string | null {
  if (row === null) return null
  const state = stateOf(row)
  if (state === 'sent') {
    if (row.sentAt === null) return 'Confirmation sent'
    const [, month, day] = dayOfInstant(row.sentAt).split('-')
    return `Confirmation sent ${Number(month)}/${Number(day)}`
  }
  if (state === 'failed') return 'Confirmation failed'
  return 'Confirmation waiting'
}
