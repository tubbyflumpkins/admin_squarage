import { emailLineOf, shipmentViewOf, type ShipmentRow } from './shipView'

const NOW = new Date('2026-12-16T12:00:00Z')
const row = (over: Partial<ShipmentRow> = {}): ShipmentRow => ({
  id: 's1', carrier: 'UPS', service: 'Ground', trackingNumber: 'T1', trackingUrl: 'https://c.test/T1', labelUrl: 'https://l.test/1.pdf', shippoTransactionId: 'tx1', costCents: 1210, status: 'shipped', shippedDay: '2026-12-16', deliveredDay: null, createdAt: NOW, ...over,
})

describe('the email line of a shipment', () => {
  test('no row yet: Email not sent with Send now; no address on the order: nothing to send', () => {
    expect(emailLineOf(null, true, 'shipped', NOW)).toEqual({ state: 'none', words: 'Email not sent', action: 'Send now' })
    expect(emailLineOf(null, false, 'shipped', NOW)).toEqual({ state: 'no_address', words: 'No email on this order', action: null })
  })

  test('a row is waiting, held on this machine (the guard\'s own words, with Send now), sent, or failed (Send again)', () => {
    expect(emailLineOf({ id: 'e', status: 'queued', error: null }, true, 'shipped', NOW)).toMatchObject({ state: 'waiting', action: 'Send now' })
    expect(emailLineOf({ id: 'e', status: 'queued', error: 'Held: this machine mails only the one allowed address.' }, true, 'shipped', NOW)).toEqual({ state: 'held', words: 'Held: this machine mails only the one allowed address.', action: 'Send now' })
    expect(emailLineOf({ id: 'e', status: 'sent', error: null }, true, 'shipped', NOW)).toEqual({ state: 'sent', words: 'Emailed', action: null })
    expect(emailLineOf({ id: 'e', status: 'failed', error: 'x' }, true, 'shipped', NOW)).toMatchObject({ state: 'failed', action: 'Send again' })
    expect(emailLineOf({ id: 'e', status: 'queued', error: 'sending 2026-12-16T11:59:00.000Z' }, true, 'shipped', NOW)).toMatchObject({ state: 'sending', action: null })
  })

  test('a voided shipment whose email WAS SENT says so (the office must tell the customer); one still waiting says nothing', () => {
    expect(emailLineOf({ id: 'e', status: 'sent', error: null }, true, 'voided', NOW)).toEqual({ state: 'sent', words: 'Emailed', action: null })
  })

  test('a voided shipment has no email line otherwise, whatever its row says', () => {
    expect(emailLineOf({ id: 'e', status: 'queued', error: null }, true, 'voided', NOW)).toEqual({ state: 'none', words: '', action: null })
    expect(emailLineOf(null, true, 'buying', NOW)).toEqual({ state: 'none', words: '', action: null })
  })
})

describe('a released attempt and a removed tracking', () => {
  const released = JSON.stringify({ labels: [], transactions: [], released: { at: '2026-12-16T10:00:00.000Z', by: 'u1', word: 'REFUNDERROR' } })
  test('a released attempt shows its day and word, is not through Shippo, and no label is shown until one turns up', () => {
    const view = shipmentViewOf(row({ status: 'voided', labelUrl: released, shippoTransactionId: null }), null, true, NOW)
    expect(view).toMatchObject({ released: { word: 'REFUNDERROR' }, releasedFound: false, throughShippo: false, removed: false, labelUrls: [] })
    const found = JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], released: { at: '2026-12-16T10:00:00.000Z', by: 'u1' }, found: true })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: found }), null, true, NOW)).toMatchObject({ releasedFound: true, throughShippo: true })
    const done = JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], released: { at: '2026-12-16T10:00:00.000Z', by: 'u1' }, found: true, refunded: ['tx1'] })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: done }), null, true, NOW).releasedFound).toBe(false)
  })
  test('a voided hand shipment is a removed one', () => {
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: null, shippoTransactionId: null }), null, true, NOW).removed).toBe(true)
    expect(shipmentViewOf(row({ status: 'voided' }), null, true, NOW).removed).toBe(false)
  })
})

describe('the refund of a voided shipment', () => {
  const stored = (extra: object) => JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], ...extra })
  test('asked until Shippo\'s word says final; rejected and other words are never success; overdue after 14 days; nothing for a live shipment', () => {
    expect(shipmentViewOf(row({ status: 'voided' }), null, true, NOW).refund).toMatchObject({ kind: 'asked' })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: stored({ settled: true }) }), null, true, NOW).refund).toMatchObject({ kind: 'refunded' })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: stored({ refundWord: 'REFUNDREJECTED' }) }), null, true, NOW).refund).toMatchObject({ kind: 'rejected', word: 'REFUNDREJECTED' })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: stored({ refundWord: 'NEWWORD' }) }), null, true, NOW).refund).toMatchObject({ kind: 'other', word: 'NEWWORD' })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: stored({ askedAt: '2026-11-20T00:00:00.000Z' }) }), null, true, NOW).refund).toMatchObject({ kind: 'overdue' })
    expect(shipmentViewOf(row({ status: 'voided', labelUrl: stored({ askedAt: '2026-12-10T00:00:00.000Z' }) }), null, true, NOW).refund).toMatchObject({ kind: 'asked' })
    expect(shipmentViewOf(row(), null, true, NOW).refund).toBeNull()
    // no ask day kept (a row voided before it was): counted from the shipped day
    expect(shipmentViewOf(row({ status: 'voided', shippedDay: '2026-11-01' }), null, true, NOW).refund).toMatchObject({ kind: 'overdue' })
  })
  test('a shipment with no Shippo label can be removed (words by kind); one with a label cannot', () => {
    expect(shipmentViewOf(row({ labelUrl: null, shippoTransactionId: null }), null, true, NOW).removable).toBe('Remove tracking')
    expect(shipmentViewOf(row({ labelUrl: null, shippoTransactionId: null, carrier: null, service: 'Pickup' }), null, true, NOW).removable).toBe('Undo delivered')
    expect(shipmentViewOf(row(), null, true, NOW).removable).toBeNull()
  })
})

describe('a shipment as the card is given it', () => {
  test('one label is one address; several are listed; a shipment with a transaction can be refreshed and voided, one by hand cannot', () => {
    expect(shipmentViewOf(row(), null, true, NOW)).toMatchObject({ labelUrls: ['https://l.test/1.pdf'], throughShippo: true })
    const many = JSON.stringify({ labels: ['https://l.test/1.pdf', 'https://l.test/2.pdf'], transactions: ['tx1', 'tx2'] })
    expect(shipmentViewOf(row({ labelUrl: many }), null, true, NOW).labelUrls).toHaveLength(2)
    expect(shipmentViewOf(row({ labelUrl: null, shippoTransactionId: null }), null, true, NOW)).toMatchObject({ labelUrls: [], throughShippo: false })
  })

  test('a purchase saved with fewer labels than boxes says how many were read, live or voided; a whole one, and one box, say nothing (review 2, I2)', () => {
    const short = JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], boxes: 2 })
    expect(shipmentViewOf(row({ labelUrl: short }), null, true, NOW)).toMatchObject({ short: { read: 1, boxes: 2 }, labelUrls: ['https://l.test/1.pdf'] })
    expect(shipmentViewOf(row({ labelUrl: JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], boxes: 2, refunded: ['tx1'] }), status: 'voided' }), null, true, NOW).short).toEqual({ read: 1, boxes: 2, failed: 0, missing: 1 })
    // Shippo lists the other as failed: still 1 of 2, and nothing missing that was paid for (re-review R5)
    expect(shipmentViewOf(row({ labelUrl: JSON.stringify({ labels: ['https://l.test/1.pdf'], transactions: ['tx1'], boxes: 2, failed: 1 }) }), null, true, NOW).short).toEqual({ read: 1, boxes: 2, failed: 1, missing: 0 })
    expect(shipmentViewOf(row({ labelUrl: JSON.stringify({ labels: ['https://l.test/1.pdf', 'https://l.test/2.pdf'], transactions: ['tx1', 'tx2'], boxes: 2 }) }), null, true, NOW).short).toBeNull()
    expect(shipmentViewOf(row(), null, true, NOW).short).toBeNull()
  })

  test('a Shippo label marked delivered can be undone; one not delivered, a voided one and a hand shipment (which has its own Undo) cannot (review 2, I3)', () => {
    expect(shipmentViewOf(row({ status: 'delivered' }), null, true, NOW).undoDelivered).toBe(true)
    expect(shipmentViewOf(row(), null, true, NOW).undoDelivered).toBe(false)
    expect(shipmentViewOf(row({ status: 'voided' }), null, true, NOW).undoDelivered).toBe(false)
    const hand = shipmentViewOf(row({ status: 'delivered', labelUrl: null, shippoTransactionId: null, carrier: null, service: 'Pickup', trackingNumber: null }), null, true, NOW)
    expect(hand).toMatchObject({ undoDelivered: false, removable: 'Undo delivered' })
    // tracking added by hand and marked delivered: the same Undo delivered as a label's, beside its Remove tracking (re-review R8)
    const byHand = shipmentViewOf(row({ status: 'delivered', labelUrl: null, shippoTransactionId: null, carrier: 'Freight Co', trackingNumber: 'PRO123' }), null, true, NOW)
    expect(byHand).toMatchObject({ undoDelivered: true, removable: 'Remove tracking' })
    expect(shipmentViewOf(row({ labelUrl: null, shippoTransactionId: null, carrier: 'Freight Co', trackingNumber: 'PRO123' }), null, true, NOW).undoDelivered).toBe(false)
  })

  test('releasable is the server\'s reading of the 30 minutes, at the moment the row is read: the card draws from it, never from its own clock', () => {
    const made = (minutesAgo: number) => row({ status: 'buying', labelUrl: null, shippoTransactionId: null, createdAt: new Date(NOW.getTime() - minutesAgo * 60_000) })
    expect(shipmentViewOf(made(29.99), null, true, NOW).releasable).toBe(false)
    expect(shipmentViewOf(made(30), null, true, NOW).releasable).toBe(true)
    expect(shipmentViewOf(made(45), null, true, NOW).releasable).toBe(true)
  })

  test('it never carries a Shippo id: the transaction is read for whether there is one, and no more', () => {
    expect(JSON.stringify(shipmentViewOf(row(), null, true, NOW))).not.toContain('tx1')
  })
})
