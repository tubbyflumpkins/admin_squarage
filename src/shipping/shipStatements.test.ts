import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { COOLDOWN_SECONDS, JS_TRIM, addByHand, buyable, addByHandBatch, addressIs, keepReleased, recordFound, refundedInFull, rememberLabels, rememberRefunded, rememberSettled, removeHandShipment, beginBuying, changeAddress, completeBought, deliverShipment, handOff, handOffBatch, keepPending, queueShippedEmail, releaseBuying, trackShipment, undoDelivered, voidShipment } from './shipStatements'

// The SQL each write sends, read as text and parameters: what a statement may touch, in which order, and under which guard.

const TO = { name: 'Pat', street1: '2 Test Ave', street2: '', city: 'Austin', state: 'TX', zip: '78701' }
const dialect = new PgDialect()
const q = (statement: SQL) => {
  const { sql, params } = dialect.sqlToQuery(statement)
  return { sql: sql.replace(/\s+/g, ' ').trim(), params }
}

describe('the first step of a purchase', () => {
  const [lock, insert] = beginBuying({ id: 's1', orderId: 'o1', carrier: 'UPS', service: 'Ground', known: 1, to: TO })

  test('the order\'s row is locked first, then a `buying` row is written only if none is buying and no shipment was made a moment ago', () => {
    expect(q(lock).sql).toBe('select id from orders where id = $1 for update')
    const { sql, params } = q(insert)
    expect(sql).toContain("insert into shipments (id, order_id, carrier, service, status, created_at, updated_at)")
    expect(sql).toContain("'buying'")
    expect(sql).toContain("not exists (select 1 from shipments s where s.order_id = o.id and s.status = 'buying')")
    expect(sql).toContain("s.status <> 'voided' and s.created_at > now() - make_interval(secs =>")
    expect(sql).toContain('returning id')
    expect(params).toContain('s1')
    expect(params).toContain('o1')
    expect(params).toContain(COOLDOWN_SECONDS)
  })

  test('the address the press compared is tested inside the same insert, after the lock: name, street, line 2, city, state, ZIP (N1)', () => {
    const { sql, params } = q(insert)
    expect(sql).toMatch(/coalesce\(nullif\(btrim\(coalesce\(o\.ship_to ->> 'name', ''\), \$\d+\), ''\), o\.customer_name\)/)
    for (const part of ["o.ship_to #>> '{address,line1}'", "'{address,line2}'", "'{address,city}'", "'{address,state}'", "'{address,postal_code}'"]) expect(sql).toContain(part)
    // compared exactly, trimmed: no case folding on either side (the database's lower() and JavaScript's can differ off ASCII); the state alone is upper-cased
    expect(params).toEqual(expect.arrayContaining(['Pat', '2 Test Ave', 'Austin', 'TX', '78701']))
    expect(sql).not.toContain('lower(')
    expect(q(addressIs({ ...TO, street1: ' 9 Moved ' })).params).toContain('9 Moved')
    for (const street of ['Rue Éloïse 12', 'ул. Ленина 5', '日本橋 1-2-3', 'Straße ẞ 9']) expect(q(addressIs({ ...TO, street1: street })).params).toContain(street)
  })

  test('the database trims what JavaScript trims: every character String.trim() strips, and no other, is handed to btrim (review 2, m6)', () => {
    // the list is exactly trim()'s, over every UTF-16 unit
    for (let code = 0; code <= 0xffff; code += 1) {
      const one = String.fromCharCode(code)
      expect(JS_TRIM.includes(one), `U+${code.toString(16).padStart(4, '0')}`).toBe(one.trim() === '')
    }
    // and every side of the compare is trimmed with it: no bare btrim (spaces only) is left
    const { sql, params } = q(addressIs(TO))
    expect(sql.match(/btrim\(/g)).toHaveLength(7)
    expect(sql.match(/btrim\(coalesce\(/g)).toHaveLength(7)
    expect(params.filter((one) => one === JS_TRIM)).toHaveLength(7)
    // what the press read (a tab, a line end and a non-breaking space trimmed by zod) is what the statement compares with
    expect(q(addressIs({ ...TO, street1: '\t9 Moved\u00a0\n' })).params).toContain('9 Moved')
  })

  test('only a paid order that is not cancelled, not refunded in full, and ships by carrier takes a label', () => {
    const { sql } = q(insert)
    expect(sql).toContain("o.paid_day is not null and o.cancelled_at is null and o.delivery = 'shipping'")
    expect(sql).toContain('o.stripe_paid_cents > 0 and coalesce(o.refunded_cents, 0) >= o.stripe_paid_cents')
  })

  test('the live shipments the page showed are counted inside the same insert: another count writes nothing', () => {
    const { sql, params } = q(insert)
    expect(sql).toContain("(select count(*) from shipments s where s.order_id = o.id and s.status not in ('voided', 'buying')) = $")
    expect(params).toContain(1)
  })

  test('a row released goes only while it is still buying', () => {
    expect(q(releaseBuying('s1')).sql).toBe("delete from shipments where id = $1 and status = 'buying' returning id")
    expect(q(keepPending('s1', 'tx')).sql).toContain("status = 'buying' and shippo_transaction_id is null")
  })
})

describe('a purchase made', () => {
  const base = { id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: 'T1', trackingUrl: 'https://c.test/T1', labelUrl: 'https://l.test/1.pdf', transactionId: 'tx1', costCents: 1210 }

  test('the row becomes shipped only while buying, with the cost, and the email row is written in the same statement', () => {
    const { sql, params } = q(completeBought({ ...base, emailId: 'e1' }))
    expect(sql).toContain('update shipments set status = $')
    expect(params).toContain('shipped')
    expect(sql).toContain("where id = $")
    expect(sql).toContain("and status = 'buying'")
    expect(sql).toContain('shipped_at = now()')
    expect(sql).toContain("insert into order_emails (id, order_id, shipment_id, kind, to_email, status)")
    expect(sql).toContain("'shipped'")
    expect(sql).toContain("o.customer_email <> ''")
    expect(sql).toContain('from done d join orders o')
    expect(params).toContain(1210)
    expect(params).toContain('e1')
  })

  test('unticked: the email id is null, and the same statement queues nothing', () => {
    const { sql, params } = q(completeBought({ ...base, emailId: null }))
    expect(sql).toContain('::boolean and o.customer_email')
    expect(params).not.toContain('e1')
    expect(params.filter((p) => p === null).length).toBeGreaterThanOrEqual(2)
  })

  test('a shipped email is queued for a shipment that counts only: never one being bought or voided', () => {
    const { sql } = q(queueShippedEmail('e1', 's1'))
    expect(sql).toContain("s.status not in ('buying', 'voided')")
    expect(sql).toContain('on conflict do nothing')
  })
})

describe('giving a label back, and the rest', () => {
  test('void: the order locked first; only a live shipment; its waiting email ended with its reason, a sent one left alone', () => {
    const [lock, voided, email] = voidShipment('o1', 's1')
    expect(q(lock).sql).toContain('for update')
    expect(q(voided).sql).toContain("update shipments set status = 'voided'")
    expect(q(voided).sql).toContain("status not in ('voided', 'buying')")
    expect(q(email).sql).toContain("set status = 'failed', error = 'Not sent: the label was voided.'")
    expect(q(email).sql).toContain("status = 'queued'")
  })

  test('a purchase found given back is completed as voided, with no email row', () => {
    const { sql, params } = q(completeBought({ id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: 'T', trackingUrl: null, labelUrl: null, transactionId: 'tx1', costCents: 1210, emailId: null, voided: true }))
    expect(params).toContain('voided')
    expect(params).not.toContain('shipped')
    expect(sql).toContain('::boolean and o.customer_email')
    expect(params).toContain(false)
  })

  test('a partial void is remembered only on a live shipment: a late answer from a second void never writes over a voided row\'s record; a released attempt whose label turned up says so (review 2, m8)', () => {
    expect(q(rememberRefunded('s1', '{}')).sql).toContain("status not in ('buying', 'voided')")
    expect(q(rememberRefunded('s1', '{}', true)).sql).toContain("status = 'voided'")
    expect(q(rememberRefunded('s1', '{}', true)).sql).not.toContain('not in')
  })

  test('labels read again from Shippo are written only while the stored labels are still what was read (a void written in between is never undone), never on a row being bought', () => {
    const { sql, params } = q(rememberLabels('s1', '{"labels":[]}', 'https://a.test/1.pdf'))
    expect(sql).toContain("status <> 'buying'")
    expect(sql).toContain('label_url is not distinct from $')
    expect(params).toEqual(['{"labels":[]}', 's1', 'https://a.test/1.pdf'])
    expect(q(rememberLabels('s1', '{}', null)).params).toContain(null)
  })

  test('Undo delivered: the order locked first; only a delivered row with a Shippo transaction or a tracking number goes back, to shipped or to where the carrier says it is, its delivered day cleared (review 2, I3; re-review R8)', () => {
    // the order's step goes back with it, in a third statement, last (shipSteps.test.ts)
    const [lock, undo] = undoDelivered('o1', 's1')
    expect(undoDelivered('o1', 's1')).toHaveLength(3)
    expect(q(lock).sql).toContain('for update')
    expect(q(undo).sql).toMatch(/update shipments set status = \$1, delivered_at = null/)
    expect(q(undo).sql).toContain("status = 'delivered' and (shippo_transaction_id is not null or tracking_number is not null)")
    expect(q(undo).sql).toContain('returning id')
    expect(q(undo).params).toEqual(['shipped', 's1', 'o1'])
    expect(q(undoDelivered('o1', 's1', 'in_transit')[1]).params).toEqual(['in_transit', 's1', 'o1'])
  })

  test('removing a hand shipment keeps the row as voided (its email record would go with a delete) and ends a waiting email; never a row with a transaction or label', () => {
    const [lock, remove, email] = removeHandShipment('o1', 's1')
    expect(q(lock).sql).toContain('for update')
    expect(q(remove).sql).toContain("update shipments set status = 'voided'")
    expect(q(remove).sql).not.toContain('delete')
    expect(q(remove).sql).toContain('shippo_transaction_id is null and label_url is null')
    expect(q(remove).sql).toContain("status not in ('voided', 'buying')")
    expect(q(email).sql).toContain("error = 'Not sent: the tracking was removed.'")
    expect(q(email).sql).toContain("status = 'queued'")
  })

  test('a label found late records its cost, carrier, service and tracking like any recovered label', () => {
    const { sql, params } = q(recordFound('s1', '{}', 'tx-2', { costCents: 4904, carrier: 'USPS', service: 'Priority Mail', trackingNumber: 'T9', trackingUrl: 'https://c.test/T9' }))
    for (const column of ['cost_cents = $', 'carrier = coalesce', 'service = coalesce', 'tracking_number = $', 'tracking_url = $']) expect(sql).toContain(column)
    expect(params).toEqual(expect.arrayContaining([4904, 'USPS', 'Priority Mail', 'T9']))
  })

  test('the owner\'s release KEEPS the row as voided with its mark and any transaction id, only while buying', () => {
    const { sql, params } = q(keepReleased('s1', 'tx-1', '{"released":{}}'))
    expect(sql).toContain("set status = 'voided'")
    expect(sql).not.toContain('delete')
    expect(sql).toContain("and status = 'buying'")
    expect(params).toContain('tx-1')
    expect(q(recordFound('s1', '{}', 'tx-2', { costCents: 4904, carrier: 'USPS', service: 'Priority Mail', trackingNumber: 'T', trackingUrl: null })).sql).toContain("status = 'voided' and label_url like '%\"released\"%'")
  })

  test('a void writes the day the refund was asked in the same statement', () => {
    const [, voided] = voidShipment('o1', 's1', '{"asked":1}')
    expect(q(voided).sql).toContain('label_url = coalesce($')
    expect(q(voided).params).toContain('{"asked":1}')
  })

  test('delivered by hand: a live shipment only; tracking never moves a delivered or given-back one', () => {
    expect(q(deliverShipment('s1')).sql).toContain("status not in ('voided', 'buying')")
    expect(q(trackShipment('s1', 'in_transit', null)).sql).toContain("status not in ('voided', 'buying', 'delivered')")
  })

  test('by hand: a shipped row with no label and no cost, only for a paid carrier delivery, and the email row when asked', () => {
    const { sql } = q(addByHand({ id: 's1', orderId: 'o1', carrier: 'Freight Co', trackingNumber: 'F1', trackingUrl: null, emailId: 'e1' }))
    expect(sql).toContain("'shipped'")
    expect(sql).toContain('insert into shipments (id, order_id, carrier, tracking_number, tracking_url, status, shipped_at')
    expect(sql).not.toContain('cost_cents')
    expect(sql).toContain("o.delivery = 'shipping'")
    expect(sql).toContain('o.paid_day is not null and o.cancelled_at is null')
    expect(sql).toContain("insert into order_emails")
  })

  test('by hand: the same number for the order is refused, and nothing else is (a different number is accepted at any time)', () => {
    const { sql, params } = q(addByHand({ id: 's1', orderId: 'o1', carrier: 'Freight Co', trackingNumber: 'F1', trackingUrl: null, emailId: 'e1' }))
    expect(sql).toContain("s.status <> 'voided' and s.tracking_number = $")
    expect(sql).not.toContain('make_interval')
    expect(params).toContain('F1')
  })

  test('by hand takes the order lock first, as a buy does (one row and one email for two presses at once)', () => {
    const [lock, insert] = addByHandBatch({ id: 's1', orderId: 'o1', carrier: 'X', trackingNumber: '1', trackingUrl: null, emailId: null })
    expect(q(lock).sql).toContain('for update')
    expect(q(insert).sql).toContain('insert into shipments')
  })

  test('the refund rule is one fragment, and the refund is settled only on a voided shipment', () => {
    expect(q(refundedInFull).sql).toContain('o.stripe_paid_cents > 0 and coalesce(o.refunded_cents, 0) >= o.stripe_paid_cents')
    // ... but never an order paid another way: a stray Stripe payment given back leaves a cash order paid, and it still ships (review T5-M1)
    expect(q(refundedInFull).sql).toContain("and not (o.paid_day is not null and o.paid_via is not null and o.paid_via <> 'stripe')")
    expect(q(refundedInFull).params).toEqual([])
    // the label's eligibility and the by-hand add both stand on it
    expect(q(buyable).sql).toContain(`and not ${q(refundedInFull).sql}`)
    expect(q(rememberSettled('s1', '{}')).sql).toContain("status = 'voided'")
  })

  test('a local delivery or a pickup done: one delivered row, no label, only while the order has no live shipment, and no email row at all', () => {
    const { sql, params } = q(handOff({ id: 's1', orderId: 'o1', delivery: 'pickup', service: 'Pickup' }))
    expect(sql).toContain("'delivered'")
    expect(sql).toContain('o.delivery = $')
    expect(params).toContain('pickup')
    expect(sql).toContain("s.status not in ('voided', 'buying')")
    expect(sql).not.toContain('order_emails')
    expect(sql).not.toContain('label_url')
    // behind the order's row lock, as a buy and tracking by hand are: the second of two presses at once finds the first's row (review 2, m12)
    // the order's step follows in a third statement, last (shipSteps.test.ts)
    const both = handOffBatch({ id: 's1', orderId: 'o1', delivery: 'pickup', service: 'Pickup' })
    expect(both).toHaveLength(3)
    expect(q(both[0]).sql).toBe('select id from orders where id = $1 for update')
    expect(q(both[0]).params).toEqual(['o1'])
    expect(q(both[1]).sql).toBe(sql)
  })

  test('the address is written as data and as text in ONE statement, and a paid order is marked changed', () => {
    const { sql, params } = q(changeAddress({ orderId: 'o1', name: 'Pat', address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }, text: '2 Test Ave\nAustin, TX 78701', at: new Date('2026-12-16T10:00:00Z') }))
    expect(sql.match(/update orders set/g)).toHaveLength(1)
    expect(sql).toContain('ship_to = coalesce(ship_to')
    expect(sql).toContain('address = $')
    expect(sql).toContain("case when paid_day is not null then jsonb_build_object('changedAt'")
    expect(params).toContain('2 Test Ave\nAustin, TX 78701')
    expect(params).toContain('2026-12-16T10:00:00.000Z')
    expect(params.some((p) => typeof p === 'string' && p.includes('"postal_code":"78701"'))).toBe(true)
  })
})
