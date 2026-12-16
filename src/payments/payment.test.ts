import { MIN_CHARGE_CENTS, OUTCOMES, PAY_TOKEN, newPayToken, payAddress } from './payment'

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
    'unreadable', 'unreadable_checkout',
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
