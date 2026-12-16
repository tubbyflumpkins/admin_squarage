import type { Offer } from '@/shipping/rates'
import type { StripeEvent } from '@/payments/stripe'
import {
  amountMatches, checkoutEffectOf, checkoutIdOf, checkPaid, deliveryMatches, differs, FALLBACK_NAME, linesMatch, matchedOffer, orderRecordOf, paidLate, paidThroughOldSession,
  sameAddress, shippingAmountMatches, taskTitle, unknownCheckoutTitle, type PaidFacts, type PaidRow,
} from './paidCheckout'

// The checks and the order's fields are pure functions over (the row, the paid session): every failing case
// here is one the old rule would have let through silently. Names, emails and addresses are invented.

const STANDARD: Offer = { id: 'shr_standard', kind: 'carrier', label: 'Standard shipping', amountCents: 1500 }
const LOCAL: Offer = { id: 'shr_local', kind: 'local_delivery', label: 'Local delivery', amountCents: 500 }
const ADDRESS = { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' as const }

const row = (over: Partial<PaidRow> = {}): PaidRow => ({
  id: 'checkout-1',
  status: 'open',
  orderId: 'order-1',
  sessionId: 'cs_test_current',
  subtotalCents: 50_000,
  delivery: 'ship',
  shipTo: { name: 'Pat Invented', phone: '512-555-0100', address: ADDRESS },
  offers: { options: [STANDARD, LOCAL], selectedId: STANDARD.id, totals: { subtotalCents: 50_000, shippingCents: 1500, taxCents: 0, totalCents: 51_500 } },
  contact: { name: 'Contact Invented', email: 'contact.invented@example.com', phone: '512-555-0199' },
  ...over,
})

const facts = (over: Partial<PaidFacts> = {}): PaidFacts => ({
  sessionId: 'cs_test_current',
  checkoutId: 'checkout-1',
  orderId: 'order-1',
  paymentIntentId: 'pi_invented',
  currency: 'usd',
  totalCents: 51_500,
  subtotalCents: 50_000,
  taxCents: 0,
  shippingCents: 1500,
  hasShippingCost: true,
  rateId: STANDARD.id,
  email: 'buyer.invented@example.com',
  shipTo: { name: 'Pat Invented', address: ADDRESS },
  ...over,
})

const pickupRow = (over: Partial<PaidRow> = {}) => row({ delivery: 'pickup', shipTo: null, offers: null, ...over })
const pickupFacts = (over: Partial<PaidFacts> = {}) => facts({ totalCents: 50_000, shippingCents: 0, rateId: 'shr_pickup', shipTo: null, ...over })

describe('the pre-tax check', () => {
  test('a delivery: total less tax is the lines and the stored offer the session names', () => {
    expect(amountMatches(row(), facts())).toBe(true)
  })

  test('tax is never compared: any tax Stripe took leaves the check as it was', () => {
    expect(amountMatches(row(), facts({ totalCents: 51_500 + 1234, taxCents: 1234 }))).toBe(true)
  })

  test('the customer picking the second offer passes', () => {
    expect(amountMatches(row(), facts({ rateId: LOCAL.id, totalCents: 50_500, shippingCents: 500 }))).toBe(true)
  })

  test('an amount that differs by one cent, either way, does not match', () => {
    expect(amountMatches(row(), facts({ totalCents: 51_501 }))).toBe(false)
    expect(amountMatches(row(), facts({ totalCents: 51_499 }))).toBe(false)
  })

  test('tax that makes up a difference does not hide it', () => {
    expect(amountMatches(row(), facts({ totalCents: 51_500, taxCents: 100 }))).toBe(false)
  })

  test('a pickup is compared against 0 shipping', () => {
    expect(amountMatches(pickupRow(), pickupFacts())).toBe(true)
    expect(amountMatches(pickupRow(), pickupFacts({ totalCents: 50_001 }))).toBe(false)
    expect(amountMatches(pickupRow(), pickupFacts({ totalCents: 51_500 }))).toBe(false)
  })

  test('a delivery whose rate is none of the stored offers, or whose offers are not stored, cannot match', () => {
    expect(amountMatches(row(), facts({ rateId: 'shr_unknown' }))).toBe(false)
    expect(amountMatches(row(), facts({ rateId: null }))).toBe(false)
    expect(amountMatches(row({ offers: null }), facts())).toBe(false)
  })

  test('a currency other than US dollars does not match, even with the right numbers', () => {
    expect(amountMatches(row(), facts({ currency: 'eur' }))).toBe(false)
    expect(amountMatches(row(), facts({ currency: null }))).toBe(false)
  })
})

describe('the delivery check', () => {
  test('the stored offer and the stored address: matches', () => {
    expect(deliveryMatches(row(), facts())).toBe(true)
  })

  test('an address compared trimmed, case-insensitive, an empty line 2 equal to none', () => {
    const typed = { ...ADDRESS, line1: '  12 INVENTED street ', city: 'austin', state: 'tx', line2: '' }
    expect(deliveryMatches(row(), facts({ shipTo: { name: 'x', address: typed } }))).toBe(true)
    expect(sameAddress({ ...ADDRESS, line2: '  ' }, ADDRESS)).toBe(true)
    expect(sameAddress({ ...ADDRESS, line2: 'Unit 4' }, ADDRESS)).toBe(false)
  })

  test('a rate id that is none of the stored offers does not match', () => {
    expect(deliveryMatches(row(), facts({ rateId: 'shr_from_an_older_answer' }))).toBe(false)
  })

  test('a different address does not match, in any part', () => {
    for (const other of [{ line1: '99 Other Road' }, { city: 'Dallas' }, { state: 'CA' }, { postal_code: '78702' }, { line2: 'Unit 4' }]) {
      expect(deliveryMatches(row(), facts({ shipTo: { name: 'Pat Invented', address: { ...ADDRESS, ...other } } }))).toBe(false)
    }
  })

  test('the address in flight (a row with an address and no offers) does not match', () => {
    expect(deliveryMatches(row({ offers: null }), facts())).toBe(false)
  })

  test('a row with no address, a session with no address, a delivery with no shipping: none matches', () => {
    expect(deliveryMatches(row({ shipTo: null }), facts())).toBe(false)
    expect(deliveryMatches(row(), facts({ shipTo: null }))).toBe(false)
    expect(deliveryMatches(row(), facts({ hasShippingCost: false, rateId: null }))).toBe(false)
  })

  test('a pickup takes no shipping and has no address; shipping or an address on a pickup session does not match', () => {
    expect(deliveryMatches(pickupRow(), pickupFacts())).toBe(true)
    expect(deliveryMatches(pickupRow(), pickupFacts({ shippingCents: 1500 }))).toBe(false)
    expect(deliveryMatches(pickupRow(), pickupFacts({ shipTo: { name: 'x', address: ADDRESS } }))).toBe(false)
  })

  test('shipping taken that differs from the matched offer is its own finding', () => {
    expect(shippingAmountMatches(row(), facts())).toBe(true)
    expect(shippingAmountMatches(row(), facts({ shippingCents: 1400 }))).toBe(false)
    // No matched offer: nothing to compare (the delivery check has said so)
    expect(shippingAmountMatches(row(), facts({ rateId: 'shr_unknown', shippingCents: 1 }))).toBe(true)
  })
})

describe('the other checks', () => {
  test('the lines: Stripe\'s subtotal against the row\'s; a session with none does not match', () => {
    expect(linesMatch(row(), facts())).toBe(true)
    expect(linesMatch(row(), facts({ subtotalCents: 50_001 }))).toBe(false)
    expect(linesMatch(row(), facts({ subtotalCents: null }))).toBe(false)
  })

  test('late: only a row that had been ended', () => {
    expect(paidLate(row({ status: 'expired' }))).toBe(true)
    expect(paidLate(row())).toBe(false)
  })

  test('an old session: not the row\'s current one, or naming another order', () => {
    expect(paidThroughOldSession(row(), facts())).toBe(false)
    expect(paidThroughOldSession(row(), facts({ sessionId: 'cs_test_older' }))).toBe(true)
    expect(paidThroughOldSession(row({ sessionId: null }), facts())).toBe(true)
    expect(paidThroughOldSession(row(), facts({ orderId: 'order-2' }))).toBe(true)
    expect(paidThroughOldSession(row(), facts({ orderId: null }))).toBe(false)
  })

  test('checkPaid: nothing for money that is what the checkout asked for', () => {
    expect(checkPaid(row(), facts())).toEqual([])
    expect(checkPaid(pickupRow(), pickupFacts())).toEqual([])
  })

  test('checkPaid names each trouble, and only that one', () => {
    expect(checkPaid(row(), facts({ totalCents: 51_600 }))).toEqual(['amount'])
    expect(checkPaid(row(), facts({ currency: 'eur' }))).toEqual(['amount'])
    expect(checkPaid(row({ status: 'expired' }), facts())).toEqual(['late'])
    expect(checkPaid(row(), facts({ sessionId: 'cs_test_older' }))).toEqual(['old_session'])
    expect(checkPaid(row(), facts({ shipTo: { name: 'x', address: { ...ADDRESS, city: 'Dallas' } } }))).toEqual(['delivery'])
    expect(checkPaid(row(), facts({ subtotalCents: 49_000, totalCents: 50_500 }))).toEqual(['amount', 'lines'])
  })

  test('an unknown rate id is the amount (it cannot be compared) and the delivery', () => {
    expect(checkPaid(row(), facts({ rateId: 'shr_unknown' }))).toEqual(['amount', 'delivery'])
  })

  test('the address in flight is the delivery, and the amount too (no offer to compare with)', () => {
    expect(checkPaid(row({ offers: null }), facts())).toEqual(['amount', 'delivery'])
  })

  test('a delivery with no shipping taken at all', () => {
    expect(checkPaid(row(), facts({ hasShippingCost: false, rateId: null, shippingCents: 0, totalCents: 50_000 }))).toEqual(['amount', 'delivery'])
  })

  test('a shipping amount that differs from the matched offer is the amount and the delivery choice', () => {
    expect(checkPaid(row(), facts({ shippingCents: 1400, totalCents: 51_400 }))).toEqual(['amount', 'delivery_choice'])
  })

  test('which findings make the outcome paid_differs', () => {
    expect(differs(['late'])).toBe(false)
    expect(differs(['old_session'])).toBe(false)
    expect(differs([])).toBe(false)
    for (const flag of ['amount', 'delivery', 'delivery_choice', 'lines'] as const) expect(differs([flag])).toBe(true)
  })

  test('each task says the order by number, and never a name or an address', () => {
    expect(taskTitle('amount', 12)).toBe('Order #12 was paid an amount that does not match its checkout. Check it before building.')
    expect(taskTitle('delivery_choice', 12)).toBe('Order #12 was paid without a known delivery choice. Check what was charged for shipping.')
    expect(taskTitle('delivery', 12)).toBe('Order #12: the paid delivery does not match the checkout. Check the address and shipping before building.')
    expect(taskTitle('lines', 12)).toBe("Order #12: the paid amount does not match the checkout's lines.")
    expect(taskTitle('late', 12)).toBe('Order #12 was paid after its checkout expired. Check it before building.')
    expect(taskTitle('old_session', 12)).toBe('Order #12 was paid through an old checkout session. Check the amount.')
    expect(unknownCheckoutTitle('pi_3Abc123456789xyz')).toBe('A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …789xyz.')
    for (const flag of ['amount', 'delivery_choice', 'delivery', 'lines', 'late', 'old_session'] as const) expect(taskTitle(flag, 1)).not.toMatch(/—|–/)
  })
})

describe('the offer matched', () => {
  test('by the rate id, among the stored ones; none for a pickup', () => {
    expect(matchedOffer(row(), facts())).toEqual(STANDARD)
    expect(matchedOffer(row(), facts({ rateId: LOCAL.id }))).toEqual(LOCAL)
    expect(matchedOffer(row(), facts({ rateId: 'shr_none' }))).toBeNull()
    expect(matchedOffer(pickupRow(), pickupFacts())).toBeNull()
  })
})

describe('the order made', () => {
  test('a delivery that checks out: the row\'s address and phone, the offer\'s label, Stripe\'s amounts', () => {
    const made = orderRecordOf(row(), facts({ taxCents: 100, totalCents: 51_600 }), [])
    expect(made).toMatchObject({
      customerName: 'Pat Invented',
      customerEmail: 'buyer.invented@example.com',
      customerPhone: '512-555-0199',
      delivery: 'shipping',
      shippingService: 'Standard shipping',
      shippingCents: 1500,
      taxCents: 100,
    })
    expect(made.shipTo).toEqual(row().shipTo)
    expect(made.address).toBe('12 Invented Street\nAustin, TX 78701')
  })

  test('local delivery is told by the matched offer\'s kind', () => {
    expect(orderRecordOf(row(), facts({ rateId: LOCAL.id, shippingCents: 500 }), []).delivery).toBe('local_delivery')
  })

  test('a delivery that does not match: Stripe\'s address, Stripe\'s shipping amount, the label only if the rate is known', () => {
    const other = { name: 'Sam Elsewhere', address: { ...ADDRESS, line1: '5 Other Road', city: 'Dallas' } }
    const made = orderRecordOf(row(), facts({ shipTo: other, rateId: 'shr_old', shippingCents: 900 }), ['delivery'])
    expect(made.shipTo?.address).toEqual(other.address)
    expect(made.customerName).toBe('Sam Elsewhere')
    expect(made.address).toContain('5 Other Road')
    expect(made.shippingCents).toBe(900)
    expect(made.shippingService).toBeNull()
    expect(made.delivery).toBe('shipping')
  })

  test('a pickup: no address, no service, the contact\'s name; the fallback when there is none', () => {
    const made = orderRecordOf(pickupRow(), pickupFacts(), [])
    expect(made).toMatchObject({ delivery: 'pickup', address: '', shipTo: null, shippingService: null, customerName: 'Contact Invented', shippingCents: 0 })
    const nameless = orderRecordOf(pickupRow({ contact: { name: null, email: null, phone: null } }), pickupFacts(), [])
    expect(nameless.customerName).toBe(FALLBACK_NAME)
    expect(nameless.customerPhone).toBeNull()
  })

  test('the email: Stripe\'s, else the contact\'s when it is one, else none', () => {
    expect(orderRecordOf(pickupRow(), pickupFacts({ email: '' }), []).customerEmail).toBe('contact.invented@example.com')
    expect(orderRecordOf(pickupRow({ contact: { name: null, email: 'not an email', phone: null } }), pickupFacts({ email: '' }), []).customerEmail).toBe('')
  })
})

describe('reading an event', () => {
  const session = (over: Record<string, unknown> = {}) => ({
    id: 'cs_test_current', mode: 'payment', payment_status: 'paid', currency: 'USD', metadata: { checkout_id: 'checkout-1', order_id: 'order-1' },
    payment_intent: 'pi_invented', amount_total: 51_700, amount_subtotal: 50_000,
    total_details: { amount_tax: 200, amount_shipping: 1500 },
    shipping_cost: { amount_subtotal: 1500, amount_tax: 0, amount_total: 1500, shipping_rate: 'shr_standard' },
    customer_details: { email: ' Buyer.Invented@Example.com ', name: 'Invented' },
    collected_information: { shipping_details: { name: ' Pat  Invented ', address: { line1: ' 12 Invented Street ', line2: null, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } },
    ...over,
  })
  const event = (type: string, object: unknown): StripeEvent => ({ id: 'evt_1', type, created: 1_800_000_000, livemode: false, data: { object } })

  test('only a session event naming a checkout is a checkout\'s', () => {
    expect(checkoutIdOf(event('checkout.session.completed', session()))).toBe('checkout-1')
    expect(checkoutIdOf(event('checkout.session.expired', session()))).toBe('checkout-1')
    expect(checkoutIdOf(event('checkout.session.completed', session({ metadata: { order_id: 'order-1' } })))).toBeNull()
    expect(checkoutIdOf(event('checkout.session.completed', session({ mode: 'subscription' })))).toBeNull()
    expect(checkoutIdOf(event('charge.refunded', session()))).toBeNull()
    expect(checkoutIdOf(event('checkout.session.completed', 'nothing'))).toBeNull()
  })

  test('a paid session: the numbers Stripe took, the rate, the address cleaned', () => {
    const effect = checkoutEffectOf(event('checkout.session.completed', session()))
    expect(effect).toEqual({
      kind: 'paid',
      facts: {
        sessionId: 'cs_test_current', checkoutId: 'checkout-1', orderId: 'order-1', paymentIntentId: 'pi_invented', currency: 'usd', totalCents: 51_700, subtotalCents: 50_000, taxCents: 200,
        shippingCents: 1500, hasShippingCost: true, rateId: 'shr_standard', email: 'Buyer.Invented@Example.com',
        shipTo: { name: 'Pat Invented', address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } },
      },
    })
  })

  test('async payment succeeded is paid too; unpaid and failed are not paid; expired is expired', () => {
    expect(checkoutEffectOf(event('checkout.session.async_payment_succeeded', session())).kind).toBe('paid')
    expect(checkoutEffectOf(event('checkout.session.completed', session({ payment_status: 'unpaid' }))).kind).toBe('not_paid')
    expect(checkoutEffectOf(event('checkout.session.async_payment_failed', session({ payment_status: 'unpaid' }))).kind).toBe('not_paid')
    expect(checkoutEffectOf(event('checkout.session.expired', session({ payment_status: 'unpaid', payment_intent: null, amount_total: null })))).toEqual({ kind: 'expired', sessionId: 'cs_test_current', checkoutId: 'checkout-1' })
  })

  test('a paid session with no payment or no amount, or one that is not paid, is unreadable: never an order', () => {
    expect(checkoutEffectOf(event('checkout.session.completed', session({ payment_intent: null }))).kind).toBe('unreadable')
    expect(checkoutEffectOf(event('checkout.session.completed', session({ amount_total: null }))).kind).toBe('unreadable')
    expect(checkoutEffectOf(event('checkout.session.completed', session({ payment_status: 'no_payment_required' }))).kind).toBe('unreadable')
    expect(checkoutEffectOf(event('checkout.session.completed', session({ id: '' }))).kind).toBe('unreadable')
  })

  test('a pickup\'s session: a shipping rate at 0 and no address', () => {
    const effect = checkoutEffectOf(event('checkout.session.completed', session({
      amount_total: 50_000, total_details: { amount_tax: 0, amount_shipping: 0 }, shipping_cost: { amount_subtotal: 0, shipping_rate: 'shr_pickup' }, collected_information: null,
    })))
    expect(effect).toMatchObject({ kind: 'paid', facts: { shippingCents: 0, hasShippingCost: true, rateId: 'shr_pickup', shipTo: null } })
  })

  test('an email that is not one is dropped, a rate given as an object is read', () => {
    const effect = checkoutEffectOf(event('checkout.session.completed', session({ customer_details: { email: 'nobody' }, shipping_cost: { amount_subtotal: 1500, shipping_rate: { id: 'shr_obj' } } })))
    expect(effect).toMatchObject({ kind: 'paid', facts: { email: '', rateId: 'shr_obj' } })
  })
})
