import { MIN_CHARGE_CENTS, OUTCOMES, PAY_TOKEN, PERSON_TASKS, disputeLostNotes, newPayToken, orphanDisputeLostTitle, orphanDisputeTitle, payAddress, personTaskTitle } from './payment'

test('a pay token is 16 random bytes, base64url: 22 characters PAY_TOKEN accepts', () => {
  const token = newPayToken()
  expect(token).toHaveLength(22)
  expect(token).toMatch(PAY_TOKEN)
  expect(Buffer.from(token, 'base64url')).toHaveLength(16)
})

test('no two pay tokens alike', () => {
  const tokens = new Set(Array.from({ length: 200 }, newPayToken))
  expect(tokens.size).toBe(200)
})

test('PAY_TOKEN takes exactly 22 url-safe characters and nothing else', () => {
  expect(PAY_TOKEN.test('A'.repeat(22))).toBe(true)
  expect(PAY_TOKEN.test('aZ09_-aZ09_-aZ09_-aZ09')).toBe(true)
  for (const bad of ['A'.repeat(21), 'A'.repeat(23), `${'A'.repeat(21)}=`, `${'A'.repeat(21)}+`, `${'A'.repeat(21)}/`, `${'A'.repeat(21)}.`, `${'A'.repeat(22)}\n`, '']) {
    expect(PAY_TOKEN.test(bad)).toBe(false)
  }
})

test('the outcomes a handled event is recorded with, and the least Stripe charges', () => {
  expect(OUTCOMES).toEqual([
    'paid', 'paid_differs', 'pending', 'failed', 'expired', 'refunded', 'disputed', 'already_paid', 'paid_by_hand', 'paid_twice',
    'cancelled', 'no_items', 'no_order', 'stale', 'ignored', 'live_outside_production', 'test_in_production', 'no_checkout',
    'unreadable', 'unreadable_checkout', 'dispute_lost', 'dispute_won', 'dispute_closed', 'refund_ahead',
  ])
  expect(Math.max(...OUTCOMES.map((o) => o.length))).toBeLessThanOrEqual(40) // stripe_events.outcome is varchar(40)
  expect(MIN_CHARGE_CENTS).toBe(50)
})

test('a link\'s whole address is on the base given, whatever path that base has, with its note when asked', () => {
  const token = 'e2eInventedPayTokenAAA'
  expect(payAddress('https://admin.example.test', token)).toBe(`https://admin.example.test/pay/${token}`)
  expect(payAddress('https://admin.example.test/somewhere/', token)).toBe(`https://admin.example.test/pay/${token}`)
  expect(payAddress('http://127.0.0.1:3101', token, 'back')).toBe(`http://127.0.0.1:3101/pay/${token}?note=back`)
})

test('a lost dispute\'s words: its task by the order\'s number, the amount in the notes (always with cents), and with no order the payment\'s last six characters only', () => {
  expect(personTaskTitle('dispute_lost', 12)).toBe('Stripe dispute lost: order #0012')
  // at least four digits, a longer number whole: as orderNumber writes it on every screen
  expect(personTaskTitle('refund', 12345)).toBe('Refund a Stripe payment: order #12345')
  expect(PERSON_TASKS.dispute).toBe('Stripe dispute: order #')
  expect(disputeLostNotes(71_500)).toBe('The dispute is closed and lost. Stripe took $715.00 back. Stripe has the details.')
  expect(disputeLostNotes(1_234_567)).toBe('The dispute is closed and lost. Stripe took $12,345.67 back. Stripe has the details.')
  expect(disputeLostNotes(null)).toBe('The dispute is closed and lost. Stripe took the disputed amount back. Stripe has the details.')
  expect(orphanDisputeLostTitle('pi_unitInvented123456')).toBe('Stripe dispute lost with no order. Look at it in Stripe. Payment …123456.')
  expect(orphanDisputeLostTitle('pi_unitInvented123456')).not.toBe(orphanDisputeTitle('pi_unitInvented123456'))
})
