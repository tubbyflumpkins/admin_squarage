// @vitest-environment node
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { revalidatePath } from 'next/cache'
import { AccessError, requireSectionForAction } from '@/auth/access'
import { E2E_STRIPE_KEY } from '../../scripts/e2eEnv'
import { startFakeStripe, type FakeCall, type FakeRefund } from '../../scripts/fakeStripe'
import { refundOrder } from './actions'
import { refundRead } from './queries'
import { REFUND_ALL_DONE, REFUND_CHANGED, REFUND_FAILED, REFUND_FAILED_BEFORE, REFUND_NO_AMOUNT, REFUND_NO_ANSWER, REFUND_NONE, REFUND_REFUSED, refundKey } from './refund'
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
const paid = { number: 21, paidVia: 'stripe', paymentPendingAt: null, stripePaidCents: 5000, refundedCents: null, paymentIntentId: INTENT } as NonNullable<Awaited<ReturnType<typeof refundRead>>>

let server: Server
let base: string
const control = (path: string, body?: unknown) =>
  fetch(`${base}/__fake/${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const made = () => control('refunds') as Promise<FakeRefund[]>
const refundCalls = async () => ((await control('requests')) as FakeCall[]).filter((call) => call.path === '/v1/refunds')
/** The action, asked as a page asks it: the amount typed, and what that page showed as left to refund ($50.00 unless told). */
const ask = (amountCents: unknown, leftCents: unknown = 5000, id = ORDER) => refundOrder({ id, amountCents, leftCents })
const sent = (sentCents: number, how: 'sent' | 'already' | 'held' = 'sent') => ({ ok: true, data: { sentCents, how } })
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
    expect(await ask(5000)).toEqual(sent(5000))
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
    expect(await ask(110, 110)).toEqual(sent(110))
    expect((await made()).map((one) => one.amount)).toEqual([110])
    // the call names the payment and the amount, never a method
    expect((await refundCalls()).map((call) => Object.fromEntries(call.form))).toEqual([{ payment_intent: INTENT, amount: '110', 'metadata[order_id]': ORDER }])
    expect(logged).not.toHaveBeenCalled()
  })

  test('a part of it: the cents typed, no more', async () => {
    expect(await ask(110)).toEqual(sent(110))
    expect((await made()).map((one) => one.amount)).toEqual([110])
  })

  test('pressed twice, or tried again before the first is recorded: the same key, so Stripe makes one refund; the repeat is told Stripe already has it, not that it was sent again', async () => {
    expect(await ask(1250)).toEqual(sent(1250))
    expect(await ask(1250)).toEqual(sent(1250, 'already'))
    const both = await Promise.all([ask(1250), ask(1250)])
    expect(both).toEqual([sent(1250, 'already'), sent(1250, 'already')])
    expect((await made()).map((one) => one.amount)).toEqual([1250])
  })

  test('a second part refund, asked from a page that shows the first, is a refund of its own', async () => {
    expect(await ask(1250)).toEqual(sent(1250))
    // the webhook recorded the first: the order now reads $12.50 refunded, and so does the page that asks
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 1250 })
    expect(await ask(1250, 3750)).toEqual(sent(1250))
    const refunds = await made()
    expect(refunds.map((one) => one.amount)).toEqual([1250, 1250])
    expect(new Set(refunds.map((one) => one.key)).size).toBe(2)
  })
})

describe('a page that is behind the order refunds nothing (the review\'s I1)', () => {
  test('a part refund asked again after the first was recorded, from a page that still shows nothing refunded: refused, nothing sent, the pages read afresh', async () => {
    expect(await ask(500)).toEqual(sent(500))
    // charge.refunded landed; the page that asks again never saw it (a lost answer, a second tab, a second person)
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 500 })
    vi.mocked(revalidatePath).mockClear()
    expect(await ask(500)).toEqual({ ok: false, message: REFUND_CHANGED })
    expect((await made()).map((one) => one.amount)).toEqual([500])
    expect((await refundCalls()).length).toBe(1)
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('whichever way the page is off, and whatever the amount: more shown than is left, less shown than is left', async () => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 2000 })
    for (const [amount, shown] of [[5000, 5000], [100, 5000], [3000, 3001], [100, 2999], [3000, 0]]) expect([amount, shown, await ask(amount, shown)]).toEqual([amount, shown, { ok: false, message: REFUND_CHANGED }])
    expect(await refundCalls()).toEqual([])
    // from a page that shows what the order holds, the same amounts go through
    expect(await ask(100, 3000)).toEqual(sent(100))
  })

  test('what the page showed is only compared, never used as an amount or sent to Stripe', async () => {
    expect(await ask(700, 5000)).toEqual(sent(700))
    expect((await refundCalls()).map((call) => Object.fromEntries(call.form))).toEqual([{ payment_intent: INTENT, amount: '700', 'metadata[order_id]': ORDER }])
  })

  test.each([[undefined], ['5000'], [null], [Number.NaN], [10.5]])('with no whole number of what the page showed (%s) nothing is read or sent', async (leftCents) => {
    expect((await refundOrder({ id: ORDER, amountCents: 100, leftCents })).ok).toBe(false)
    expect(await refundCalls()).toEqual([])
  })
})

describe('the amount is the server\'s to check', () => {
  test('more than the order has left is refused on the field, with what is left, and nothing is sent', async () => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, refundedCents: 4000 })
    expect(await ask(1001, 1000)).toEqual({ ok: false, message: 'Only $10.00 is left to refund.', fields: { amountCents: 'Only $10.00 is left to refund.' } })
    expect(await refundCalls()).toEqual([])
  })

  test.each([0, -1, -5000, 10.5])('%s is no amount: refused on the field, nothing sent', async (amountCents) => {
    expect(await ask(amountCents)).toMatchObject({ ok: false, fields: { amountCents: REFUND_NO_AMOUNT } })
    expect(await refundCalls()).toEqual([])
  })

  test.each([[undefined], ['5000'], [null], [Number.NaN]])('an amount that is no number (%s) is refused before the order is read', async (amountCents) => {
    expect(await ask(amountCents)).toMatchObject({ ok: false, fields: { amountCents: REFUND_NO_AMOUNT } })
    expect(refundRead).not.toHaveBeenCalled()
    expect(await refundCalls()).toEqual([])
  })
})

describe('which orders', () => {
  test.each([
    ['one paid by hand that Stripe took nothing for', { paidVia: 'cash', stripePaidCents: null, paymentIntentId: null }, REFUND_NONE],
    ['one not paid', { paidVia: null, stripePaidCents: null, paymentIntentId: null }, REFUND_NONE],
    ['one whose bank payment is still clearing', { paidVia: null, stripePaidCents: null, paymentPendingAt: new Date('2026-12-20T10:00:00Z') }, LINK_CLEARING],
    ['one refunded in full', { refundedCents: 5000 }, REFUND_ALL_DONE],
  ] as const)('%s is refused in words, nothing is sent, and the pages are read afresh', async (_, over, words) => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, ...over } as typeof paid)
    expect(await ask(100)).toEqual({ ok: false, message: words })
    expect(await refundCalls()).toEqual([])
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('an order that is gone', async () => {
    vi.mocked(refundRead).mockResolvedValue(null)
    expect(await ask(100, 5000, 'nothing')).toEqual({ ok: false, message: 'That order is gone.' })
    expect(await refundCalls()).toEqual([])
  })

  test('a cancelled order Stripe paid is refunded like any other: the rule reads the money, not the order\'s state', async () => {
    // refundRead does not even read whether it is cancelled
    expect(await ask(5000)).toMatchObject({ ok: true })
    expect(await made()).toHaveLength(1)
  })

  test.each([
    ['an order paid by hand that Stripe also took money for (that customer paid twice)', { paidVia: 'cash' }],
    ['an order not paid that Stripe holds money on (cancelled and never paid, or with no items)', { paidVia: null }],
  ] as const)('a stray payment is refunded by the payment stored on the order: %s', async (_, over) => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, ...over } as typeof paid)
    expect(await ask(5000)).toEqual(sent(5000))
    expect(await made()).toEqual([{ id: expect.stringMatching(/^re_fake/), intent: INTENT, amount: 5000, key: refundKey({ paymentIntentId: INTENT, refundedCents: 0, amountCents: 5000 }), orderId: ORDER }])
  })
})

describe('Stripe refuses', () => {
  test.each([
    ['disputed', REFUND_REFUSED.disputed],
    ['balance', REFUND_REFUSED.balance],
    ['permission', REFUND_REFUSED.permission],
  ] as const)('%s: told in plain words, no refund made, and only the kind is logged with the order\'s number', async (refund, words) => {
    await control('answer', { refund })
    expect(await ask(5000)).toEqual({ ok: false, message: words })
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
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_REFUSED.already_refunded })
    expect(revalidatePath).toHaveBeenCalled()
  })

  test('Stripe has more refunded than the order knows yet (its event is on the way): refused by Stripe on the amount', async () => {
    await control('payment', { intent: INTENT, amount: 5000, refunded: 4000, orderId: ORDER })
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_REFUSED.too_much })
    expect(await made()).toEqual([])
  })

  test('a payment Stripe does not have', async () => {
    vi.mocked(refundRead).mockResolvedValue({ ...paid, paymentIntentId: 'pi_fakeNoSuchPayment' })
    expect(await ask(100)).toEqual({ ok: false, message: REFUND_REFUSED.no_payment })
  })

  test('a refusal that has since been put right can be tried again: Stripe repeats the old answer for the first key, so the next one is used, once', async () => {
    await control('answer', { refund: 'balance' })
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_REFUSED.balance })
    await control('answer', { refund: 'ok' })
    expect(await ask(5000)).toEqual(sent(5000))
    // and a double press after that is still one refund
    expect(await ask(5000)).toEqual(sent(5000, 'already'))
    const of = { paymentIntentId: INTENT, refundedCents: 0, amountCents: 5000 }
    expect((await made()).map((one) => one.key)).toEqual([refundKey(of, 1)])
  })
})

describe('Stripe holds the refund for approval (an agent-tagged key under Stripe\'s approval rule)', () => {
  const waiting = () => control('approvals') as Promise<{ intent: string; amount: number }[]>
  beforeEach(async () => {
    await control('answer', { refund: 'approval' })
  })

  test('it is not refused and not sent: the answer says held, no refund is made, one request waits at Stripe, and nothing is logged as an error', async () => {
    const noted = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await ask(5000)).toEqual(sent(5000, 'held'))
    expect(await made()).toEqual([])
    expect(await waiting()).toEqual([{ intent: INTENT, amount: 5000 }])
    expect(logged).not.toHaveBeenCalled()
    // one line for the log, with the order's number and never the payment
    const line = noted.mock.calls.map((call: unknown[]) => String(call[0])).join('\n')
    expect(line).toContain('order #21')
    expect(line).toContain('approval')
    expect(line).not.toContain(INTENT)
    // nothing changed, so no page is read afresh
    expect(revalidatePath).not.toHaveBeenCalled()
    noted.mockRestore()
  })

  test('pressed again while it waits: the same words, and still one request (Stripe files no second one, and no other key is tried)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await ask(5000)).toEqual(sent(5000, 'held'))
    expect(await ask(5000)).toEqual(sent(5000, 'held'))
    expect(await ask(5000)).toEqual(sent(5000, 'held'))
    expect(await waiting()).toEqual([{ intent: INTENT, amount: 5000 }])
    expect(await made()).toEqual([])
  })

  test('approved in Stripe, the refund is the one first asked for: its key, its order, made once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await ask(1250)
    await ask(1250)
    await control('approve', {})
    expect(await made()).toEqual([{ id: expect.stringMatching(/^re_fake/), intent: INTENT, amount: 1250, key: refundKey({ paymentIntentId: INTENT, refundedCents: 0, amountCents: 1250 }), orderId: ORDER }])
    expect(await waiting()).toEqual([])
  })

  test('denied, nothing was refunded and nothing is: the order is as it was', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await ask(1250)
    await control('approve', { deny: true })
    expect(await made()).toEqual([])
    expect(refundRead).toHaveBeenCalledTimes(1)
  })

  test('a key that truly lacks the permission still says so', async () => {
    await control('answer', { refund: 'permission' })
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_REFUSED.permission })
  })
})

describe('Stripe fails or is not there', () => {
  test('a failure of Stripe: nobody knows, so it says to look before trying again; the same press again is told Stripe repeats itself', async () => {
    await control('answer', { refund: 'error' })
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_NO_ANSWER })
    // the pages are read afresh: the page behind the dialog must show the refund once it is recorded
    expect(revalidatePath).toHaveBeenCalled()
    await control('answer', { refund: 'ok' })
    // the failed call may have made the refund, so its key is never passed
    expect(await ask(5000)).toEqual({ ok: false, message: REFUND_FAILED_BEFORE })
    expect(await made()).toEqual([])
    expect((await refundCalls()).length).toBe(2)
  })

  test('no Stripe key: payments are not connected, and the order is not read', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '')
    expect(await ask(5000)).toEqual({ ok: false, message: 'Payments are not connected yet.' })
    expect(refundRead).not.toHaveBeenCalled()
  })

  test('someone signed out, or without the orders section, refunds nothing', async () => {
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(401))
    expect(await ask(5000)).toEqual({ ok: false, message: 'You are signed out. Sign in again.' })
    vi.mocked(requireSectionForAction).mockRejectedValue(new AccessError(403))
    expect(await ask(5000)).toEqual({ ok: false, message: 'You cannot do that.' })
    expect(refundRead).not.toHaveBeenCalled()
    expect(await refundCalls()).toEqual([])
  })
})

test('a failure that is not Stripe\'s (the order could not be read) says the refund could not be sent, never "That did not save."', async () => {
  vi.mocked(refundRead).mockRejectedValue(new Error('the database is away'))
  expect(await ask(5000)).toEqual({ ok: false, message: REFUND_FAILED })
  expect(await refundCalls()).toEqual([])
})

test('no answer of the action ever holds the payment\'s id', async () => {
  const answers = [await ask(100), await ask(999_999)]
  await control('answer', { refund: 'disputed' })
  answers.push(await ask(200))
  expect(JSON.stringify(answers)).not.toContain('pi_')
})
