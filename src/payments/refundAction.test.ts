// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { revalidatePath } from 'next/cache'
import { AccessError, requireSectionForAction } from '@/auth/access'
import { E2E_STRIPE_KEY } from '../../scripts/e2eEnv'
import { startFakeStripe, type FakeCall, type FakeRefund } from '../../scripts/fakeStripe'
import { refundOrder } from './actions'
import { refundRead } from './queries'
import { REFUND_ALL_DONE, REFUND_FAILED_BEFORE, REFUND_NO_AMOUNT, REFUND_NO_ANSWER, REFUND_NOT_STRIPE, REFUND_REFUSED, refundKey } from './refund'
import { LINK_CLEARING } from './rules'

// The refund action with the real SDK behind it, against the browser tests' fake Stripe on 127.0.0.1 (never
// Stripe). The order is a stand-in read; there is no database, so anything the action tried to write would throw.

vi.mock('@/auth/access', () => {
  class AccessError extends Error {
    constructor(readonly status: 401 | 403) {
      super('refused')
    }
  }
  return { AccessError, requireSectionForAction: vi.fn() }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/db', () => ({ db: null }))
vi.mock('@/orders/queries', () => ({ getOrder: vi.fn() }))
vi.mock('@/settings/queries', () => ({ getStripeSettings: vi.fn(), getBuildOwnerId: vi.fn(), getLeadTimeDays: vi.fn() }))
vi.mock('./linkQueries', () => ({ orderOfLink: vi.fn(), paidLinkRows: vi.fn() }))
vi.mock('./queries', () => ({ storedSessionOf: vi.fn(), payLinkOf: vi.fn(), refundRead: vi.fn() }))
vi.mock('./site', () => ({ requirePayBaseUrl: () => 'https://admin.example.test' }))

const INTENT = 'pi_fakeActionRefund1'
const ORDER = 'order-refund-1'
/** Order #0021, paid $50.00 by Stripe, nothing refunded, as the action reads it. */
const paid = { number: 21, paidDay: '2026-12-20', paidVia: 'stripe', paymentPendingAt: null, stripePaidCents: 5000, refundedCents: null, paymentIntentId: INTENT } as NonNullable<Awaited<ReturnType<typeof refundRead>>>

let server: Server
let base: string
const control = (path: string, body?: unknown) =>
  fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const made = () => control('refunds') as Promise<FakeRefund[]>
const refundCalls = async () => ((await control('requests')) as FakeCall[]).filter((call) => call.path === '/v1/refunds')
let logged: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  server = await startFakeStripe(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(async () => {
  await control('reset', {})
  await control('payment', { intent: INTENT, amount: 5000, orderId: ORDER })
  vi.stubEnv('STRIPE_SECRET_KEY', E2E_STRIPE_KEY)
  vi.stubEnv('STRIPE_API_BASE', base)
  vi.mocked(refundRead).mockReset().mockResolvedValue(paid)
  vi.mocked(requireSectionForAction).mockReset()
  vi.mocked(revalidatePath).mockReset()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  logged.mockRestore()
})

describe('a refund sent', () => {
  test('all that is left: one refund at Stripe, by the stored payment, for the order, under the key; nothing is written here', async () => {
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: true, data: { sentCents: 5000 } })
    expect(requireSectionForAction).toHaveBeenCalledWith('orders')
    expect(refundRead).toHaveBeenCalledWith(ORDER)
    expect(await made()).toEqual([{ id: expect.stringMatching(/^re_fake/), intent: INTENT, amount: 5000, key: refundKey({ paymentIntentId: INTENT, refundedCents: 0, amountCents: 5000 }), orderId: ORDER }])
    // No write and no page read afresh: the webhook's charge.refunded is what records it
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  test.each([
    ['a card', 'card'],
    ['Link (the same call, answered as a card\'s)', 'link'],
    ['a bank debit that cleared (Stripe answers that the refund is on its way, which is sent all the same)', 'us_bank_account'],
  ] as const)('whatever the customer paid with, the whole payment refunds the same way: %s', async (_, method) => {
    await control('payment', { intent: INTENT, amount: 110, orderId: ORDER, method })
    vi.mocked(refundRead).mockResolvedValue({ ...paid, stripePaidCents: 110 })
    expect(await refundOrder({ id: ORDER, amountCents: 110 })).toEqual({ ok: true, data: { sentCents: 110 } })
    expect((await made()).map((one) => one.amount)).toEqual([110])
    // the call names the payment and the amount, never a method
    expect((await refundCalls()).map((call) => Object.fromEntries(call.form))).toEqual([{ payment_intent: INTENT, amount: '110', 'metadata[order_id]': ORDER }])
    expect(logged).not.toHaveBeenCalled()
  })

  test('a part of it: the cents typed, no more', async () => {
    expect(await refundOrder({ id: ORDER, amountCents: 110 })).toEqual({ ok: true, data: { sentCents: 110 } })
    expect((await made()).map((one) => one.amount)).toEqual([110])
  })

  test('pressed twice, or tried again: the same key, so Stripe makes one refund and both are told it was sent', async () => {
    const both = await Promise.all([refundOrder({ id: ORDER, amountCents: 1250 }), refundOrder({ id: ORDER, amountCents: 1250 })])
    expect(both.every((answer) => answer.ok)).toBe(true)
    expect(await refundOrder({ id: ORDER, amountCents: 1250 })).toEqual({ ok: true, data: { sentCents: 1250 } })
    expect((await made()).map((one) => one.amount)).toEqual([1250])
  })

  test('a second part refund, once the first is recorded on the order, is a refund of its own', async () => {
    expect((await refundOrder({ id: ORDER, amountCents: 1250 })).ok).toBe(true)
    // the webhook recorded the first: the order now reads $12.50 refunded
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 1250 })
    expect((await refundOrder({ id: ORDER, amountCents: 1250 })).ok).toBe(true)
    const refunds = await made()
    expect(refunds.map((one) => one.amount)).toEqual([1250, 1250])
    expect(new Set(refunds.map((one) => one.key)).size).toBe(2)
  })
})

describe('the amount is the server\'s to check', () => {
  test('more than the order has left is refused on the field, with what is left, and nothing is sent', async () => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 4000 })
    expect(await refundOrder({ id: ORDER, amountCents: 1001 })).toEqual({ ok: false, message: 'Only $10.00 is left to refund.', fields: { amountCents: 'Only $10.00 is left to refund.' } })
    expect(await refundCalls()).toEqual([])
    // the page showed an amount that is no longer so: it is read afresh
    expect(revalidatePath).toHaveBeenCalled()
  })

  test.each([0, -1, -5000, 10.5])('%s is no amount: refused on the field, nothing sent', async (amountCents) => {
    expect(await refundOrder({ id: ORDER, amountCents })).toMatchObject({ ok: false, fields: { amountCents: REFUND_NO_AMOUNT } })
    expect(await refundCalls()).toEqual([])
  })

  test.each([[undefined], ['5000'], [null], [Number.NaN]])('an amount that is no number (%s) is refused before the order is read', async (amountCents) => {
    expect(await refundOrder({ id: ORDER, amountCents })).toMatchObject({ ok: false, fields: { amountCents: REFUND_NO_AMOUNT } })
    expect(refundRead).not.toHaveBeenCalled()
    expect(await refundCalls()).toEqual([])
  })
})

describe('which orders', () => {
  test.each([
    ['one paid by hand, even with a Stripe payment on it', { paidVia: 'cash' }, REFUND_NOT_STRIPE],
    ['one not paid', { paidDay: null, paidVia: null, stripePaidCents: null, paymentIntentId: null }, REFUND_NOT_STRIPE],
    ['one whose bank payment is still clearing', { paidDay: null, paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-20T10:00:00Z') }, LINK_CLEARING],
    ['one refunded in full', { refundedCents: 5000 }, REFUND_ALL_DONE],
  ] as const)('%s is refused in words, nothing is sent, and the pages are read afresh', async (_, over, words) => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, ...over } as typeof paid)
    expect(await refundOrder({ id: ORDER, amountCents: 100 })).toEqual({ ok: false, message: words })
    expect(await refundCalls()).toEqual([])
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('an order that is gone', async () => {
    vi.mocked(refundRead).mockResolvedValue(null)
    expect(await refundOrder({ id: 'nothing', amountCents: 100 })).toEqual({ ok: false, message: 'That order is gone.' })
    expect(await refundCalls()).toEqual([])
  })

  test('a cancelled order Stripe paid is refunded like any other: the rule reads the money, not the order\'s state', async () => {
    // refundRead does not even read whether it is cancelled
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toMatchObject({ ok: true })
    expect(await made()).toHaveLength(1)
  })
})

describe('Stripe refuses', () => {
  test.each([
    ['disputed', REFUND_REFUSED.disputed],
    ['balance', REFUND_REFUSED.balance],
    ['permission', REFUND_REFUSED.permission],
  ] as const)('%s: told in plain words, no refund made, and only the kind is logged with the order\'s number', async (refund, words) => {
    await control('answer', { refund })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: words })
    expect(await made()).toEqual([])
    const line = logged.mock.calls.map((call: unknown[]) => String(call[0])).join('\n')
    expect(line).toContain('order #21')
    expect(line).toContain('Stripe')
    // never Stripe's own words, and never the payment
    expect(line).not.toContain('The fake Stripe')
    expect(line).not.toContain(INTENT)
  })

  test('Stripe says it is refunded already (the page was behind): told so, and the pages are read afresh', async () => {
    await control('payment', { intent: INTENT, amount: 5000, refunded: 5000, orderId: ORDER })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: REFUND_REFUSED.already_refunded })
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('Stripe has more refunded than the order knows yet (its event is on the way): refused by Stripe on the amount', async () => {
    await control('payment', { intent: INTENT, amount: 5000, refunded: 4000, orderId: ORDER })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: REFUND_REFUSED.too_much })
    expect(await made()).toEqual([])
  })

  test('a payment Stripe does not have', async () => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, paymentIntentId: 'pi_fakeNoSuchPayment' })
    expect(await refundOrder({ id: ORDER, amountCents: 100 })).toEqual({ ok: false, message: REFUND_REFUSED.no_payment })
  })

  test('a refusal that has since been put right can be tried again: Stripe repeats the old answer for the first key, so the next one is used, once', async () => {
    await control('answer', { refund: 'balance' })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: REFUND_REFUSED.balance })
    await control('answer', { refund: 'ok' })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: true, data: { sentCents: 5000 } })
    // and a double press after that is still one refund
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: true, data: { sentCents: 5000 } })
    const of = { paymentIntentId: INTENT, refundedCents: 0, amountCents: 5000 }
    expect((await made()).map((one) => one.key)).toEqual([refundKey(of, 1)])
  })
})

describe('Stripe fails or is not there', () => {
  test('a failure of Stripe: nobody knows, so it says to look before trying again; the same press again is told Stripe repeats itself', async () => {
    await control('answer', { refund: 'error' })
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: REFUND_NO_ANSWER })
    await control('answer', { refund: 'ok' })
    // the failed call may have made the refund, so its key is never passed
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: REFUND_FAILED_BEFORE })
    expect(await made()).toEqual([])
    expect((await refundCalls()).length).toBe(2)
  })

  test('no Stripe key: payments are not connected, and the order is not read', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '')
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: 'Payments are not connected yet.' })
    expect(refundRead).not.toHaveBeenCalled()
  })

  test('someone signed out, or without the orders section, refunds nothing', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(401))
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: 'You are signed out. Sign in again.' })
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
    expect(await refundOrder({ id: ORDER, amountCents: 5000 })).toEqual({ ok: false, message: 'You cannot do that.' })
    expect(refundRead).not.toHaveBeenCalled()
    expect(await refundCalls()).toEqual([])
  })
})

test('no answer of the action ever holds the payment\'s id', async () => {
  const answers = [await refundOrder({ id: ORDER, amountCents: 100 }), await refundOrder({ id: ORDER, amountCents: 999_999 })]
  await control('answer', { refund: 'disputed' })
  answers.push(await refundOrder({ id: ORDER, amountCents: 200 }))
  expect(JSON.stringify(answers)).not.toContain('pi_')
})
