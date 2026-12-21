import { HEALTH_QUERIES, healthLines, healthNeedsLook, type HealthRows } from './storeHealth'

const clear: HealthRows = { stranded: [], silent: [], unmatched: [], noConfirmation: [], failedConfirmation: [], stuck: [] }

test('all clear says so, and needs no look', () => {
  const lines = healthLines(clear)
  expect(lines.at(-1)).toBe('Nothing needs a look.')
  expect(healthNeedsLook(clear)).toBe(false)
})

test('each finding is a count with ids or order numbers, never more', () => {
  const rows: HealthRows = {
    stranded: [{ checkoutId: 'chk-1' }],
    silent: [{ checkoutId: 'chk-2' }, { checkoutId: 'chk-3' }],
    unmatched: [{ sessionId: 'cs_test_1', outcome: 'no_order' }, { sessionId: 'cs_test_2', outcome: 'unreadable' }],
    noConfirmation: [{ number: 7 }],
    failedConfirmation: [{ number: 8, onPurpose: false }, { number: 9, onPurpose: true }],
    stuck: [{ number: 102, kind: 'shipped', emailId: 'em-1', held: false, hours: 3 }, { number: 5, kind: 'confirmation', emailId: 'em-2', held: true, hours: 30 }],
  }
  const text = healthLines(rows).join('\n')
  expect(healthNeedsLook(rows)).toBe(true)
  expect(text).toContain('Completed checkouts whose order is gone: 1 (chk-1)')
  expect(text).toContain('Checkouts Stripe never reported on: 2 (chk-2, chk-3)')
  expect(text).toContain('Stripe payments recorded with no order: 2 (cs_test_1 no_order, cs_test_2 unreadable)')
  expect(text).toContain('Website orders with no confirmation queued: 1 (#0007)')
  expect(text).toContain('Confirmations that failed: 1 (#0008)')
  expect(text).toContain('Confirmations not sent on purpose (cancelled or refunded first): 1 (#0009)')
  expect(text).toContain('Emails waiting more than an hour: 1 (#0102 shipped, 3 h, em-1)')
  expect(text).toContain('Emails held by the mail guard more than an hour: 1 (#0005 confirmation, 30 h, em-2)')
  expect(text).toContain('sent again from the Emails tab')
})

test('money alone does not point at the Emails tab', () => {
  const lines = healthLines({ ...clear, silent: [{ checkoutId: 'chk-1' }] })
  expect(lines.at(-1)).toBe('Something needs a look (above).')
})

test('a long list is cut to ten', () => {
  const rows = { ...clear, silent: Array.from({ length: 13 }, (_, i) => ({ checkoutId: `chk-${i}` })) }
  const text = healthLines(rows).join('\n')
  expect(text).toContain('chk-9 and 3 more')
  expect(text).not.toContain('chk-10')
})

test('not sent on purpose alone needs no look', () => {
  expect(healthNeedsLook({ ...clear, failedConfirmation: [{ number: 9, onPurpose: true }] })).toBe(false)
})

test('no query hands back a name, an email, an address or a phone', () => {
  for (const [name, text] of Object.entries(HEALTH_QUERIES)) {
    const selected = text.slice(text.indexOf('select') + 6, text.indexOf(' from ')).toLowerCase()
    for (const word of ['name', 'email', 'address', 'ship_to', 'phone', 'token', 'secret']) {
      expect(selected.includes(word), `${name} selects ${word}`).toBe(false)
    }
    // An email's error text is read only as a yes or no, never handed back
    expect(selected.replace(/m\.error like '[^']*'/g, ''), `${name} selects the error text`).not.toContain('error')
  }
})

test('every query only reads', () => {
  for (const text of Object.values(HEALTH_QUERIES)) {
    expect(text.trimStart().startsWith('select')).toBe(true)
    expect(/\b(insert|update|delete|alter|drop|truncate)\b/i.test(text)).toBe(false)
  }
})
