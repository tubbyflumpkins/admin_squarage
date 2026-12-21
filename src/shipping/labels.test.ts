import { LOCAL_DELIVERY_LABEL } from './labels'
import { LOCAL_DELIVERY_LABEL as PRICED_LABEL, MAX_PARCELS } from './priceShipping'
import {
  MAX_LABEL_BOXES,
  addressFormSchema,
  addressTextOf,
  byHandSchema,
  byPrice,
  chosenService,
  customerVisible,
  decodeLabels,
  defaultRate,
  encodeLabels,
  isLive,
  pickRefundWord,
  refundEach,
  refundMeaning,
  refundViewOf,
  reencode,
  failedBoxNext,
  labelNotice,
  listedWords,
  labelsShort,
  restFailedWords,
  withShippoList,
  orderMark,
  shipmentDifference,
  shipmentMatches,
  labelAddressProblem,
  parseShipTo,
  plainName,
  serviceInForce,
  shipStateOf,
  statusWord,
  trackedStatus,
  waitedDays,
  waitedWords,
} from './labels'

test('the studio\'s own delivery is named as the pricing rule names it, and a label takes as many boxes as a quote does', () => {
  expect(LOCAL_DELIVERY_LABEL).toBe(PRICED_LABEL)
  expect(MAX_LABEL_BOXES).toBe(MAX_PARCELS)
})

describe('which shipments count', () => {
  test('a shipment being bought or given back is not live; the rest are', () => {
    expect(isLive('buying')).toBe(false)
    expect(isLive('voided')).toBe(false)
    for (const status of ['shipped', 'in_transit', 'delivered', 'returned', 'failure', 'FEDEX_ODD_WORD']) expect(isLive(status)).toBe(true)
    expect(customerVisible([{ status: 'voided' }, { status: 'shipped' }, { status: 'buying' }])).toEqual([{ status: 'shipped' }])
  })

  test('words for a status, a carrier\'s own word shown as it is', () => {
    expect(statusWord('buying')).toBe('Not confirmed')
    expect(statusWord('in_transit')).toBe('On its way')
    expect(statusWord('exception')).toBe('exception')
  })

  test('a tracking word moves a shipment; unknown changes nothing', () => {
    expect(trackedStatus('TRANSIT')).toBe('in_transit')
    expect(trackedStatus('DELIVERED')).toBe('delivered')
    expect(trackedStatus('RETURNED')).toBe('returned')
    expect(trackedStatus('FAILURE')).toBe('failure')
    expect(trackedStatus('PRE_TRANSIT')).toBe('shipped')
    expect(trackedStatus('UNKNOWN')).toBeNull()
    expect(trackedStatus(null)).toBeNull()
  })
})

describe('the address of a label', () => {
  const stored = { name: 'Pat', phone: '555', address: { line1: '1 Test St', city: 'Los Angeles', state: 'CA', postal_code: '90012', country: 'US' } }
  test('read from the stored JSON or value; no street, city or state is no address', () => {
    expect(parseShipTo(JSON.stringify(stored))?.address.city).toBe('Los Angeles')
    expect(parseShipTo(stored)?.name).toBe('Pat')
    expect(parseShipTo({ ...stored, address: { ...stored.address, line1: '' } })).toBeNull()
    expect(parseShipTo(null)).toBeNull()
    expect(parseShipTo('not json')).toBeNull()
    // the phone is not read at all
    expect(JSON.stringify(parseShipTo(stored))).not.toContain('555')
  })
  test('what a label needs, said in words', () => {
    expect(labelAddressProblem(parseShipTo(stored), 'Pat')).toBeNull()
    expect(labelAddressProblem(null, 'Pat')).toMatch(/no address as data/)
    expect(labelAddressProblem(parseShipTo({ ...stored, name: '' }), '')).toMatch(/name/)
    expect(labelAddressProblem(parseShipTo({ ...stored, name: '' }), 'Pat')).toBeNull()
    expect(labelAddressProblem(parseShipTo({ ...stored, address: { ...stored.address, state: 'California' } }), 'Pat')).toMatch(/state/)
    expect(labelAddressProblem(parseShipTo({ ...stored, address: { ...stored.address, postal_code: '9001' } }), 'Pat')).toMatch(/ZIP/)
  })
  test('a country that is set and is not the US gets no label: "Milano, MI 20121" is not Michigan (review 2, m3)', () => {
    const italy = { ...stored, address: { ...stored.address, city: 'Milano', state: 'MI', postal_code: '20121', country: 'IT' } }
    expect(labelAddressProblem(parseShipTo(italy), 'Pat')).toBe('A label needs a US address. Use Edit on the Customer card.')
    // US in any case, or no country at all (an address typed in the office), is fine
    for (const country of ['US', 'us', ' US ', '']) expect(labelAddressProblem(parseShipTo({ ...stored, address: { ...stored.address, country } }), 'Pat')).toBeNull()
    expect(labelAddressProblem(parseShipTo({ ...stored, address: { line1: '2 Test Ave', city: 'Austin', state: 'TX', postal_code: '78701' } }), 'Pat')).toBeNull()
  })
  test('the change form takes a name, street, city, a two-letter state and a ZIP; the state is upper-cased', () => {
    const good = { name: ' Pat ', line1: '2 Test Ave', line2: '', city: 'Austin', state: 'tx', postalCode: '78701' }
    expect(addressFormSchema.parse(good)).toEqual({ name: 'Pat', line1: '2 Test Ave', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })
    for (const bad of [{ state: 'Texas' }, { postalCode: '787' }, { line1: ' ' }, { name: '' }, { city: '' }]) expect(addressFormSchema.safeParse({ ...good, ...bad }).success).toBe(false)
    expect(addressTextOf({ line1: '2 Test Ave', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701' })).toBe('2 Test Ave\nApt 4\nAustin, TX 78701')
    expect(addressTextOf({ line1: '2 Test Ave', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })).toBe('2 Test Ave\nAustin, TX 78701')
  })
})

describe('the service the customer paid for', () => {
  test('a carrier service is current for a shipping order only, the studio\'s own delivery for a local one only, none for a pickup', () => {
    expect(serviceInForce('shipping', 'UPS Ground')).toBe('UPS Ground')
    expect(serviceInForce('local_delivery', 'UPS Ground')).toBeNull()
    expect(serviceInForce('pickup', 'UPS Ground')).toBeNull()
    expect(serviceInForce('local_delivery', 'Local delivery')).toBe('Local delivery')
    expect(serviceInForce('shipping', 'Local delivery')).toBeNull()
    expect(serviceInForce('shipping', null)).toBeNull()
    expect(serviceInForce('shipping', ' ')).toBeNull()
  })

  const offers = { options: [{ id: 'a', label: 'UPS Ground', kind: 'carrier', amountCents: 1500, carrier: 'UPS', serviceToken: 'ups_ground' }, { id: 'b', label: 'Local delivery', kind: 'local_delivery', amountCents: 0 }], selectedId: 'a' }
  test('the chosen offer is the stored one that carries the order\'s service label and names a carrier and token', () => {
    expect(chosenService(offers, 'UPS Ground')).toEqual({ label: 'UPS Ground', carrier: 'UPS', serviceToken: 'ups_ground' })
    expect(chosenService(offers, 'Local delivery')).toBeNull()
    expect(chosenService(offers, null)).toBeNull()
    expect(chosenService(null, 'UPS Ground')).toBeNull()
    expect(chosenService({ options: 'x' }, 'UPS Ground')).toBeNull()
  })

  test('among today\'s rates the default is the same carrier and token; without it there is none, and rates are listed cheapest first', () => {
    const rates = [
      { carrier: 'USPS', serviceToken: 'usps_priority', amountCents: 2655 },
      { carrier: 'UPS', serviceToken: 'ups_ground', amountCents: 1210 },
      { carrier: 'UPS', serviceToken: 'ups_second_day_air', amountCents: 3480 },
    ]
    const chosen = { label: 'UPS Ground', carrier: 'UPS', serviceToken: 'ups_ground' }
    expect(defaultRate(rates, chosen)).toBe(rates[1])
    expect(defaultRate(rates, { ...chosen, carrier: 'FedEx' })).toBeNull()
    expect(defaultRate(rates, { ...chosen, serviceToken: 'ups_3_day_select' })).toBeNull()
    expect(defaultRate(rates, null)).toBeNull()
    expect(byPrice(rates).map((r) => r.amountCents)).toEqual([1210, 2655, 3480])
  })
})

describe('a stored label', () => {
  test('one label is its address alone; several are kept as JSON with every transaction, the boxes and what was refunded, and read back', () => {
    expect(encodeLabels(['https://a.test/1.pdf'], ['t1'])).toBe('https://a.test/1.pdf')
    const many = encodeLabels(['https://a.test/1.pdf', 'https://a.test/2.pdf'], ['t1', 't2'], 2)!
    expect(JSON.parse(many)).toEqual({ labels: ['https://a.test/1.pdf', 'https://a.test/2.pdf'], transactions: ['t1', 't2'], boxes: 2 })
    expect(decodeLabels('https://a.test/1.pdf', 't1')).toEqual({ urls: ['https://a.test/1.pdf'], transactionIds: ['t1'], boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] })
    expect(decodeLabels(many, 't1')).toEqual({ urls: ['https://a.test/1.pdf', 'https://a.test/2.pdf'], transactionIds: ['t1', 't2'], boxes: 2, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] })
    expect(decodeLabels(null, 't1')).toEqual({ urls: [], transactionIds: ['t1'], boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] })
    expect(decodeLabels('{broken', 't1')).toEqual({ urls: [], transactionIds: ['t1'], boxes: null, refunded: [], settled: false, released: null, found: false, askedAt: null, refundWord: null, failed: 0, refundWords: [] })
    expect(encodeLabels([], [])).toBeNull()
    expect(encodeLabels([], ['t1'])).toBeNull()
  })

  test('more than one transaction is always kept, even when no label address survived (I4b); a partial refund and the box count are remembered', () => {
    expect(JSON.parse(encodeLabels([], ['t1', 't2'])!)).toEqual({ labels: [], transactions: ['t1', 't2'] })
    expect(decodeLabels(encodeLabels([], ['t1', 't2']), 't1').transactionIds).toEqual(['t1', 't2'])
    const partial = encodeLabels(['https://a.test/1.pdf'], ['t1'], null, ['t1'])!
    expect(decodeLabels(partial, 't1')).toMatchObject({ refunded: ['t1'] })
    expect(decodeLabels(encodeLabels(['https://a.test/1.pdf', 'https://a.test/2.pdf'], ['t1', 't2'], 2, ['t2']), 't1').refunded).toEqual(['t2'])
  })

  test('Shippo\'s final word on a refund is remembered in the same JSON, and read back', () => {
    const settled = encodeLabels(['https://a.test/1.pdf'], ['t1'], null, ['t1'], true)!
    expect(decodeLabels(settled, 't1')).toMatchObject({ settled: true, refunded: ['t1'] })
    expect(decodeLabels('https://a.test/1.pdf', 't1').settled).toBe(false)
  })

  test('a released attempt is always JSON: who, when and Shippo\'s word, with the transaction kept, and whether a label turned up', () => {
    const released = { at: '2026-12-16T10:00:00.000Z', by: 'u1', word: 'REFUNDERROR' }
    expect(decodeLabels(encodeLabels([], [], null, [], false, released), null)).toMatchObject({ released, found: false, transactionIds: [] })
    expect(decodeLabels(encodeLabels([], ['t1'], null, [], false, released), 't1')).toMatchObject({ released, transactionIds: ['t1'] })
    expect(decodeLabels(encodeLabels(['https://a.test/1.pdf'], ['t1'], null, [], false, released, true), 't1')).toMatchObject({ found: true, urls: ['https://a.test/1.pdf'] })
    expect(decodeLabels('https://a.test/1.pdf', 't1').released).toBeNull()
  })

  test('a notice is said for a partial refund, and for nothing else', () => {
    expect(labelNotice(decodeLabels(encodeLabels(['a', 'b', 'c'].map((x) => `https://a.test/${x}`), ['t1', 't2', 't3'], 3, ['t1']), 't1'))).toBe('1 of 3 labels refunded. Void again to finish.')
    expect(labelNotice(decodeLabels(encodeLabels(['a', 'b'].map((x) => `https://a.test/${x}`), ['t1', 't2'], 2), 't1'))).toBeNull()
    expect(labelNotice(decodeLabels('https://a.test/1.pdf', 't1'))).toBeNull()
    // every label on record given back while the shipment has more boxes than labels on record (one was still being made at the void): the refund that
    // was asked is said all the same, counted against the boxes (re-review R4)
    expect(labelNotice(decodeLabels(JSON.stringify({ labels: [], transactions: ['t1'], boxes: 2, refunded: ['t1'] }), 't1'))).toBe('1 of 2 labels refunded. Void again to finish.')
    expect(labelNotice(decodeLabels(JSON.stringify({ labels: [], transactions: ['t1', 't2'], boxes: 3, refunded: ['t1'] }), 't1'))).toBe('1 of 3 labels refunded. Void again to finish.')
    // a box whose label failed at Shippo has no label to give back: it is not counted, so the card agrees with the void's own answer ("1 of 2") (re-review 2, S5)
    expect(labelNotice(decodeLabels(JSON.stringify({ labels: [], transactions: ['t1', 't2'], boxes: 3, refunded: ['t1'], failed: 1 }), 't1'))).toBe('1 of 2 labels refunded. Void again to finish.')
    expect(labelNotice(decodeLabels(JSON.stringify({ labels: [], transactions: ['t1', 't2'], boxes: 3, refunded: ['t1', 't2'], failed: 1 }), 't1'))).toBeNull()
    // every label of every box given back is a void, not a notice
    expect(labelNotice(decodeLabels(JSON.stringify({ labels: [], transactions: ['t1', 't2'], boxes: 2, refunded: ['t1', 't2'] }), 't1'))).toBeNull()
  })
})

describe('fewer labels on record than boxes, and what Shippo\'s own list adds (review 2, I2)', () => {
  const url = (x: string) => `https://a.test/${x}.pdf`
  const short = () => decodeLabels(encodeLabels([url('1')], ['t1'], 2), 't1')
  const listed = (id: string, state = 'success') => ({ id, state, labelUrl: state === 'waiting' || state === 'failed' ? null : url(id.slice(1)) })

  test('a purchase saved with one label of two boxes is short: 1 of 2; a whole list, one box, and an unknown number of boxes are not', () => {
    // exactly what a purchase whose read of the other label failed stores
    expect(encodeLabels([url('1')], ['t1'], 2)).toBe(JSON.stringify({ labels: [url('1')], transactions: ['t1'], boxes: 2 }))
    expect(labelsShort(short())).toEqual({ read: 1, boxes: 2, failed: 0, missing: 1 })
    expect(labelsShort(decodeLabels(encodeLabels([url('1'), url('2')], ['t1', 't2'], 2), 't1'))).toBeNull()
    expect(labelsShort(decodeLabels(url('1'), 't1'))).toBeNull()
    expect(labelsShort(decodeLabels(encodeLabels([url('1'), url('2')], ['t1', 't2']), 't1'))).toBeNull()
  })

  test('Shippo\'s list adds the labels not on record, the ones on record first; the list is whole then, and both files can be printed', () => {
    const whole = withShippoList(short(), [listed('t2'), listed('t1')])
    expect(whole).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1'), url('2')], boxes: 2 })
    expect(labelsShort(whole)).toBeNull()
    // it survives the column: written and read again
    expect(decodeLabels(reencode(whole, {}), 't1')).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1'), url('2')], boxes: 2 })
  })

  test('a label still being made and a failed one (no label was made) are not added: the list stays short', () => {
    for (const state of ['waiting', 'failed']) {
      const still = withShippoList(short(), [listed('t1'), listed('t2', state)])
      expect(still.transactionIds).toEqual(['t1'])
      expect(labelsShort(still)).toMatchObject({ read: 1, boxes: 2 })
    }
  })

  test('a label Shippo lists as failed is remembered as that: the record stays short, but nothing is missing that was paid for (re-review R5)', () => {
    const failed = withShippoList(short(), [listed('t1'), listed('t2', 'failed')])
    expect(labelsShort(failed)).toEqual({ read: 1, boxes: 2, failed: 1, missing: 0 })
    expect(restFailedWords(labelsShort(failed)!)).toBe('Shippo made 1 of 2 labels. It lists the other as failed.')
    // it survives the column, and the bare address is never written for it
    const text = reencode(failed)!
    expect(JSON.parse(text)).toMatchObject({ transactions: ['t1'], boxes: 2, failed: 1 })
    expect(labelsShort(decodeLabels(text, 't1'))).toEqual({ read: 1, boxes: 2, failed: 1, missing: 0 })
    // reading the same list again changes nothing (nothing to save)
    expect(withShippoList(failed, [listed('t1'), listed('t2', 'failed')])).toBe(failed)
    // three boxes: one read, one failed, one not listed yet
    const three = withShippoList(decodeLabels(encodeLabels([url('1')], ['t1'], 3), 't1'), [listed('t1'), listed('t2', 'failed')])
    expect(labelsShort(three)).toEqual({ read: 1, boxes: 3, failed: 1, missing: 1 })
    // the one not listed turns up: two failed of three would read "the others"
    expect(restFailedWords({ read: 1, boxes: 3, failed: 2, missing: 0 })).toBe('Shippo made 1 of 3 labels. It lists the others as failed.')
    // and what to do next about a box with no label, in plain words (re-review 2, S7)
    expect(failedBoxNext({ read: 1, boxes: 2, failed: 1, missing: 0 })).toBe('That box has no label. To ship it, buy another label for that box alone.')
    expect(failedBoxNext({ read: 1, boxes: 3, failed: 2, missing: 0 })).toBe('Those boxes have no label. To ship them, buy another label for those boxes alone.')
    expect(failedBoxNext({ read: 1, boxes: 2, failed: 1, missing: 0 })).not.toMatch(/\u2014|\u2013/)
    // how many labels Shippo listed, of the ones that can exist: a failed box is said by itself, never counted as a label not listed (re-review 2, S5)
    expect(listedWords({ read: 1, boxes: 2, failed: 0, missing: 1 })).toBe('Shippo listed 1 of 2 labels for this shipment.')
    expect(listedWords({ read: 1, boxes: 3, failed: 1, missing: 1 })).toBe('Shippo listed 1 of 2 labels for this shipment. It lists 1 more as failed.')
    expect(listedWords({ read: 2, boxes: 5, failed: 2, missing: 1 })).toBe('Shippo listed 2 of 3 labels for this shipment. It lists 2 more as failed.')
    // a failed one that was made after all (Shippo's list says so now) is no longer counted as failed
    const healed = withShippoList(failed, [listed('t1'), listed('t2')])
    expect(labelsShort(healed)).toBeNull()
    expect(healed.failed).toBe(0)
    // a refund's final mark is not undone by learning that a label failed
    const settled = { ...short(), settled: true, refunded: ['t1'] }
    expect(withShippoList(settled, [listed('t1'), listed('t2', 'failed')])).toMatchObject({ settled: true, failed: 1 })
  })

  test('a label in a state we do not know was made: it is on record (a void asks for it), with no file to print', () => {
    expect(withShippoList(short(), [listed('t1'), { id: 't2', state: 'unknown', labelUrl: url('2') }])).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1')] })
  })

  test('a list that adds nothing gives back the very same record (nothing to save)', () => {
    const stored = short()
    expect(withShippoList(stored, [listed('t1')])).toBe(stored)
    expect(withShippoList(stored, [])).toBe(stored)
  })

  test('a label given back already is on record (so a void can see it) and has no file to print; one whose refund was rejected still stands', () => {
    const back = withShippoList(short(), [listed('t1'), listed('t2', 'refunded')])
    expect(back).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1')] })
    const rejected = withShippoList(short(), [listed('t1'), listed('t2', 'refund_rejected')])
    expect(rejected).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1'), url('2')] })
  })

  test('what the record already remembered stays: refunds, the ask day, a release; a final refund is no longer final when another label turns up', () => {
    const stored = decodeLabels(encodeLabels([url('1')], ['t1'], 2, ['t1'], true, null, false, { askedAt: '2026-12-16T10:00:00.000Z' }), 't1')
    const more = withShippoList(stored, [listed('t1', 'refunded'), listed('t2')])
    expect(more).toMatchObject({ transactionIds: ['t1', 't2'], refunded: ['t1'], askedAt: '2026-12-16T10:00:00.000Z', settled: false, urls: [url('2')] })
  })

  test('more labels than the boxes on record: the record says as many boxes as labels, never "3 of 2"', () => {
    expect(withShippoList(short(), [listed('t1'), listed('t2'), listed('t3')])).toMatchObject({ transactionIds: ['t1', 't2', 't3'], boxes: 3 })
  })

  test('a label on record that Shippo\'s list does not hold keeps its file, and the new ones follow', () => {
    expect(withShippoList(short(), [listed('t2')])).toMatchObject({ transactionIds: ['t1', 't2'], urls: [url('1'), url('2')] })
  })
})

describe('parcels as Shippo returns them (F1)', () => {
  const to = { name: 'Pat', street1: '2 Test Ave', street2: '', city: 'Austin', state: 'TX', zip: '78701' }
  const want = (parcels: { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }[]) => ({ mark: orderMark('o1'), to, parcels })
  test('sides are compared as sorted numbers, parcels as a set: sent 18 x 18 x 34 and 12 x 20 x 8, read back longest first as four-decimal numbers', () => {
    const sent = want([{ lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }, { lengthIn: 12, widthIn: 20, heightIn: 8, weightLb: 5 }])
    const back = want([{ lengthIn: 20.0, widthIn: 12.0, heightIn: 8.0, weightLb: 5.0 }, { lengthIn: 34.0, widthIn: 18.0, heightIn: 18.0, weightLb: 22.0 }])
    expect(shipmentDifference(back, sent)).toBeNull()
    expect(shipmentDifference(want([{ lengthIn: 34, widthIn: 18, heightIn: 19, weightLb: 22 }]), want([{ lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }]))).toBe('boxes')
    expect(shipmentDifference(want([{ lengthIn: 34, widthIn: 18, heightIn: 18, weightLb: 23 }]), want([{ lengthIn: 18, widthIn: 18, heightIn: 34, weightLb: 22 }]))).toBe('boxes')
  })
  test('the part that changed is named: the order, the address, the boxes (in that order of precedence)', () => {
    const base = want([{ lengthIn: 1, widthIn: 1, heightIn: 1, weightLb: 1 }])
    expect(shipmentDifference({ ...base, mark: 'x' }, base)).toBe('order')
    expect(shipmentDifference({ ...base, to: { ...to, city: 'Dallas' } }, base)).toBe('address')
    expect(shipmentDifference({ ...base, parcels: [] }, base)).toBe('boxes')
  })
})

describe('a rate belongs to an order as it is now (C1)', () => {
  const to = { name: 'Pat', street1: '2 Test Ave', street2: '', city: 'Austin', state: 'TX', zip: '78701' }
  const box = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
  const held = { mark: orderMark('o1'), to, parcels: [box] }
  test('the mark names the order', () => expect(orderMark('o1')).toBe('squarage-order:o1'))
  test('it matches the same order, address and boxes, spacing and capitals aside; anything else does not', () => {
    expect(shipmentMatches(held, held)).toBe(true)
    expect(shipmentMatches({ ...held, to: { ...to, street1: ' 2  TEST AVE ' } }, held)).toBe(true)
    for (const other of [{ mark: orderMark('o2') }, { to: { ...to, zip: '75201' } }, { to: { ...to, street2: 'Apt 1' } }, { parcels: [{ ...box, heightIn: 9 }] }, { parcels: [box, box] }, { parcels: [] }]) {
      expect(shipmentMatches({ ...held, ...other }, held)).toBe(false)
    }
  })
})

describe('tracking by hand', () => {
  const good = { orderId: 'o1', carrier: 'Freight Co', trackingNumber: 'ABC123', trackingUrl: 'https://carrier.test/t/ABC123', emailCustomer: true }
  test('an https address, or none, is taken; any other address is refused with its words', () => {
    expect(byHandSchema.safeParse(good).success).toBe(true)
    expect(byHandSchema.safeParse({ ...good, trackingUrl: '' }).success).toBe(true)
    for (const bad of ['http://carrier.test/t', 'javascript:alert(1)', 'ftp://x.test', 'carrier.test/t', '//carrier.test']) {
      const result = byHandSchema.safeParse({ ...good, trackingUrl: bad })
      expect(result.success, bad).toBe(false)
      expect(result.error?.issues[0].message).toBe('The tracking address must start with https://.')
    }
    expect(byHandSchema.safeParse({ ...good, carrier: ' ' }).success).toBe(false)
    expect(byHandSchema.safeParse({ ...good, trackingNumber: '' }).success).toBe(false)
  })
})

test('days waited are whole studio days, never negative, said plainly', () => {
  expect(waitedDays('2026-12-10', '2026-12-13')).toBe(3)
  expect(waitedDays('2026-12-13', '2026-12-13')).toBe(0)
  expect(waitedDays('2026-12-14', '2026-12-13')).toBe(0)
  expect(waitedDays('2026-12-31', '2027-01-02')).toBe(2)
  expect(waitedWords(0)).toBe('Paid today')
  expect(waitedWords(1)).toBe('Waiting 1 day')
  expect(waitedWords(3)).toBe('Waiting 3 days')
})

test('a service name is shown without the carrier\'s marks', () => {
  expect(plainName('UPS 2nd Day Air®')).toBe('UPS 2nd Day Air')
  expect(plainName('Next Day Air®  Early')).toBe('Next Day Air Early')
  expect(plainName('Ground')).toBe('Ground')
})

describe('what the shipments say of an order', () => {
  const at = new Date('2026-12-16T10:00:00Z')
  test('none live: nothing; any live: shipped; every live one arrived: delivered; a voided or unconfirmed one is not there', () => {
    expect(shipStateOf([])).toBeNull()
    expect(shipStateOf([{ status: 'voided', deliveredAt: null }, { status: 'buying', deliveredAt: null }])).toBeNull()
    expect(shipStateOf([{ status: 'shipped', deliveredAt: null }])).toBe('shipped')
    expect(shipStateOf([{ status: 'delivered', deliveredAt: at }, { status: 'in_transit', deliveredAt: null }])).toBe('shipped')
    expect(shipStateOf([{ status: 'delivered', deliveredAt: at }, { status: 'voided', deliveredAt: null }])).toBe('delivered')
    expect(shipStateOf([{ status: 'shipped', deliveredAt: at }])).toBe('delivered')
  })

  test('it says what the customer\'s status call says: the two read the same shipments the same way', async () => {
    const { orderStateOf } = await import('@/store/orderStatus')
    const cases: { status: string; shippedAt: Date | null; deliveredAt: Date | null }[][] = [
      [],
      [{ status: 'voided', shippedAt: at, deliveredAt: null }],
      [{ status: 'buying', shippedAt: null, deliveredAt: null }],
      [{ status: 'shipped', shippedAt: at, deliveredAt: null }],
      [{ status: 'delivered', shippedAt: at, deliveredAt: at }],
      [{ status: 'delivered', shippedAt: at, deliveredAt: at }, { status: 'in_transit', shippedAt: at, deliveredAt: null }],
      [{ status: 'delivered', shippedAt: at, deliveredAt: at }, { status: 'voided', shippedAt: at, deliveredAt: null }],
    ]
    for (const shipments of cases) {
      const state = orderStateOf({ cancelled: false, paidCents: 100, refundedCents: null, shipments })
      expect(shipStateOf(shipments), JSON.stringify(shipments)).toBe(state === 'paid' ? null : state)
    }
  })
})

describe('what Shippo\'s words for a refund mean (S-N1)', () => {
  test('only REFUNDED is final; pending and queued are asked; a rejection or an error is a rejection; anything else is another word', () => {
    expect(refundMeaning('REFUNDED')).toBe('refunded')
    for (const word of ['REFUNDPENDING', 'QUEUED', 'PENDING']) expect(refundMeaning(word)).toBe('asked')
    for (const word of ['REFUNDREJECTED', 'REFUNDERROR', 'ERROR']) expect(refundMeaning(word)).toBe('rejected')
    for (const word of ['WHATEVER', '']) expect(refundMeaning(word)).toBe('other')
    // a plain SUCCESS on a voided shipment is a label that still stands (the refund never registered): never shown as a word for a refund (review 2, m11)
    expect(refundMeaning('SUCCESS')).toBe('standing')
  })

  test('the view: settled is refunded; a rejection never becomes asked or refunded; 14 days on is overdue', () => {
    const base = decodeLabels(null, 't1')
    const now = new Date('2026-12-16T00:00:00Z')
    expect(refundViewOf({ ...base, settled: true }, now).kind).toBe('refunded')
    expect(refundViewOf({ ...base, refundWord: 'REFUNDREJECTED', askedAt: '2026-12-15T00:00:00Z' }, now).kind).toBe('rejected')
    expect(refundViewOf({ ...base, refundWord: 'SUCCESS', askedAt: '2026-12-15T00:00:00Z' }, now).kind).toBe('standing')
    expect(refundViewOf({ ...base, askedAt: '2026-12-15T00:00:00Z' }, now).kind).toBe('asked')
    expect(refundViewOf({ ...base, askedAt: '2026-11-30T00:00:00Z' }, now).kind).toBe('overdue')
    expect(refundViewOf({ ...base, refundWord: 'ODD' }, now)).toMatchObject({ kind: 'other', word: 'ODD' })
    // several labels whose refunds differ: the one the owner can act on (a label still good) decides the kind, whatever its place, and each label's state is said (re-review R6)
    const two = { ...decodeLabels(JSON.stringify({ labels: [], transactions: ['t1', 't2'], refunded: ['t1', 't2'] }), 't1'), askedAt: '2026-12-15T00:00:00Z' }
    expect(pickRefundWord(['REFUNDREJECTED', 'SUCCESS'])).toBe('SUCCESS')
    expect(pickRefundWord(['REFUNDPENDING', 'ODD', 'REFUNDERROR'])).toBe('REFUNDERROR')
    expect(pickRefundWord(['REFUNDED', 'ODD'])).toBe('ODD')
    expect(pickRefundWord(['REFUNDED', 'REFUNDPENDING'])).toBeNull()
    expect(refundViewOf({ ...two, refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] }, now)).toMatchObject({ kind: 'standing', each: 'Label 1: not refunded. Label 2: still good.' })
    expect(refundViewOf({ ...two, refundWords: ['REFUNDED', 'REFUNDPENDING'] }, now)).toMatchObject({ kind: 'asked', each: 'Label 1: refunded. Label 2: refund asked.' })
    expect(refundEach(['REFUNDED', 'ODD', 'SUCCESS'])).toBe('Label 1: refunded. Label 2: Shippo says ODD. Label 3: still good.')
    // all the same, one label, or words that do not match the labels on record: no line for each
    expect(refundViewOf({ ...two, refundWords: ['REFUNDPENDING', 'QUEUED'] }, now).each ?? null).toBeNull()
    expect(refundViewOf({ ...two, refundWords: ['REFUNDPENDING'] }, now).each ?? null).toBeNull()
    expect(refundViewOf({ ...base, refundWord: 'SUCCESS' }, now).each ?? null).toBeNull()
    // the words survive the column
    expect(decodeLabels(reencode(two, { refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] }), 't1')).toMatchObject({ refundWord: 'SUCCESS', refundWords: ['REFUNDREJECTED', 'SUCCESS'] })
    expect(decodeLabels(reencode(two), 't1').refundWords).toEqual([])
    // an old voided row with no ask day counts from its shipped day (the earliest it can have been asked)
    expect(refundViewOf(base, now, '2026-11-20').kind).toBe('overdue')
    expect(refundViewOf(base, now, '2026-12-10').kind).toBe('asked')
    expect(refundViewOf(base, now).kind).toBe('asked')
  })

  test('re-encoding changes only what is named: a released mark, found and the ask day survive a settle', () => {
    const released = { at: '2026-12-16T10:00:00.000Z', by: 'u1' }
    const first = encodeLabels(['https://a.test/1.pdf'], ['t1'], 1, [], false, released, true, { askedAt: '2026-12-16T11:00:00.000Z' })!
    const next = decodeLabels(reencode(decodeLabels(first, 't1'), { settled: true }), 't1')
    expect(next).toMatchObject({ settled: true, released, found: true, askedAt: '2026-12-16T11:00:00.000Z', urls: ['https://a.test/1.pdf'] })
  })
})
