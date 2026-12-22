import {
  REFUND_ALL_DONE, REFUND_KEYS, REFUND_NO_AMOUNT, REFUND_NOT_STRIPE, REFUND_REFUSED, REFUND_UNDONE, refundAmountProblem, refundButton, refundKey, refundLeft,
  refundLeftLine, refundProblem, refundRefusalOf, refundSentLine, refundTitle, type RefundOrder,
} from './refund'
import { LINK_CLEARING } from './rules'

/** An order Stripe paid $50.00 for, nothing refunded. */
const paid: RefundOrder = { paidDay: '2026-12-20', paidVia: 'stripe', paymentPendingAt: null, stripePaidCents: 5000, refundedCents: null }

describe('which orders get Refund, and what is left', () => {
  test('paid by Stripe with money still held: all of it, or what a part refund left', () => {
    expect(refundLeft(paid)).toBe(5000)
    expect(refundLeft({ ...paid, refundedCents: 0 })).toBe(5000)
    expect(refundLeft({ ...paid, refundedCents: 1250 })).toBe(3750)
    expect(refundProblem(paid)).toBeNull()
  })

  test('refunded in full, or past it: none, and the action says so', () => {
    expect(refundLeft({ ...paid, refundedCents: 5000 })).toBeNull()
    expect(refundLeft({ ...paid, refundedCents: 6000 })).toBeNull()
    expect(refundProblem({ ...paid, refundedCents: 5000 })).toBe(REFUND_ALL_DONE)
  })

  test('paid by hand: never, even when Stripe also took money for it (a stray payment is refunded in Stripe)', () => {
    for (const paidVia of ['cash', 'transfer', 'shopify', 'other'] as const) {
      expect(refundLeft({ ...paid, paidVia, stripePaidCents: null })).toBeNull()
      expect(refundLeft({ ...paid, paidVia })).toBeNull()
      expect(refundProblem({ ...paid, paidVia })).toBe(REFUND_NOT_STRIPE)
    }
  })

  test('not paid, or Stripe took nothing: never', () => {
    expect(refundLeft({ ...paid, paidDay: null, paidVia: null })).toBeNull()
    expect(refundLeft({ ...paid, stripePaidCents: null })).toBeNull()
    expect(refundProblem({ ...paid, paidDay: null, paidVia: null, stripePaidCents: null })).toBe(REFUND_NOT_STRIPE)
    expect(refundProblem({ ...paid, stripePaidCents: null })).toBe(REFUND_NOT_STRIPE)
  })

  test('a bank payment still clearing: never (the stored payment is the one on its way)', () => {
    const clearing = { ...paid, paidDay: null, paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-20T10:00:00Z') }
    expect(refundLeft(clearing)).toBeNull()
    expect(refundProblem(clearing)).toBe(LINK_CLEARING)
    expect(refundLeft({ ...paid, paymentPendingAt: new Date('2026-12-20T10:00:00Z') })).toBeNull()
    expect(refundProblem({ ...paid, paymentPendingAt: new Date('2026-12-20T10:00:00Z') })).toBe(LINK_CLEARING)
  })
})

describe('the amount typed', () => {
  test('from one cent to all that is left is fine', () => {
    expect(refundAmountProblem(5000, 5000)).toBeNull()
    expect(refundAmountProblem(5000, 1)).toBeNull()
    expect(refundAmountProblem(110, 110)).toBeNull()
  })

  test('nothing, zero, less than zero, or part of a cent: an amount is asked for', () => {
    for (const amount of [null, 0, -1, -5000, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) expect([amount, refundAmountProblem(5000, amount)]).toEqual([amount, REFUND_NO_AMOUNT])
  })

  test('more than is left is refused with what is left', () => {
    expect(refundAmountProblem(5000, 5001)).toBe('Only $50.00 is left to refund.')
    expect(refundAmountProblem(110, 1000)).toBe('Only $1.10 is left to refund.')
  })
})

describe('the key that makes a double press one refund', () => {
  const of = { paymentIntentId: 'pi_test_abc', refundedCents: 0, amountCents: 110 }

  test('the same payment, the same amount refunded so far and the same amount asked give the same key', () => {
    expect(refundKey(of)).toBe(refundKey({ ...of }))
    expect(refundKey(of)).toBe('admin-refund:pi_test_abc:0:110:0')
  })

  test('a later part refund has a key of its own: what was refunded so far has moved', () => {
    expect(refundKey({ ...of, refundedCents: 110 })).not.toBe(refundKey(of))
  })

  test('another amount, another payment or the next try after a refusal Stripe repeats each have their own', () => {
    const keys = [refundKey(of), refundKey({ ...of, amountCents: 111 }), refundKey({ ...of, paymentIntentId: 'pi_test_abd' }), refundKey(of, 1), refundKey(of, 2)]
    expect(new Set(keys).size).toBe(keys.length)
    expect(REFUND_KEYS).toBeGreaterThanOrEqual(2)
    // Stripe takes a key of up to 255 characters
    expect(refundKey({ paymentIntentId: `pi_${'a'.repeat(200)}`, refundedCents: 99_999_999, amountCents: 99_999_999 }, REFUND_KEYS).length).toBeLessThanOrEqual(255)
  })
})

describe('what Stripe refused, read from the fields the SDK error carries (never its message)', () => {
  const invalid = (over: object) => Object.assign(new Error('a message that may quote what was sent'), { type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', statusCode: 400, ...over })

  test.each([
    ['charge_already_refunded', 'already_refunded'],
    ['charge_disputed', 'disputed'],
    ['refund_disputed_payment', 'disputed'],
    ['balance_insufficient', 'balance'],
    ['insufficient_funds', 'balance'],
    ['amount_too_large', 'too_much'],
    ['charge_not_refundable', 'not_refundable'],
    ['resource_missing', 'no_payment'],
  ] as const)('code %s is %s', (code, kind) => {
    expect(refundRefusalOf(invalid({ code }))).toBe(kind)
  })

  test('an amount refused with no code is more than is left; any other 400 is a plain refusal', () => {
    expect(refundRefusalOf(invalid({ param: 'amount' }))).toBe('too_much')
    expect(refundRefusalOf(invalid({}))).toBe('other')
    expect(refundRefusalOf(invalid({ code: 'something_new' }))).toBe('other')
    expect(refundRefusalOf(invalid({ statusCode: 404 }))).toBe('no_payment')
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeCardError', statusCode: 402 }))).toBe('other')
  })

  test('a key without the permission, a key Stripe does not accept, and a refund already on its way', () => {
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripePermissionError', statusCode: 403 }))).toBe('permission')
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeAuthenticationError', statusCode: 401 }))).toBe('key')
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeAPIError', statusCode: 409 }))).toBe('busy')
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeIdempotencyError', rawType: 'idempotency_error', statusCode: 400 }))).toBe('busy')
  })

  test('no answer, a failure of Stripe, too many requests, or an error that is not Stripe\'s: not a refusal (nobody knows)', () => {
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeAPIError', statusCode: 500 }))).toBeNull()
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeConnectionError' }))).toBeNull()
    expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeRateLimitError', statusCode: 429 }))).toBeNull()
    expect(refundRefusalOf(new Error('x'))).toBeNull()
    expect(refundRefusalOf('x')).toBeNull()
  })

  test('every refusal has plain words: short sentences, no dash, no code', () => {
    for (const words of Object.values(REFUND_REFUSED)) {
      expect(words).toMatch(/^[A-Z].*\.$/)
      expect(words).not.toMatch(/[—–_]/)
    }
    expect(REFUND_REFUSED.permission).toBe('The Stripe key is not allowed to refund. It needs the Refunds: Write permission.')
  })
})

test('the dialog\'s words: the amount in the title and on the button, with cents always', () => {
  expect(refundTitle(21, 110)).toBe('Refund $1.10 on order #0021?')
  expect(refundTitle(21, 120_000)).toBe('Refund $1,200.00 on order #0021?')
  expect(refundTitle(21, null)).toBe('Refund order #0021?')
  expect(refundButton(110)).toBe('Refund $1.10')
  expect(refundButton(null)).toBe('Refund')
  expect(REFUND_UNDONE).toBe('It goes back to the way the customer paid. This cannot be undone.')
  expect(refundLeftLine(5000, 0)).toBe('Stripe took $50.00. All of it can be refunded.')
  expect(refundLeftLine(5000, 1250)).toBe('Stripe took $50.00. $12.50 is refunded, $37.50 is left.')
  expect(refundSentLine(110)).toBe('Refund of $1.10 sent. It shows here once Stripe confirms it.')
})
