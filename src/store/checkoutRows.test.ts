// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import { changeStatement, checkoutRowOf, insertStatement, readStatement } from './checkoutRows'
import { LEFT_SESSIONS_MOST, leftOfLinkStatement, openCheckoutOf, openOfLinkStatement } from './checkoutRowParse'

const query = (statement: Parameters<PgDialect['sqlToQuery']>[0]) => {
  const { sql, params } = new PgDialect().sqlToQuery(statement)
  return { sql: sql.replace(/\s+/g, ' ').trim(), params }
}

const LINE = { variantId: 'v1', productId: 'p1', title: 'Shelf', variantTitle: 'Oak', collection: 'Warped', quantity: 2, unitCents: 20_000, fromStock: false, imageSrc: null }
const SHIP_TO = { name: 'Test Customer', address: { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const OFFERS = { options: [{ id: 'shr_1', kind: 'carrier', label: 'Ground', amountCents: 6_200 }], selectedId: 'shr_1', totals: { subtotalCents: 40_000, shippingCents: 6_200, taxCents: 0, totalCents: 46_200 } }
const FOUND = {
  id: 'c1', kind: 'cart', status: 'open', order_id: 'o1', status_token: 't1', stripe_session_id: 'cs_1', lines: JSON.stringify([LINE]), subtotal_cents: 40_000, delivery: 'ship',
  customer_name: null, customer_email: null, customer_phone: null, ship_to: JSON.stringify(SHIP_TO), offers: JSON.stringify(OFFERS), expires_ms: Date.parse('2026-12-16T14:00:00Z'), marker: '2026-12-16 10:00:00.123456+00',
}

describe('a stored row', () => {
  test('reads as a checkout: the lines, the address and the offers parsed, the marker as the database wrote it', () => {
    expect(checkoutRowOf(FOUND)).toEqual({
      id: 'c1', kind: 'cart', status: 'open', orderId: 'o1', statusToken: 't1', sessionId: 'cs_1', shareToken: null, shareOption: null, shareFingerprint: null, lines: [LINE], subtotalCents: 40_000, delivery: 'ship',
      contact: { name: null, email: null, phone: null }, shipTo: SHIP_TO, offers: OFFERS, expiresAt: new Date('2026-12-16T14:00:00Z'), marker: '2026-12-16 10:00:00.123456+00',
    })
    expect(checkoutRowOf({ ...FOUND, ship_to: null, offers: null })).toMatchObject({ shipTo: null, offers: null })
  })

  test('a link\'s row reads with its token, its option and its fingerprint', () => {
    expect(checkoutRowOf({ ...FOUND, kind: 'link', share_token: 'tok', share_option: 2, share_fingerprint: 'print' })).toMatchObject({ kind: 'link', shareToken: 'tok', shareOption: 2, shareFingerprint: 'print' })
  })

  test('an offer keeps its carrier and service when read back', () => {
    const offers = { ...OFFERS, options: [{ ...OFFERS.options[0], carrier: 'UPS', serviceToken: 'ups_ground' }] }
    expect(checkoutRowOf({ ...FOUND, offers: JSON.stringify(offers) })?.offers).toEqual(offers)
  })

  test('a row that holds what this code does not write is no checkout, never a thrown error', () => {
    const not = [
      null, {}, { ...FOUND, lines: 'not json' }, { ...FOUND, lines: JSON.stringify([{ ...LINE, quantity: 0 }]) }, { ...FOUND, lines: JSON.stringify({}) },
      { ...FOUND, status: 'paid' }, { ...FOUND, marker: null }, { ...FOUND, kind: 'other' },
    ]
    for (const found of not) expect(checkoutRowOf(found)).toBeNull()
  })
})

describe('a row read tolerantly', () => {
  test('an address or offers this code cannot read are none (the paid check fails closed on them): the row is still a checkout', () => {
    for (const over of [{ ship_to: JSON.stringify({ name: 'x' }) }, { ship_to: 'not json' }]) expect(checkoutRowOf({ ...FOUND, ...over })).toMatchObject({ id: 'c1', shipTo: null })
    for (const over of [{ offers: JSON.stringify([]) }, { offers: JSON.stringify({ ...OFFERS, options: [{ id: 'x' }] }) }, { offers: 'not json' }, { offers: JSON.stringify({ ...OFFERS, options: [{ ...OFFERS.options[0], kind: 'a_new_kind' }] }) }]) {
      expect(checkoutRowOf({ ...FOUND, ...over })).toMatchObject({ id: 'c1', offers: null })
    }
  })

  test('an offer keeps every key it has: carrier and serviceToken survive a read, so a write of the read-back copy loses nothing', () => {
    const extra = { ...OFFERS, options: [{ ...OFFERS.options[0], carrier: 'UPS', serviceToken: 'ups_ground' }] }
    const row = checkoutRowOf({ ...FOUND, offers: JSON.stringify(extra) })
    expect(row?.offers?.options[0]).toMatchObject({ carrier: 'UPS', serviceToken: 'ups_ground' })
    const { params } = query(changeStatement('c1', 'm', { offers: row!.offers }))
    expect(JSON.parse(params.find((one) => typeof one === 'string' && one.includes('ups_ground')) as string)).toEqual(extra)
  })
})

describe('the statements', () => {
  test('the read takes one row by its id, the jsonb as text and the marker as text', () => {
    const { sql, params } = query(readStatement('c1'))
    expect(params).toEqual(['c1'])
    expect(sql).toContain('c.updated_at::text as marker')
    expect(sql).toContain('where c.id = $1 limit 1')
  })

  test('the insert writes an open cart with no session, and answers the marker', () => {
    const { sql, params } = query(insertStatement({ id: 'c1', orderId: 'o1', projectId: 'p1', statusToken: 't1', lines: [LINE], subtotalCents: 40_000, delivery: 'pickup', contact: { name: 'A', email: '' }, expiresAt: new Date('2026-12-16T14:00:00Z') }))
    expect(sql).toContain("values ($1, 'cart', 'open', $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11::timestamptz)")
    expect(sql).not.toContain('stripe_session_id')
    expect(sql).toContain('returning updated_at::text as marker')
    expect(params).toEqual(['c1', 'o1', 'p1', 't1', JSON.stringify([LINE]), 40_000, 'pickup', 'A', null, null, '2026-12-16T14:00:00.000Z'])
  })

  test('a change writes only while the row is open and its marker is the one read, and always moves the marker forward', () => {
    const { sql, params } = query(changeStatement('c1', 'm1', { sessionId: 'cs_2' }))
    expect(sql).toBe("update checkouts set stripe_session_id = $1, updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond') where id = $2 and status = 'open' and updated_at = $3::timestamptz returning updated_at::text as marker")
    expect(params).toEqual(['cs_2', 'c1', 'm1'])
    // an empty change still moves the marker: it is how a call takes its turn
    expect(query(changeStatement('c1', 'm1', {})).sql).toBe("update checkouts set updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond') where id = $1 and status = 'open' and updated_at = $2::timestamptz returning updated_at::text as marker")
  })

  test('a change sets what it names and nothing else: null clears the address and the offers, a blank contact field is not written', () => {
    const cleared = query(changeStatement('c1', 'm1', { shipTo: null, offers: null, contact: { name: '', email: undefined, phone: '512-555-0100' }, status: 'expired' }))
    expect(cleared.sql).toContain('set customer_phone = $1, ship_to = null, offers = null, status = $2, updated_at')
    expect(cleared.sql).not.toContain('customer_name')
    expect(cleared.sql).not.toContain('customer_email')
    expect(cleared.params).toEqual(['512-555-0100', 'expired', 'c1', 'm1'])
    const whole = query(changeStatement('c1', 'm1', { lines: [LINE], subtotalCents: 40_000, delivery: 'ship', shipTo: SHIP_TO as never, offers: OFFERS as never, expiresAt: new Date('2026-12-16T14:00:00Z') }))
    expect(whole.sql).toContain('set lines = $1::jsonb, subtotal_cents = $2, delivery = $3, ship_to = $4::jsonb, offers = $5::jsonb, expires_at = $6::timestamptz, updated_at')
    expect(whole.params).toEqual([JSON.stringify([LINE]), 40_000, 'ship', JSON.stringify(SHIP_TO), JSON.stringify(OFFERS), '2026-12-16T14:00:00.000Z', 'c1', 'm1'])
  })
})

describe('a link\'s checkout row', () => {
  const NEW = { id: 'c1', orderId: 'o1', projectId: 'p1', statusToken: 't1', lines: [LINE], subtotalCents: 40_000, delivery: 'ship' as const, contact: {}, expiresAt: new Date('2026-12-16T14:00:00Z') }

  test('the insert writes kind link with the token, the option and the fingerprint; a cart\'s insert is untouched', () => {
    const made = query(insertStatement({ ...NEW, link: { token: 'tok', option: 2, fingerprint: 'print' } }))
    expect(made.sql).toContain("values ($1, 'link', 'open',")
    expect(made.sql).toContain('share_token, share_option, share_fingerprint')
    expect(made.params).toEqual(expect.arrayContaining(['tok', 2, 'print']))
    expect(query(insertStatement(NEW)).sql).not.toContain('share_')
  })

  test('the open ones of a link are found by its token, link rows only, open only', () => {
    const found = query(openOfLinkStatement('tok'))
    expect(found.sql).toContain("c.share_token = $1 and c.kind = 'link' and c.status = 'open'")
    expect(found.params).toEqual(['tok'])
    // only what ending one needs: never the lines, address or offers, so a row this code cannot parse is still found
    expect(found.sql).not.toMatch(/c\.lines|c\.ship_to|c\.offers/)
  })

  test('after a payment: the sessions of the link\'s OTHER checkouts that the paid batch ended (written at or after the paid row was completed) or that are open still; never a completed row, never the paid one, never one ended before', () => {
    const found = query(leftOfLinkStatement('tok', 'paid-1'))
    expect(found.sql.replace(/\s+/g, ' ')).toContain("where c.share_token = $1 and c.kind = 'link' and c.id <> $2 and c.status <> 'completed' and c.stripe_session_id is not null and (c.status = 'open' or c.updated_at >= (select p.completed_at from checkouts p where p.id = $3))")
    expect(found.params).toEqual(['tok', 'paid-1', 'paid-1', LEFT_SESSIONS_MOST])
    // only the session ids: no line, address, offer or token comes back
    expect(found.sql).toMatch(/select c\.stripe_session_id\s+from checkouts c/)
  })

  test('a row whose lines are garbage is still an open checkout to end', () => {
    expect(openCheckoutOf({ id: 'c1', stripe_session_id: 'cs_1', status_token: 't', share_option: 2, marker: 'm', lines: 'not json' })).toEqual({ id: 'c1', sessionId: 'cs_1', statusToken: 't', shareOption: 2, marker: 'm' })
    expect(openCheckoutOf({ id: 'c1', marker: 'm' })).toEqual({ id: 'c1', sessionId: null, statusToken: null, shareOption: null, marker: 'm' })
    expect(openCheckoutOf({ marker: 'm' })).toBeNull()
  })
})
