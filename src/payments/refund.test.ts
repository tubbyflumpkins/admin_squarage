import {
  REFUND_ALL_DONE, REFUND_CHANGED, REFUND_CHOICE, REFUND_FAILED, REFUND_GONE, REFUND_KEYS, REFUND_NO_AMOUNT, REFUND_NO_ANSWER, REFUND_NONE, REFUND_REFUSED, REFUND_STRAY_CHOICE,
  REFUND_HELD, REFUND_UNREACHED, REFUND_UNREADABLE, refundAmountProblem, refundButton, refundIsStray, refundKey, refundLeft, refundOffer, refundProblem, refundRefusalOf, refundSentLine, refundStale,
  refundTitle, refundUndone, refundUpTo, type RefundOrder,
} from './refund'
import { LINK_CLEARING } from './rules'

/** An order Stripe paid $50.00 for, nothing refunded. */
const paid: RefundOrder = { paidVia: 'stripe', paymentPendingAt: null, stripePaidCents: 5000, refundedCents: null }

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

  test('a stray payment (Stripe took money on an order paid by hand, or on one not paid: cancelled, or with no items) is refunded too: what Stripe holds', () => {
    for (const paidVia of ['cash', 'transfer', 'shopify', 'other', null] as const) {
      expect(refundProblem({ ...paid, paidVia })).toBeNull()
      expect(refundLeft({ ...paid, paidVia })).toBe(5000)
      expect(refundLeft({ ...paid, paidVia, refundedCents: 1250 })).toBe(3750)
      expect(refundProblem({ ...paid, paidVia, refundedCents: 5000 })).toBe(REFUND_ALL_DONE)
      expect(refundIsStray({ paidVia })).toBe(true)
    }
    expect(refundIsStray({ paidVia: 'stripe' })).toBe(false)
  })

  test('Stripe took nothing: never, however the order was paid', () => {
    for (const paidVia of ['stripe', 'cash', null] as const) {
      expect(refundLeft({ ...paid, paidVia, stripePaidCents: null })).toBeNull()
      expect(refundLeft({ ...paid, paidVia, stripePaidCents: 0 })).toBeNull()
      expect(refundProblem({ ...paid, paidVia, stripePaidCents: null })).toBe(REFUND_NONE)
    }
    expect(REFUND_NONE).toBe('Stripe holds no payment for this order.')
  })

  test('a bank payment still clearing: never (the stored payment is the one on its way)', () => {
    const clearing = { ...paid, paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-20T10:00:00Z') }
    expect(refundLeft(clearing)).toBeNull()
    expect(refundProblem(clearing)).toBe(LINK_CLEARING)
    expect(refundLeft({ ...paid, paymentPendingAt: new Date('2026-12-20T10:00:00Z') })).toBeNull()
    expect(refundProblem({ ...paid, paymentPendingAt: new Date('2026-12-20T10:00:00Z') })).toBe(LINK_CLEARING)
  })
})

test('what a page offers: what is left and whether it is a stray payment\'s; nothing while payments are not connected (the press would only be refused)', () => {
  expect(refundOffer(paid, true)).toEqual({ leftCents: 5000, stray: false })
  expect(refundOffer({ ...paid, paidVia: 'cash', refundedCents: 1000 }, true)).toEqual({ leftCents: 4000, stray: true })
  expect(refundOffer({ ...paid, paidVia: null }, true)).toEqual({ leftCents: 5000, stray: true })
  expect(refundOffer(paid, false)).toBeNull()
  expect(refundOffer({ ...paid, refundedCents: 5000 }, true)).toBeNull()
  expect(refundOffer({ ...paid, stripePaidCents: null }, true)).toBeNull()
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

  describe('held for approval (an agent-tagged key, and Stripe\'s rule for "Refund is created")', () => {
    const MESSAGE = 'There is already an approval request waiting to be reviewed by an administrator for this action.'

    test('the first ask: Stripe\'s code approval_required, wherever the SDK carries it and whatever the status, read before a 403 is taken for a missing permission', () => {
      // as the live key's first press was mislabelled: a 403, which the SDK makes a StripePermissionError
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripePermissionError', rawType: 'invalid_request_error', code: 'approval_required', statusCode: 403 }))).toBe('approval')
      expect(refundRefusalOf(invalid({ code: 'approval_required' }))).toBe('approval')
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeInvalidRequestError', statusCode: 402, raw: { code: 'approval_required' } }))).toBe('approval')
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeUnknownError', rawType: 'approval_required', statusCode: 400 }))).toBe('approval')
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeUnknownError', statusCode: 403, raw: { type: 'approval_required' } }))).toBe('approval')
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripeAPIError', code: 'approval_required', statusCode: 409 }))).toBe('approval')
    })

    test('a second identical ask while one waits: a 400 with no code, known by Stripe\'s words alone', () => {
      expect(refundRefusalOf(Object.assign(new Error(MESSAGE), { type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', statusCode: 400 }))).toBe('approval')
      // only that: a 400 with no code and other words, the same words on another status, or with a code of its own
      expect(refundRefusalOf(Object.assign(new Error('An approval is needed.'), { type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', statusCode: 400 }))).toBe('other')
      expect(refundRefusalOf(Object.assign(new Error(MESSAGE), { type: 'StripeInvalidRequestError', code: 'charge_disputed', statusCode: 400 }))).toBe('disputed')
      expect(refundRefusalOf(Object.assign(new Error(MESSAGE), { type: 'StripeAPIError', statusCode: 500 }))).toBeNull()
    })

    test('a key truly without the permission keeps its own words', () => {
      expect(refundRefusalOf(Object.assign(new Error('The provided key does not have the required permissions'), { type: 'StripePermissionError', rawType: 'invalid_request_error', statusCode: 403 }))).toBe('permission')
      expect(refundRefusalOf(Object.assign(new Error('x'), { type: 'StripePermissionError', code: 'something_else', statusCode: 403 }))).toBe('permission')
    })

    test('its words say where to approve it, and are not an error\'s', () => {
      expect(REFUND_HELD).toBe('Stripe is holding this refund for approval. Approve it in Stripe, under Settings, Approvals. It shows here once Stripe confirms it.')
      expect(REFUND_REFUSED.approval).toBe(REFUND_HELD)
      expect(refundSentLine(110, 'held')).toBe(REFUND_HELD)
      expect(refundStale(REFUND_HELD)).toBe(false)
    })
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
  expect(refundUndone(false)).toBe('It goes back to the way the customer paid. This cannot be undone.')
  expect(refundUpTo(3750)).toBe('Up to $37.50 can be refunded.')
  expect(refundSentLine(110)).toBe('Refund of $1.10 sent. It shows here once Stripe confirms it.')
  expect(REFUND_CHOICE).toBe('Refund...')
  expect(REFUND_UNREADABLE).toBe('That is not an amount.')
})

test('a stray payment\'s words name Stripe\'s payment, so nothing reads as refunding the cash the order was paid with', () => {
  expect(refundTitle(21, 110, true)).toBe('Refund $1.10 of the Stripe payment on order #0021?')
  expect(refundTitle(21, null, true)).toBe('Refund the Stripe payment on order #0021?')
  expect(refundUndone(true)).toBe('It goes back to the way Stripe was paid. The order stays as it is. This cannot be undone.')
  expect(REFUND_STRAY_CHOICE).toBe('Refund Stripe payment...')
})

test('a refund Stripe only repeats (it had it already) is said as that, not as sent again', () => {
  expect(refundSentLine(110, 'already')).toBe('Stripe already has this refund of $1.10. It shows here once Stripe confirms it.')
  expect(refundSentLine(110, 'sent')).toBe(refundSentLine(110))
})

test('the refusals that mean the order is not what the page showed: the dialog closes and the page says them', () => {
  for (const words of [REFUND_CHANGED, REFUND_GONE, REFUND_NONE, REFUND_ALL_DONE, LINK_CLEARING]) expect([words, refundStale(words)]).toEqual([words, true])
  for (const words of [REFUND_REFUSED.disputed, REFUND_REFUSED.already_refunded, REFUND_NO_ANSWER, REFUND_UNREACHED, REFUND_FAILED, 'Only $1.10 is left to refund.', REFUND_NO_AMOUNT]) expect([words, refundStale(words)]).toEqual([words, false])
  expect(REFUND_CHANGED).toBe('This order changed. Look at it again.')
  expect(REFUND_GONE).toBe('That order is gone.')
})

test('a failure that is not Stripe\'s never says "did not save": nothing is saved by a refund', () => {
  expect(REFUND_FAILED).toBe('The refund could not be sent. Try again.')
  expect(REFUND_UNREACHED).toBe('No answer came back. The refund may still have gone through. Look at the order before trying again.')
  for (const words of [REFUND_FAILED, REFUND_UNREACHED, REFUND_NO_ANSWER]) expect(words).not.toMatch(/save/)
})
