import { SENDING_STALE_MS } from './marks'
import { actionOf, confirmationLine, errorWords, heldWords, isStaleClaim, STATE_WORDS, stateOf } from './states'

const NOW = new Date('2026-12-16T12:00:00.000Z')
const markAt = (ms: number) => `sending ${new Date(NOW.getTime() - ms).toISOString()}`

test('each state in plain words, from the status and the mark in error', () => {
  const words = (status: string, error: string | null) => STATE_WORDS[stateOf({ status, error }, NOW)]
  expect(words('queued', null)).toBe('Waiting')
  expect(words('queued', 'Held: this machine mails only its allowed address.')).toBe('Held on this machine')
  expect(words('queued', 'sending 2026-12-16T12:00:00.000Z')).toBe('Sending')
  expect(words('sent', null)).toBe('Sent')
  expect(words('failed', 'The send failed.')).toBe('Failed')
})

test('the action: Send now for waiting and held, Send again for failed, none for sent or sending', () => {
  expect(actionOf('waiting')).toBe('Send now')
  expect(actionOf('held')).toBe('Send now')
  expect(actionOf('failed')).toBe('Send again')
  expect(actionOf('sent')).toBeNull()
  expect(actionOf('sending')).toBeNull()
})

test('a claim mark is not shown as an error; a real error is', () => {
  expect(errorWords({ status: 'queued', error: 'sending 2026-12-16T12:00:00.000Z' })).toBeNull()
  expect(errorWords({ status: 'failed', error: 'The send failed.' })).toBe('The send failed.')
  expect(errorWords({ status: 'queued', error: null })).toBeNull()
})

test("an order's line about its confirmation", () => {
  expect(confirmationLine(null, NOW)).toBeNull()
  expect(confirmationLine({ status: 'sent', error: null, sentAt: new Date('2026-12-16T20:00:00Z') }, NOW)).toBe('Confirmation sent 12/16')
  expect(confirmationLine({ status: 'queued', error: null, sentAt: null }, NOW)).toBe('Confirmation waiting')
  expect(confirmationLine({ status: 'queued', error: 'Held: x', sentAt: null }, NOW)).toBe('Confirmation waiting')
  expect(confirmationLine({ status: 'failed', error: 'x', sentAt: null }, NOW)).toBe('Confirmation failed')
})

test('a claim older than the limit is a dead sender: Waiting, with Send now; a fresh one is Sending, with none', () => {
  const at = (ms: number) => ({ status: 'queued', error: markAt(ms) })
  expect(stateOf(at(SENDING_STALE_MS - 1000), NOW)).toBe('sending')
  expect(stateOf(at(SENDING_STALE_MS), NOW)).toBe('sending')
  expect(stateOf(at(SENDING_STALE_MS + 1), NOW)).toBe('waiting')
  expect(actionOf(stateOf(at(SENDING_STALE_MS - 1000), NOW))).toBeNull()
  expect(actionOf(stateOf(at(SENDING_STALE_MS + 1000), NOW))).toBe('Send now')
  expect(isStaleClaim('sending nonsense', NOW)).toBe(false)
  expect(stateOf({ status: 'queued', error: 'sending nonsense' }, NOW)).toBe('sending')
  expect(errorWords(at(SENDING_STALE_MS + 1000))).toBeNull()
})

test("the order page's line reads a dead claim as waiting, the same as the log", () => {
  const row = (ms: number) => ({ status: 'queued', error: markAt(ms), sentAt: null })
  expect(confirmationLine(row(1000), NOW)).toBe('Confirmation waiting')
  expect(confirmationLine(row(SENDING_STALE_MS + 1000), NOW)).toBe('Confirmation waiting')
})

test('a held reason is not an error: shown quietly, never in the error words', () => {
  const held = { status: 'queued', error: 'Held: this machine mails only its allowed address.' }
  expect(errorWords(held)).toBeNull()
  expect(heldWords(held)).toBe(held.error)
  expect(heldWords({ status: 'failed', error: 'x' })).toBeNull()
})
