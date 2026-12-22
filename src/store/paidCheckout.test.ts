import type { Offer } from '@/shipping/rates'
import type { StripeEvent } from '@/payments/stripe'
import {
  amountMatches, checkoutEffectOf, checkoutIdOf, checkPaid, deliveryMatches, differs, FALLBACK_NAME, linesMatch, matchedOffer, orderRecordOf, paidLate, paidThroughOldSession,
  codeLeftOnTitle, sameAddress, sameLinesPaid, shippingAmountMatches, taskTitle, unknownCheckoutTitle, type PaidFacts, type PaidRow,
} from './paidCheckout'
import type { FrozenLine } from './freeze'
import { linesHash } from './linesHash'

// The checks and the order's fields are pure functions over (the row, the paid session): every failing case
// here is one the old rule would have let through silently. Names, emails and addresses are invented.

const STANDARD: Offer = { id: 'shr_standard', kind: 'carrier', label: 'Standard shipping', amountCents: 1500 }
const LOCAL: Offer = { id: 'shr_local', kind: 'local_delivery', label: 'Local delivery', amountCents: 500 }
const ADDRESS = { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' as const }

const line = (over: Partial<FrozenLine> = {}): FrozenLine => ({ variantId: 'variant-oak', productId: 'product-shelf', title: 'Shelf', variantTitle: 'Oak', collection: 'Tiled', quantity: 2, unitCents: 25_000, fromStock: false, imageSrc: null, ...over })
/** The row's lines, and the same cart in another finish: the same price, another thing. */
const OAK = [line()]
const WALNUT = [line({ variantId: 'variant-walnut', variantTitle: 'Walnut' })]

const row = (over: Partial<PaidRow> = {}): PaidRow => ({
  id: 'checkout-1',
  kind: 'cart',
  status: 'open',
  orderId: 'order-1',
  sessionId: 'cs_test_current',
  lines: OAK,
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
  linesHash: linesHash(OAK),
  taxCents: 0,
  amountsReadable: true,
  discountCents: 0,
  discounted: false,
  promotionCodeId: null,
  takesCodes: true,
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

  test('the lines themselves: another cart of the same price (another finish) is caught by the hash, and only by it', () => {
    const other = facts({ linesHash: linesHash(WALNUT) })
    // Every amount agrees: the subtotal check, the amount check and the delivery check all pass
    expect(linesMatch(row(), other)).toBe(true)
    expect(amountMatches(row(), other)).toBe(true)
    expect(deliveryMatches(row(), other)).toBe(true)
    expect(sameLinesPaid(row(), other)).toBe(false)
    expect(sameLinesPaid(row(), facts())).toBe(true)
    expect(sameLinesPaid(row({ lines: WALNUT }), other)).toBe(true)
  })

  test('other lines at the same money: one flag, a task, and the order is still made as paid (not paid_differs: the money is the order\'s)', () => {
    const flags = checkPaid(row(), facts({ linesHash: linesHash(WALNUT) }))
    expect(flags).toEqual(['other_lines'])
    expect(differs(flags)).toBe(false)
    expect(taskTitle('other_lines', 12)).toBe("Order #0012: the lines paid for in Stripe are not the order's lines. The amounts match. Check them in Stripe before building.")
    expect(taskTitle('other_lines', 12)).not.toMatch(/—|–|@/)
  })

  test('a session made before the hash was written has none: judged by its subtotal alone, never a mismatch', () => {
    expect(sameLinesPaid(row(), facts({ linesHash: null }))).toBe(true)
    expect(checkPaid(row(), facts({ linesHash: null }))).toEqual([])
    expect(checkPaid(row({ lines: WALNUT }), facts({ linesHash: null }))).toEqual([])
  })

  test('a subtotal that differs says so in its own words, once: the hash adds no second flag', () => {
    expect(checkPaid(row(), facts({ subtotalCents: 49_000, totalCents: 50_500, linesHash: linesHash(WALNUT) }))).toEqual(['amount', 'lines'])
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
    expect(taskTitle('amount', 12)).toBe('Order #0012 was paid an amount that does not match its checkout. Check it before building.')
    expect(taskTitle('delivery_choice', 12)).toBe('Order #0012 was paid without a known delivery choice. Check what was charged for shipping.')
    expect(taskTitle('delivery', 12)).toBe('Order #0012: the paid delivery does not match the checkout. Check the address and shipping before building.')
    expect(taskTitle('lines', 12)).toBe("Order #0012: the paid amount does not match the checkout's lines.")
    expect(taskTitle('late', 12)).toBe('Order #0012 was paid after its checkout expired. Check it before building.')
    expect(taskTitle('old_session', 12)).toBe('Order #0012 was paid through an old checkout session. Check the amount.')
    expect(unknownCheckoutTitle('pi_3Abc123456789xyz')).toBe('A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …789xyz.')
    // The whole id: it is what the owner looks the code up by in Stripe, and it names no one. "A payment", not "its
    // order": the task is also raised where the payment made no order of its own (a second payment, no checkout)
    expect(codeLeftOnTitle('promo_1UozrXInvented')).toBe('A discount code could not be switched off after a payment used it. Switch it off in Stripe: promotion code promo_1UozrXInvented.')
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

  test('the name is what the customer last gave Stripe, then the row\'s: a name alone is no mismatch', () => {
    const renamed = facts({ shipTo: { name: 'Sam Newname', address: ADDRESS } })
    expect(checkPaid(row(), renamed)).toEqual([])
    const made = orderRecordOf(row(), renamed, [])
    expect(made.customerName).toBe('Sam Newname')
    expect(made.shipTo?.name).toBe('Sam Newname')
    expect(made.shipTo?.phone).toBe('512-555-0100')
    expect(orderRecordOf(row(), facts({ shipTo: { name: '', address: ADDRESS } }), []).customerName).toBe('Pat Invented')
  })

  test('an address in another country is never the row\'s, and is kept as Stripe gave it', () => {
    const abroad = facts({ shipTo: { name: 'x', address: { ...ADDRESS, country: 'CA' as 'US' } } })
    expect(deliveryMatches(row(), abroad)).toBe(false)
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
        sessionId: 'cs_test_current', checkoutId: 'checkout-1', orderId: 'order-1', paymentIntentId: 'pi_invented', currency: 'usd', totalCents: 51_700, subtotalCents: 50_000, linesHash: null, taxCents: 200, amountsReadable: true, discountCents: 0, discounted: false, promotionCodeId: null, takesCodes: false,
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

  test('a paid session whose core cannot be read is unreadable_paid, never an order and never ignored: named by its payment, else its session', () => {
    for (const over of [{ payment_intent: null }, { payment_intent: { id: 'pi_expanded' } }, { amount_total: null }, { amount_total: '51700' }, { amount_total: -1 }, { amount_total: 1.5 }]) {
      const found = checkoutEffectOf(event('checkout.session.completed', session(over)))
      expect(found.kind, JSON.stringify(over)).toBe('unreadable_paid')
    }
    expect(checkoutEffectOf(event('checkout.session.completed', session({ amount_total: null })))).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Payment', id: 'pi_invented' } })
    expect(checkoutEffectOf(event('checkout.session.completed', session({ payment_intent: null })))).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Checkout session', id: 'cs_test_current' } })
    expect(checkoutEffectOf(event('checkout.session.async_payment_succeeded', session({ id: 5, payment_intent: null })))).toEqual({ kind: 'unreadable_paid', reference: null })
    expect(checkoutEffectOf(event('checkout.session.completed', session({ id: '' }))).kind).toBe('unreadable_paid')
    expect(checkoutEffectOf(event('checkout.session.completed', session({ id: 'x'.repeat(256) }))).kind).toBe('unreadable_paid')
  })

  test('a completed session whose payment_status cannot be read is unreadable_paid too, named by its payment, else its session: never ignored (money may have arrived)', () => {
    for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
      for (const status of [undefined, null, 7, {}]) {
        expect(checkoutEffectOf(event(type, session({ payment_status: status }))), `${type} ${JSON.stringify(status)}`).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Payment', id: 'pi_invented' } })
        expect(checkoutEffectOf(event(type, session({ payment_status: status, payment_intent: null })))).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Checkout session', id: 'cs_test_current' } })
      }
      expect(checkoutEffectOf(event(type, session({ payment_status: undefined, id: 5, payment_intent: null })))).toEqual({ kind: 'unreadable_paid', reference: null })
      // a status that reads as something else than paid is no payment, whatever else is unreadable
      expect(checkoutEffectOf(event(type, session({ payment_status: 'unpaid', id: 5 }))).kind).toBe('ignored')
    }
    // an expiry or a failed async payment carries no money: not a payment to name, whatever it holds
    expect(checkoutEffectOf(event('checkout.session.async_payment_failed', session({ payment_status: undefined }))).kind).toBe('ignored')
    expect(checkoutEffectOf(event('checkout.session.expired', session({ payment_status: undefined }))).kind).toBe('ignored')
  })

  test('a session that is unpaid and not readable is ignored', () => {
    expect(checkoutEffectOf(event('checkout.session.completed', session({ id: '', payment_status: 'unpaid' }))).kind).toBe('ignored')
  })

  test('a completed session paid for nothing (no_payment_required), or with a status this code does not know, is unreadable_paid (a task), never ignored', () => {
    for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
      for (const status of ['no_payment_required', 'a_word_from_a_later_version']) {
        // A $0 checkout has no payment intent: the task names the session
        expect(checkoutEffectOf(event(type, session({ payment_status: status, payment_intent: null, amount_total: 0 }))), `${type} ${status}`).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Checkout session', id: 'cs_test_current' } })
        expect(checkoutEffectOf(event(type, session({ payment_status: status })))).toEqual({ kind: 'unreadable_paid', reference: { kind: 'Payment', id: 'pi_invented' } })
        // and when the session's own id cannot be read either: the event
        expect(checkoutEffectOf(event(type, session({ payment_status: status, id: 5, payment_intent: null })))).toEqual({ kind: 'unreadable_paid', reference: null })
      }
    }
    // an expiry or a failed bank payment of such a session carries nothing to tell the owner
    expect(checkoutEffectOf(event('checkout.session.expired', session({ payment_status: 'no_payment_required' }))).kind).toBe('expired')
    expect(checkoutEffectOf(event('checkout.session.async_payment_failed', session({ payment_status: 'no_payment_required' }))).kind).toBe('not_paid')
  })

  describe('a part that cannot be read is absent to the checks, which fail closed: the order is still made', () => {
    const paid = (over: Record<string, unknown>) => {
      const found = checkoutEffectOf(event('checkout.session.completed', session(over)))
      if (found.kind !== 'paid') throw new Error(`not paid: ${found.kind}`)
      return found.facts
    }
    const flagsOf = (over: Record<string, unknown>, r: PaidRow = row({ contact: { name: null, email: null, phone: null } })) => checkPaid(r, paid(over))
    // The session's own numbers add up for the standard offer: total 51500, subtotal 50000, shipping 1500, no tax
    const clean = { amount_total: 51_500, total_details: { amount_tax: 0, amount_shipping: 1500 }, customer_details: { email: 'buyer.invented@example.com' } }

    test('the baseline: nothing flagged', () => {
      expect(flagsOf(clean)).toEqual([])
    })

    test('total_details: malformed, or with no tax amount, or absent: the amount flag', () => {
      for (const bad of ['text', { amount_tax: 'a lot' }, { amount_tax: -5 }, {}, null]) {
        const facts = paid({ ...clean, total_details: bad })
        expect(facts.amountsReadable).toBe(false)
        expect(checkPaid(row(), { ...facts, email: 'x@example.com' })).toEqual(['amount'])
      }
      expect(paid({ ...clean, total_details: { amount_tax: 0, amount_shipping: 'x' } }).amountsReadable).toBe(true)
    })

    test('metadata.lines_hash: read when it is a hash; anything else is none, so the lines are judged by the subtotal alone', () => {
      const hash = linesHash(OAK)
      expect(paid({ ...clean, metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: hash } }).linesHash).toBe(hash)
      expect(flagsOf({ ...clean, metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: linesHash(WALNUT) } })).toEqual(['other_lines'])
      for (const none of [undefined, '', 'abc', 5, null]) {
        expect(paid({ ...clean, metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: none } }).linesHash).toBeNull()
        expect(flagsOf({ ...clean, metadata: { order_id: 'order-1', checkout_id: 'checkout-1', lines_hash: none } })).toEqual([])
      }
    })

    test('amount_subtotal: malformed or absent: the lines flag', () => {
      for (const bad of ['50000', -1, 1.5, null, undefined]) expect(flagsOf({ ...clean, amount_subtotal: bad })).toEqual(['lines'])
    })

    test('shipping_cost: malformed: the delivery flag (and the amount, which has no offer to compare with)', () => {
      for (const bad of ['text', { amount_subtotal: 'x' }, { shipping_rate: 5 }, { shipping_rate: { id: '' } }]) expect(flagsOf({ ...clean, shipping_cost: bad })).toEqual(['amount', 'delivery'])
    })

    test('collected_information: malformed: the delivery flag, and the order is made from the row\'s address', () => {
      for (const bad of ['text', { shipping_details: 'x' }, { shipping_details: { address: { line1: 5 } } }]) {
        const found = paid({ ...clean, collected_information: bad })
        expect(found.shipTo).toBeNull()
        expect(checkPaid(row(), found)).toContain('delivery')
      }
    })

    test('customer_details: malformed or with no valid email: no email on the order, and one more task, unless the row has a valid one', () => {
      for (const bad of ['text', { email: 5 }, { email: 'nobody' }, null]) {
        expect(paid({ ...clean, customer_details: bad }).email).toBe('')
        expect(flagsOf({ ...clean, customer_details: bad })).toEqual(['no_email'])
        expect(flagsOf({ ...clean, customer_details: bad }, row())).toEqual([])
      }
      expect(taskTitle('no_email', 12)).toBe('Order #0012 has no email address. The confirmation was not queued.')
    })

    test('currency and metadata.order_id that cannot be read: absent (the amount flag for a currency)', () => {
      expect(flagsOf({ ...clean, currency: 5 })).toEqual(['amount'])
      expect(paid({ ...clean, metadata: { checkout_id: 'checkout-1', order_id: 5 } }).orderId).toBeNull()
    })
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

// Discount codes: a cart's session takes a promotion code on the page, a link's never. The discount is always
// Stripe's own figure (`total_details.amount_discount`), never the browser's and never a sum of ours.
describe('a discount', () => {
  /** A cart paid with 10% off its lines: 50,000 of lines, 5,000 off, 1,500 of shipping. */
  const off = (over: Partial<PaidFacts> = {}) => facts({ totalCents: 46_500, discountCents: 5_000, discounted: true, promotionCodeId: 'promo_invented1', ...over })
  const linkRow = (over: Partial<PaidRow> = {}) => row({ kind: 'link', ...over })

  describe('the pre-tax check: what was paid before tax is the subtotal, less Stripe\'s discount, plus the delivery offer', () => {
    test('a cart with 10% off its lines matches; nothing comes off the shipping', () => {
      expect(amountMatches(row(), off())).toBe(true)
      expect(checkPaid(row(), off())).toEqual([])
      // The same with tax on what is left
      expect(amountMatches(row(), off({ totalCents: 46_500 + 3_720, taxCents: 3_720 }))).toBe(true)
      // A pickup: no shipping
      expect(amountMatches(pickupRow(), pickupFacts({ totalCents: 45_000, discountCents: 5_000, discounted: true }))).toBe(true)
    })

    test('one cent either way does not match: the discount Stripe names is the one that was taken', () => {
      expect(amountMatches(row(), off({ totalCents: 46_501 }))).toBe(false)
      expect(amountMatches(row(), off({ totalCents: 46_499 }))).toBe(false)
      // A total lowered with no discount named is not a discount
      expect(amountMatches(row(), facts({ totalCents: 46_500 }))).toBe(false)
      // A discount named and the full total taken
      expect(amountMatches(row(), off({ totalCents: 51_500 }))).toBe(false)
    })

    test('a discount of the whole subtotal matches, and one above it never does (it would have come off the shipping)', () => {
      expect(amountMatches(row(), off({ totalCents: 1_500, discountCents: 50_000 }))).toBe(true)
      expect(amountMatches(row(), off({ totalCents: 1_000, discountCents: 50_500 }))).toBe(false)
      expect(checkPaid(row(), off({ totalCents: 1_000, discountCents: 50_500 }))).toEqual(['amount'])
    })

    test('with a discount the session\'s subtotal must be ours: a discount worked out on other lines is not this checkout\'s', () => {
      // 10% of 60,000, taken off 50,000 of lines: the sum alone would pass
      expect(amountMatches(row(), off({ subtotalCents: 60_000, discountCents: 6_000, totalCents: 45_500 }))).toBe(false)
      expect(amountMatches(row(), off({ subtotalCents: null }))).toBe(false)
      expect(checkPaid(row(), off({ subtotalCents: 60_000, discountCents: 6_000, totalCents: 45_500 }))).toEqual(['amount', 'lines'])
    })

    test('without a discount the check is exactly what it was: the subtotal is the lines check\'s to make, not this one\'s', () => {
      expect(amountMatches(row(), facts({ subtotalCents: 60_000 }))).toBe(true)
      expect(checkPaid(row(), facts({ subtotalCents: 60_000 }))).toEqual(['lines'])
    })

    test('a code that took nothing off a cart is no mismatch', () => {
      expect(checkPaid(row(), facts({ discounted: true, promotionCodeId: 'promo_invented1' }))).toEqual([])
    })

    test('the discount never makes the delivery or the lines differ: only the amount is asked', () => {
      expect(deliveryMatches(row(), off())).toBe(true)
      expect(linesMatch(row(), off())).toBe(true)
      expect(shippingAmountMatches(row(), off())).toBe(true)
    })
  })

  describe('a link takes no code', () => {
    test('any discount on a link\'s paid session is an amount mismatch, though the sum adds up: a task, and the order says paid_differs', () => {
      expect(amountMatches(linkRow(), off())).toBe(false)
      expect(checkPaid(linkRow(), off())).toEqual(['amount'])
      expect(differs(checkPaid(linkRow(), off()))).toBe(true)
      expect(amountMatches(linkRow({ delivery: 'pickup', shipTo: null, offers: null }), pickupFacts({ totalCents: 45_000, discountCents: 5_000, discounted: true }))).toBe(false)
    })

    test('a code that took nothing off, or a discount with no code named, the same', () => {
      expect(checkPaid(linkRow(), facts({ discounted: true, promotionCodeId: 'promo_invented1' }))).toEqual(['amount'])
      expect(checkPaid(linkRow(), off({ promotionCodeId: null }))).toEqual(['amount'])
    })

    test('a link paid with no discount is as it was', () => {
      expect(checkPaid(linkRow(), facts())).toEqual([])
    })
  })

  describe('the order made', () => {
    test('the discount is Stripe\'s figure; the code is its text when admin made it (handed in, read before the batch), else the promotion code\'s id', () => {
      expect(orderRecordOf(row(), off(), [])).toMatchObject({ discountCents: 5_000, discountCode: 'promo_invented1', shippingCents: 1_500, taxCents: 0 })
      expect(orderRecordOf(row(), off(), [], '', 'INVENTED10-AAAAAA').discountCode).toBe('INVENTED10-AAAAAA')
      for (const none of [null, '', '   ']) expect(orderRecordOf(row(), off(), [], '', none).discountCode).toBe('promo_invented1')
    })

    test('no discount: 0 and no code, whatever text is handed in', () => {
      expect(orderRecordOf(row(), facts(), [])).toMatchObject({ discountCents: 0, discountCode: null })
      expect(orderRecordOf(row(), facts(), [], '', 'INVENTED10-AAAAAA').discountCode).toBeNull()
    })

    test('a link\'s order that was discounted all the same holds what Stripe took off: the order then adds up to the money, and the task says to look', () => {
      expect(orderRecordOf(linkRow(), off(), ['amount'])).toMatchObject({ discountCents: 5_000, discountCode: 'promo_invented1' })
    })
  })

  describe('reading the event', () => {
    const session = (over: Record<string, unknown> = {}) => ({
      id: 'cs_test_current', mode: 'payment', payment_status: 'paid', currency: 'usd', metadata: { checkout_id: 'checkout-1', order_id: 'order-1' },
      payment_intent: 'pi_invented', amount_total: 46_500, amount_subtotal: 50_000,
      total_details: { amount_discount: 5_000, amount_tax: 0, amount_shipping: 1500 },
      discounts: [{ coupon: 'invented-welcome-10', promotion_code: 'promo_invented1' }],
      shipping_cost: { amount_subtotal: 1500, amount_tax: 0, amount_total: 1500, shipping_rate: 'shr_standard' },
      customer_details: { email: 'buyer.invented@example.com' },
      collected_information: { shipping_details: { name: 'Pat Invented', address: ADDRESS } },
      ...over,
    })
    const read = (over: Record<string, unknown> = {}) => {
      const found = checkoutEffectOf({ id: 'evt_1', type: 'checkout.session.completed', created: 1_800_000_000, livemode: false, data: { object: session(over) } })
      if (found.kind !== 'paid') throw new Error(`not paid: ${found.kind}`)
      return found.facts
    }

    test('whether the session was made to take codes (a cart\'s is, a link\'s never): `allow_promotion_codes` exactly true', () => {
      expect(read({ allow_promotion_codes: true }).takesCodes).toBe(true)
      for (const not of [null, false, undefined, 'true', 1]) expect(read({ allow_promotion_codes: not }).takesCodes).toBe(false)
    })

    test('Stripe\'s discount and the promotion code\'s id; the subtotal is before the discount and the total after it', () => {
      expect(read()).toMatchObject({ discountCents: 5_000, discounted: true, promotionCodeId: 'promo_invented1', subtotalCents: 50_000, totalCents: 46_500, shippingCents: 1500 })
      expect(checkPaid(row(), read())).toEqual([])
    })

    test('the promotion code as an id or as an object (an expanded one): the same', () => {
      expect(read({ discounts: [{ coupon: { id: 'invented-welcome-10' }, promotion_code: { id: 'promo_invented1', code: 'INVENTED10-AAAAAA', active: true } }] }).promotionCodeId).toBe('promo_invented1')
    })

    test('a discount with no promotion code (a coupon alone), or one that cannot be read: the discount is still Stripe\'s, with no code', () => {
      for (const discounts of [[{ coupon: 'invented-welcome-10', promotion_code: null }], [{ coupon: 'invented-welcome-10' }], [{ promotion_code: 7 }], [{ promotion_code: '' }], [{ promotion_code: {} }], ['text'], [null], 'text', null, undefined]) {
        expect(read({ discounts }), JSON.stringify(discounts)).toMatchObject({ discountCents: 5_000, discounted: true, promotionCodeId: null })
      }
    })

    test('the first promotion code that can be read is the one kept', () => {
      expect(read({ discounts: [{ coupon: 'c', promotion_code: null }, { coupon: 'c', promotion_code: 'promo_second' }] }).promotionCodeId).toBe('promo_second')
    })

    test('no discount: 0, not discounted, no code; discounts empty or absent, amount_discount 0 or absent', () => {
      for (const over of [{ discounts: [] }, { discounts: null }, { discounts: undefined }]) {
        for (const amount of [0, null, undefined]) {
          const facts = read({ ...over, amount_total: 51_500, total_details: { amount_discount: amount, amount_tax: 0, amount_shipping: 1500 } })
          expect(facts).toMatchObject({ discountCents: 0, discounted: false, promotionCodeId: null, amountsReadable: true })
          expect(checkPaid(row(), facts)).toEqual([])
        }
      }
    })

    test('a discount entry with nothing taken off is still a discount (a link\'s check asks)', () => {
      expect(read({ amount_total: 51_500, total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 1500 } })).toMatchObject({ discountCents: 0, discounted: true, promotionCodeId: 'promo_invented1' })
    })

    test('a discount amount that cannot be read is taken as 0, and the lowered total then fails the amount check: closed', () => {
      for (const amount of ['a lot', -5, 12.5]) {
        const facts = read({ total_details: { amount_discount: amount, amount_tax: 0, amount_shipping: 1500 } })
        expect(facts).toMatchObject({ discountCents: 0, discounted: true, amountsReadable: true })
        expect(checkPaid(row(), facts)).toEqual(['amount'])
      }
    })

    test('the discount as money with no discounts list is still a discount', () => {
      expect(read({ discounts: null })).toMatchObject({ discountCents: 5_000, discounted: true })
      expect(checkPaid(row({ kind: 'link' }), read({ discounts: null }))).toEqual(['amount'])
    })
  })
})
