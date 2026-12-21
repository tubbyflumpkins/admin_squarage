import { HEALTH_QUERIES, healthLines, healthNeedsLook, type HealthRows } from './storeHealth'

const clear: HealthRows = { stranded: [], silent: [], unmatched: [], noConfirmation: [], failedConfirmation: [], stuck: [] }

test('all clear says so, and needs no look', () => {
  const lines = healthLines(clear)
  expect(lines.at(-1)).toBe('Nothing needs a look.')
  expect(healthNeedsLook(clear)).toBe(false)
})

test('each finding is a count with ids or order numbers, never more', () => {
  const rows: HealthRows = {
    stranded: [{ checkoutEnd: 'abc123', sessionEnd: 'def456', day: '2026-12-22', cents: 12000, total: true }],
    silent: [
      { checkoutEnd: 'aaa111', sessionEnd: 'bbb222', day: '2026-12-23', cents: 9550, total: true },
      { checkoutEnd: 'ccc333', sessionEnd: 'ddd444', day: '2026-12-23', cents: 9500, total: false },
    ],
    unmatched: [{ sessionEnd: 'eee555', day: '2026-12-24', outcome: 'no_order' }, { sessionEnd: 'fff666', day: '2026-12-24', outcome: 'unreadable' }],
    noConfirmation: [{ number: 7 }],
    failedConfirmation: [{ number: 8, onPurpose: false }, { number: 9, onPurpose: true }],
    stuck: [{ number: 102, kind: 'shipped', emailId: 'em-1', held: false, hours: 3 }, { number: 5, kind: 'confirmation', emailId: 'em-2', held: true, hours: 30 }],
  }
  const text = healthLines(rows).join('\n')
  expect(healthNeedsLook(rows)).toBe(true)
  expect(text).toContain('Completed checkouts whose order is gone: 1 (checkout …abc123, session …def456, 2026-12-22, $120.00)')
  expect(text).toContain('Checkouts Stripe never reported on: 2 (checkout …aaa111, session …bbb222, 2026-12-23, $95.50; checkout …ccc333, session …ddd444, 2026-12-23, $95.00 before shipping and tax)')
  expect(text).toContain('Stripe payments recorded with no order: 2 (session …eee555, 2026-12-24, no_order; session …fff666, 2026-12-24, unreadable)')
  expect(text).toContain('Website orders with no confirmation queued: 1 (#0007)')
  expect(text).toContain('Confirmations that failed: 1 (#0008)')
  expect(text).toContain('Confirmations not sent on purpose (cancelled or refunded first): 1 (#0009)')
  expect(text).toContain('Emails waiting more than an hour: 1 (#0102 shipped, 3 h, em-1)')
  expect(text).toContain('Emails held by the mail guard more than an hour: 1 (#0005 confirmation, 30 h, em-2)')
  expect(text).toContain('sent again from the Emails tab')
})

test('money alone does not point at the Emails tab', () => {
  const lines = healthLines({ ...clear, silent: [{ checkoutEnd: 'aaa111', sessionEnd: 'bbb222', day: '2026-12-23', cents: 100, total: true }] })
  expect(lines.at(-1)).toBe('Something needs a look (above).')
})

test('a long list is cut to ten', () => {
  const rows = { ...clear, silent: Array.from({ length: 13 }, (_, i) => ({ checkoutEnd: `chk-${String(i).padStart(2, '0')}`, sessionEnd: 'ses', day: '2026-12-23', cents: 100, total: true })) }
  const text = healthLines(rows).join('\n')
  expect(text).toContain('checkout …chk-09, session …ses, 2026-12-23, $1.00 and 3 more')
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

test('no query hands back a whole checkout id or session id: the last six characters only', () => {
  for (const [name, text] of Object.entries(HEALTH_QUERIES)) {
    const selected = text.slice(text.indexOf('select') + 6, text.indexOf(' from ')).toLowerCase()
    const outsideRight = selected.replace(/right\((c\.id|c\.stripe_session_id|e\.object_id), 6\)/g, '')
    for (const column of ['c.id', 'c.stripe_session_id', 'e.object_id']) expect(outsideRight.includes(column), `${name} selects ${column} whole`).toBe(false)
  }
})

test('the money and day columns of a checkout are what Stripe shows: its total when known, the day in the studio\'s zone', () => {
  expect(HEALTH_QUERIES.silent).toContain("c.offers -> 'totals' ->> 'totalCents'")
  expect(HEALTH_QUERIES.silent).toContain("at time zone 'America/Los_Angeles'")
})

test('a silent checkout is dated by the day its session ended (its expiry, set by admin), and the output says so', () => {
  // A checkout row is reused for later sessions, so the day it was made can be days before the session that matters
  expect(HEALTH_QUERIES.silent).toContain("to_char(c.expires_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD') as day")
  expect(HEALTH_QUERIES.silent).not.toContain('c.created_at')
  const text = healthLines({ ...clear, silent: [{ checkoutEnd: 'aaa111', sessionEnd: 'bbb222', day: '2026-12-23', cents: 100, total: true }] }).join('\n')
  expect(text).toContain('the day shown is the day its session ended')
})

test('every query only reads', () => {
  for (const text of Object.values(HEALTH_QUERIES)) {
    expect(text.trimStart().startsWith('select')).toBe(true)
    expect(/\b(insert|update|delete|alter|drop|truncate)\b/i.test(text)).toBe(false)
  }
})
