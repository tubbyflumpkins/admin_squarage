import { actionOf, confirmationLine, errorWords, STATE_WORDS, stateOf } from './states'

test('each state in plain words, from the status and the mark in error', () => {
  const words = (status: string, error: string | null) => STATE_WORDS[stateOf({ status, error })]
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
  expect(confirmationLine(null)).toBeNull()
  expect(confirmationLine({ status: 'sent', error: null, sentAt: new Date('2026-12-16T20:00:00Z') })).toBe('Confirmation sent 12/16')
  expect(confirmationLine({ status: 'queued', error: null, sentAt: null })).toBe('Confirmation waiting')
  expect(confirmationLine({ status: 'queued', error: 'Held: x', sentAt: null })).toBe('Confirmation waiting')
  expect(confirmationLine({ status: 'failed', error: 'x', sentAt: null })).toBe('Confirmation failed')
})
