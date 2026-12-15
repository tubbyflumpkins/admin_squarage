import { effectOf, type Effect } from './events'
import type { StripeEvent } from './stripe'

// Every event the webhook acts on, as Stripe sends it at API 2026-11-18.endive (the fields named in events.ts,
// checked against the installed SDK's types). Invented ids and an invented customer: nothing here is real.

const CREATED = 1_765_000_000
const ORDER = 'e2e-invented-order-id'

const event = (type: string, object: unknown, over: Partial<StripeEvent> = {}): StripeEvent => ({
  id: 'evt_unit_000001',
  type,
  created: CREATED,
  livemode: false,
  data: { object },
  ...over,
})

const ADDRESS = { line1: '1 Invented Way', line2: 'Unit 2', city: 'Testville', state: 'NY', postal_code: '10001', country: 'US' }

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_unitInvented',
  object: 'checkout.session',
  mode: 'payment',
  status: 'complete',
  payment_status: 'paid',
  client_reference_id: ORDER,
  payment_intent: 'pi_unitInvented',
  amount_total: 105_000,
  total_details: { amount_discount: 0, amount_shipping: 5_000, amount_tax: 0 },
  automatic_tax: { enabled: false, status: null, liability: null, provider: null },
  customer_details: { email: 'invented@example.com', address: null, name: 'Invented Person' },
  collected_information: { shipping_details: { name: 'Invented Person', address: ADDRESS }, business_name: null, individual_name: null },
  ...over,
})

const paid = (over: Record<string, unknown> = {}): Effect => ({
  kind: 'pay',
  paid: {
    sessionId: 'cs_test_unitInvented',
    paymentIntentId: 'pi_unitInvented',
    orderId: ORDER,
    amountCents: 105_000,
    taxCents: null,
    email: 'invented@example.com',
    address: '1 Invented Way\nUnit 2\nTestville, NY 10001',
    ...over,
  },
})

describe('checkout.session.completed', () => {
  test('paid: pay, with the amount, the email and the shipping address as one text', () => {
    expect(effectOf(event('checkout.session.completed', session()))).toEqual(paid())
  })

  test('unpaid (a bank payment started): pending, with the session, the payment and the order', () => {
    expect(effectOf(event('checkout.session.completed', session({ payment_status: 'unpaid' })))).toEqual({
      kind: 'pending',
      sessionId: 'cs_test_unitInvented',
      paymentIntentId: 'pi_unitInvented',
      orderId: ORDER,
    })
  })

  test('no payment required, or not a payment session: ignore', () => {
    expect(effectOf(event('checkout.session.completed', session({ payment_status: 'no_payment_required' })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('checkout.session.completed', session({ mode: 'setup' })))).toEqual({ kind: 'ignore' })
  })

  test('with Stripe Tax worked out (enabled and complete), the tax is the session\'s; otherwise none', () => {
    const taxed = session({ automatic_tax: { enabled: true, status: 'complete' }, total_details: { amount_tax: 8_875 } })
    expect(effectOf(event('checkout.session.completed', taxed))).toEqual(paid({ taxCents: 8_875 }))
    const failed = session({ automatic_tax: { enabled: true, status: 'failed' }, total_details: { amount_tax: 0 } })
    expect(effectOf(event('checkout.session.completed', failed))).toEqual(paid())
  })

  test('a pickup has no shipping address; an empty or missing email is empty; a foreign address names its country', () => {
    const pickup = session({ collected_information: { shipping_details: null }, customer_details: { email: null } })
    expect(effectOf(event('checkout.session.completed', pickup))).toEqual(paid({ email: '', address: '' }))
    const none = session({ collected_information: null, customer_details: null })
    expect(effectOf(event('checkout.session.completed', none))).toEqual(paid({ email: '', address: '' }))
    const abroad = session({ collected_information: { shipping_details: { address: { ...ADDRESS, line2: null, state: null, country: 'CA' } } } })
    expect(effectOf(event('checkout.session.completed', abroad))).toEqual(paid({ address: '1 Invented Way\nTestville 10001\nCA' }))
  })

  test('an email that is not one, or too long, is left out; an address too long is left out', () => {
    expect(effectOf(event('checkout.session.completed', session({ customer_details: { email: 'not an email' } })))).toEqual(paid({ email: '' }))
    expect(effectOf(event('checkout.session.completed', session({ customer_details: { email: `${'a'.repeat(320)}@example.com` } })))).toEqual(paid({ email: '' }))
    const long = session({ collected_information: { shipping_details: { address: { ...ADDRESS, line1: 'x'.repeat(2_001) } } } })
    expect(effectOf(event('checkout.session.completed', long))).toEqual(paid({ address: '' }))
  })

  test('no order named (client_reference_id null): still a payment, for no order', () => {
    expect(effectOf(event('checkout.session.completed', session({ client_reference_id: null })))).toEqual(paid({ orderId: null }))
  })

  test('a missing field the handler needs is ignore, never a throw', () => {
    const missing = [
      session({ id: undefined }),
      session({ payment_status: undefined }),
      session({ amount_total: null }),
      session({ payment_intent: null }),
      session({ payment_intent: { id: 'pi_expanded' } }),
      session({ amount_total: -1 }),
      session({ amount_total: 1.5 }),
      session({ client_reference_id: 42 }),
      session({ total_details: null, automatic_tax: { enabled: true, status: 'complete' } }),
      null,
      'a string',
      [],
    ]
    for (const object of missing) expect(effectOf(event('checkout.session.completed', object))).toEqual({ kind: 'ignore' })
  })
})

describe('the later checkout events', () => {
  test('async_payment_succeeded: pay, as a paid completed session', () => {
    expect(effectOf(event('checkout.session.async_payment_succeeded', session()))).toEqual(paid())
  })

  test('async_payment_failed: fail, with the session, the payment and the order', () => {
    expect(effectOf(event('checkout.session.async_payment_failed', session({ payment_status: 'unpaid' })))).toEqual({
      kind: 'fail',
      sessionId: 'cs_test_unitInvented',
      paymentIntentId: 'pi_unitInvented',
      orderId: ORDER,
    })
  })

  test('expired: the session and the order, with no payment needed', () => {
    expect(effectOf(event('checkout.session.expired', session({ status: 'expired', payment_status: 'unpaid', payment_intent: null })))).toEqual({
      kind: 'expired',
      sessionId: 'cs_test_unitInvented',
      orderId: ORDER,
    })
  })

  test('with no order named, or a missing id, they are ignore', () => {
    expect(effectOf(event('checkout.session.async_payment_failed', session({ client_reference_id: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('checkout.session.expired', session({ client_reference_id: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('checkout.session.async_payment_failed', session({ payment_intent: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('checkout.session.expired', session({ id: 7 })))).toEqual({ kind: 'ignore' })
  })
})

describe('charges', () => {
  const charge = (over: Record<string, unknown> = {}) => ({ id: 'ch_unitInvented', object: 'charge', amount: 105_000, amount_refunded: 5_000, refunded: false, payment_intent: 'pi_unitInvented', ...over })

  test('charge.refunded: refund, with the charge\'s total refunded so far', () => {
    expect(effectOf(event('charge.refunded', charge()))).toEqual({ kind: 'refund', chargeId: 'ch_unitInvented', paymentIntentId: 'pi_unitInvented', refundedCents: 5_000 })
  })

  test('charge.dispute.created: dispute, with the payment', () => {
    const dispute = { id: 'du_unitInvented', object: 'dispute', amount: 105_000, charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', status: 'needs_response' }
    expect(effectOf(event('charge.dispute.created', dispute))).toEqual({ kind: 'dispute', disputeId: 'du_unitInvented', paymentIntentId: 'pi_unitInvented' })
  })

  test('with no payment intent, or a missing amount, they are ignore', () => {
    expect(effectOf(event('charge.refunded', charge({ payment_intent: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('charge.refunded', charge({ amount_refunded: undefined })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('charge.dispute.created', { id: 'du_unitInvented', payment_intent: null }))).toEqual({ kind: 'ignore' })
  })
})

test('anything else is ignore', () => {
  for (const type of ['payment_intent.succeeded', 'charge.dispute.closed', 'refund.created', 'checkout.session.unknown', '']) {
    expect(effectOf(event(type, session()))).toEqual({ kind: 'ignore' })
  }
})
