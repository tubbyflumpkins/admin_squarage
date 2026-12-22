import { REFUND_KEYS, refundKey } from './refund'
import type { RefundAnswer, Refunds } from './stripe'

/**
 * Sends one refund to Stripe under its idempotency key (refundKey: the payment, what the order had recorded as
 * refunded, the amount), so a double press or a retry is one refund.
 *
 * Stripe keeps the first answer it gave a key for a day, a refusal too. So a refusal that has since been put
 * right (the key given Refunds: Write, a balance topped up) would be repeated all day. When the answer is a
 * refusal Stripe only REPEATED (`replayed`), that key's one run made no refund and never will, so the next key is
 * tried (`attempt`), at most REFUND_KEYS in all. A key is never passed on any other answer: a refund sent, one
 * that did not go through, a failure or no answer (the refund may exist), a refusal given now (it is the
 * answer), or the same refund already on its way.
 */
export async function sendRefund(stripe: Refunds, of: { paymentIntentId: string; refundedCents: number; amountCents: number; orderId: string }): Promise<RefundAnswer> {
  for (let attempt = 0; ; attempt++) {
    const answer = await stripe.refund({ paymentIntentId: of.paymentIntentId, amountCents: of.amountCents, orderId: of.orderId, idempotencyKey: refundKey(of, attempt) })
    const passed = answer.kind === 'refused' && answer.replayed && answer.refusal !== 'busy'
    if (!passed || attempt + 1 >= REFUND_KEYS) return answer
  }
}
