import { effectOf, objectIdOf, type Effect } from './events'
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
  currency: 'usd',
  client_reference_id: ORDER,
  metadata: { order_id: ORDER },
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

  test('with no order named they are for no order; with a missing id, ignore', () => {
    expect(effectOf(event('checkout.session.async_payment_failed', session({ client_reference_id: null })))).toEqual({
      kind: 'fail', sessionId: 'cs_test_unitInvented', paymentIntentId: 'pi_unitInvented', orderId: null,
    })
    expect(effectOf(event('checkout.session.expired', session({ client_reference_id: null })))).toEqual({ kind: 'expired', sessionId: 'cs_test_unitInvented', orderId: null })
    expect(effectOf(event('checkout.session.async_payment_failed', session({ payment_intent: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('checkout.session.expired', session({ id: 7 })))).toEqual({ kind: 'ignore' })
  })
})

describe('charges', () => {
  const charge = (over: Record<string, unknown> = {}) => ({ id: 'ch_unitInvented', object: 'charge', currency: 'usd', amount: 105_000, amount_refunded: 5_000, refunded: false, payment_intent: 'pi_unitInvented', ...over })

  test('charge.refunded: refund, with the charge\'s total refunded so far', () => {
    expect(effectOf(event('charge.refunded', charge()))).toEqual({ kind: 'refund', chargeId: 'ch_unitInvented', paymentIntentId: 'pi_unitInvented', refundedCents: 5_000, orderId: null })
  })

  test("charge.refunded names the order its charge carries in metadata.order_id (from the session's payment_intent_data); none or a malformed one names none", () => {
    expect(effectOf(event('charge.refunded', charge({ metadata: { order_id: 'order-unit-1' } })))).toMatchObject({ kind: 'refund', orderId: 'order-unit-1' })
    for (const metadata of [{}, null, { order_id: '' }, { order_id: 7 }, { order_id: 'x'.repeat(256) }]) {
      expect(effectOf(event('charge.refunded', charge({ metadata })))).toMatchObject({ kind: 'refund', orderId: null })
    }
  })

  test("charge.dispute.created names no order: a Dispute's own metadata is not its charge's, and the charge is only an id", () => {
    const dispute = { id: 'du_unitInvented', object: 'dispute', currency: 'usd', charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', metadata: { order_id: 'order-unit-1' } }
    expect(effectOf(event('charge.dispute.created', dispute))).toEqual({ kind: 'dispute', disputeId: 'du_unitInvented', paymentIntentId: 'pi_unitInvented' })
  })

  test('charge.dispute.created: dispute, with the payment', () => {
    const dispute = { id: 'du_unitInvented', object: 'dispute', currency: 'usd', amount: 105_000, charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', status: 'needs_response' }
    expect(effectOf(event('charge.dispute.created', dispute))).toEqual({ kind: 'dispute', disputeId: 'du_unitInvented', paymentIntentId: 'pi_unitInvented' })
  })

  test('with no payment intent, or a missing amount, they are ignore', () => {
    expect(effectOf(event('charge.refunded', charge({ payment_intent: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('charge.refunded', charge({ amount_refunded: undefined })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('charge.dispute.created', { id: 'du_unitInvented', payment_intent: null }))).toEqual({ kind: 'ignore' })
  })
})

describe('charge.dispute.closed', () => {
  const closed = (over: Record<string, unknown> = {}) => ({ id: 'du_unitInvented', object: 'dispute', currency: 'usd', amount: 105_000, charge: 'ch_unitInvented', payment_intent: 'pi_unitInvented', status: 'lost', ...over })

  test('lost, won, and an inquiry closed (warning_closed): dispute_closed, with how it ended and the disputed amount', () => {
    for (const [status, result] of [['lost', 'lost'], ['won', 'won'], ['warning_closed', 'closed']] as const) {
      expect(effectOf(event('charge.dispute.closed', closed({ status })))).toEqual({ kind: 'dispute_closed', disputeId: 'du_unitInvented', paymentIntentId: 'pi_unitInvented', result, amountCents: 105_000 })
    }
  })

  test('an amount that is missing or not whole cents is null, never a refusal: the dispute is still closed', () => {
    for (const amount of [undefined, null, -1, 10.5, '105000']) {
      expect(effectOf(event('charge.dispute.closed', closed({ amount })))).toMatchObject({ kind: 'dispute_closed', result: 'lost', amountCents: null })
    }
  })

  test('a status that closes nothing (or none, or a name from Object.prototype), and no payment intent: ignore; not in USD: unmatched', () => {
    for (const status of ['needs_response', 'under_review', 'warning_needs_response', 'prevented', 'constructor', 'toString', '', undefined, 7]) {
      expect(effectOf(event('charge.dispute.closed', closed({ status }))), String(status)).toEqual({ kind: 'ignore' })
    }
    expect(effectOf(event('charge.dispute.closed', closed({ payment_intent: null })))).toEqual({ kind: 'ignore' })
    expect(effectOf(event('charge.dispute.closed', closed({ currency: 'gbp' })))).toEqual({ kind: 'unmatched' })
  })

  test('its object id is the dispute\'s', () => {
    expect(objectIdOf(event('charge.dispute.closed', closed()))).toBe('du_unitInvented')
  })
})

test('anything else is ignore', () => {
  for (const type of ['payment_intent.succeeded', 'charge.dispute.updated', 'charge.dispute.funds_withdrawn', 'refund.created', 'checkout.session.unknown', '']) {
    expect(effectOf(event(type, session()))).toEqual({ kind: 'ignore' })
  }
})

describe('a session the app did not make names no order', () => {
  // A Dashboard Payment Link takes client_reference_id from its address, but cannot set metadata: every session
  // the app makes carries metadata.order_id (session.ts). Read on Checkout.Session.metadata (Checkout/Sessions.d.ts)
  const types = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired']
  const orderOf = (effect: Effect) => ('paid' in effect ? effect.paid.orderId : 'orderId' in effect ? effect.orderId : 'none')

  test.each([
    ['no metadata', { metadata: null }],
    ['empty metadata', { metadata: {} }],
    ['another order in the metadata', { metadata: { order_id: 'someone-else' } }],
    ['a currency not USD', { currency: 'eur' }],
    ['no currency', { currency: null }],
  ])('%s: the payment is for no order, on every checkout event', (_, over) => {
    for (const type of types) {
      const object = session({ ...over, payment_status: type === 'checkout.session.async_payment_succeeded' || type === 'checkout.session.completed' ? 'paid' : 'unpaid' })
      expect(orderOf(effectOf(event(type, object)))).toBeNull()
    }
    expect(orderOf(effectOf(event('checkout.session.completed', session({ ...over, payment_status: 'unpaid' }))))).toBeNull()
  })

  test('the app\'s own session, metadata and reference agreeing, in USD (any case), names its order', () => {
    expect(orderOf(effectOf(event('checkout.session.completed', session({ currency: 'USD' }))))).toBe(ORDER)
  })
})

test('a charge or a dispute not in USD is for no payment of ours: unmatched', () => {
  const refund = { id: 'ch_unitInvented', currency: 'eur', amount_refunded: 5_000, payment_intent: 'pi_unitInvented' }
  expect(effectOf(event('charge.refunded', refund))).toEqual({ kind: 'unmatched' })
  expect(effectOf(event('charge.dispute.created', { id: 'du_unitInvented', currency: 'gbp', payment_intent: 'pi_unitInvented' }))).toEqual({ kind: 'unmatched' })
})
