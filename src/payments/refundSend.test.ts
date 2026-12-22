import { REFUND_KEYS, refundKey } from './refund'
import { sendRefund } from './refundSend'
import type { RefundAnswer, RefundRequest } from './stripe'

const of = { paymentIntentId: 'pi_test_abc', refundedCents: 0, amountCents: 110, orderId: 'order-1' }
const sent: RefundAnswer = { kind: 'sent', status: 'succeeded', replayed: false }
const refused = (refusal: 'disputed' | 'permission' | 'busy' | 'already_refunded', replayed: boolean): RefundAnswer => ({ kind: 'refused', refusal, why: 'a kind', replayed })

/** A stand-in Stripe that answers each call from a list, and keeps what it was asked. */
function stripe(answers: RefundAnswer[]) {
  const asked: RefundRequest[] = []
  return {
    asked,
    refund: async (request: RefundRequest) => {
      asked.push(request)
      const next = answers[asked.length - 1]
      if (!next) throw new Error('asked more often than the test answers')
      return next
    },
  }
}
const keys = (asked: RefundRequest[]) => asked.map((one) => one.idempotencyKey)

test('one call under the first key, with the payment, the amount and the order: a refund sent is the answer', async () => {
  const fake = stripe([sent])
  expect(await sendRefund(fake, of)).toEqual(sent)
  expect(fake.asked).toEqual([{ paymentIntentId: 'pi_test_abc', amountCents: 110, orderId: 'order-1', idempotencyKey: refundKey(of, 0) }])
})

test('a double press sends the same key twice: Stripe answers the second with the first, and that is the answer', async () => {
  const fake = stripe([{ ...sent, replayed: true }])
  expect(await sendRefund(fake, of)).toEqual({ ...sent, replayed: true })
  expect(keys(fake.asked)).toEqual([refundKey(of, 0)])
})

test('a refusal Stripe gives now is the answer: no other key is tried', async () => {
  const fake = stripe([refused('disputed', false)])
  expect(await sendRefund(fake, of)).toEqual(refused('disputed', false))
  expect(fake.asked).toHaveLength(1)
})

test('a refusal Stripe only repeats made no refund, so the next key is tried: what has since been put right goes through', async () => {
  const fake = stripe([refused('permission', true), sent])
  expect(await sendRefund(fake, of)).toEqual(sent)
  expect(keys(fake.asked)).toEqual([refundKey(of, 0), refundKey(of, 1)])
})

test('each key whose refusal is only repeated is passed, up to the last, whose answer stands whatever it is', async () => {
  const fake = stripe(Array.from({ length: REFUND_KEYS }, () => refused('disputed', true)))
  expect(await sendRefund(fake, of)).toEqual(refused('disputed', true))
  expect(keys(fake.asked)).toEqual(Array.from({ length: REFUND_KEYS }, (_, attempt) => refundKey(of, attempt)))
})

test.each<[string, RefundAnswer]>([
  ['a refund sent, repeated', { ...sent, replayed: true }],
  ['a refund that did not go through, repeated', { kind: 'not_through', replayed: true }],
  ['a failure of Stripe, repeated: the refund may have been made', { kind: 'unknown', why: 'a kind', replayed: true }],
  ['no answer', { kind: 'unknown', why: 'a kind', replayed: false }],
  ['the same refund already on its way', refused('busy', true)],
  ['a refund Stripe holds for approval: it will be made if a reviewer approves it', { kind: 'held', replayed: false }],
  ['a refund Stripe holds for approval, repeated: another key would be a second request for the same money', { kind: 'held', replayed: true }],
])('never past a key that could have made a refund: %s', async (_, answer) => {
  const fake = stripe([answer])
  expect(await sendRefund(fake, of)).toEqual(answer)
  expect(fake.asked).toHaveLength(1)
})
