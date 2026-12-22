'use server'

import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { failureOf, postgresCodeOf, refusedBy } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { getOrder } from '@/orders/queries'
import { dueDayFor } from '@/orders/rules'
import { addLine, newOrderRows, payOrder, saveLine } from '@/orders/statements'
import { fromRead, writeClosedOrder, writeNewOrder, writeOrder } from '@/orders/write'
import { getLeadTimeDays, getStripeSettings } from '@/settings/queries'
import { ORDER_CHANGED, closeFirst } from './close'
import { orderOfLink, paidLinkRows } from './linkQueries'
import { orderFromLink } from './links'
import { newPayToken, payAddress } from './payment'
import { payLinkOf, refundRead } from './queries'
import {
  REFUND_CHANGED, REFUND_FAILED, REFUND_FAILED_BEFORE, REFUND_GONE, REFUND_NO_AMOUNT, REFUND_NO_ANSWER, REFUND_NOT_THROUGH, REFUND_REFUSED, refundAmountProblem, refundLeft,
  refundProblem, type RefundHow,
} from './refund'
import { sendRefund } from './refundSend'
import { linkProblem } from './rules'
import { requirePayBaseUrl } from './site'
import { clearPayToken, lockLink, newOrderPaid, setPayToken, stopWaiting } from './statements'
import { payments, refunds } from './stripe'

// The payment link on an order (the orders section's, admin only). One link per order: a token on the order,
// whose address is /pay/<token>. Get payment link makes one, New link replaces it (the old address finds
// nothing), Turn off link clears it. Each first closes the order's open Checkout Session (closeFirst), and its
// write is an order write behind the order's lock and the session's guard (writeClosedOrder). The token reaches
// the admin only as the whole address these answer (on the payment link base, payBaseUrl) and the order page's
// own read; never log it.

const NOT_CONNECTED = 'Payments are not connected yet.'
const GONE = 'That order is gone.'
const SAVE_FAILED = 'That did not save. Try again.'

const byId = z.object({ id: z.string().min(1).max(255) })

/**
 * A new token on the order, after linkProblem (the same rule is in the write's WHERE). `replace` false: only an
 * order with no link takes one, and one that has a link (and may have one) hands that one back, so two presses at once leave one
 * token. True: this token takes the place of any.
 */
async function makeLink(id: string, replace: boolean): Promise<ActionResult<{ address: string }>> {
  const base = requirePayBaseUrl()
  const [order, settings] = await Promise.all([getOrder(id), getStripeSettings()])
  if (!order) return fromRead(fail(GONE))
  // The rule first: a paid or cancelled order that still holds a token hands back no link
  const problem = linkProblem(order, settings)
  if (problem) return fromRead(fail(problem))
  if (!replace) {
    const address = await payLinkOf(id)
    if (address) return fromRead(ok({ address }))
  }
  const shut = await closeFirst(id)
  if ('refusal' in shut) return fail(shut.refusal)
  const token = newPayToken()
  const written = await writeClosedOrder(id, setPayToken(id, token, { replace, tax: settings.tax }), shut.closed)
  if (!written) return fail(ORDER_CHANGED)
  if (written.length === 0) {
    // Taken by nothing: another Get payment link was first, or the order changed after it was read
    const [now, address] = await Promise.all([getOrder(id), payLinkOf(id)])
    if (!now) return fail(GONE)
    const why = linkProblem(now, settings)
    if (why) return fail(why)
    return !replace && address ? ok({ address }) : fail(SAVE_FAILED)
  }
  return ok({ address: payAddress(base, token) })
}

/** Get payment link: the order's link, made now if it has none. Answers its address, or why it may not have one. */
export async function createPayLink(input: unknown): Promise<ActionResult<{ address: string }>> {
  try {
    await requireSectionForAction('orders')
    const { id } = byId.parse(input)
    if (!payments()) return fail(NOT_CONNECTED)
    return await makeLink(id, false)
  } catch (error) {
    return failureOf(error)
  }
}

/** New link: a new token in place of the old one, whose address then finds nothing. Answers its address, or why not. */
export async function replacePayLink(input: unknown): Promise<ActionResult<{ address: string }>> {
  try {
    await requireSectionForAction('orders')
    const { id } = byId.parse(input)
    if (!payments()) return fail(NOT_CONNECTED)
    return await makeLink(id, true)
  } catch (error) {
    return failureOf(error)
  }
}

/** Turn off link: the order keeps no token, so its address finds nothing. Fine on an order with none. */
export async function removePayLink(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const { id } = byId.parse(input)
    if (!payments()) return fail(NOT_CONNECTED)
    const shut = await closeFirst(id)
    if ('refusal' in shut) return fail(shut.refusal)
    const written = await writeClosedOrder(id, clearPayToken(id), shut.closed)
    if (!written) return fail(ORDER_CHANGED)
    return written.length === 0 ? fail(GONE) : ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Stop waiting: a bank payment that is clearing is no longer waited for (its failure never came, say), so the
 * order reads unpaid and may have a new link. Only `payment_pending_at` is cleared (stopWaiting), behind the
 * order's lock with its reconcile, as every order write; the payment stays recorded, so a late success still
 * pays the order and a late failure is still recorded. Asks nothing of Stripe. Fine on an order not clearing.
 */
export async function stopWaitingForPayment(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const { id } = byId.parse(input)
    const stopped = await writeOrder(id, stopWaiting(id))
    if (stopped.length > 0) return ok()
    // Not clearing: already as asked, or gone
    return (await getOrder(id)) ? ok() : fail(GONE)
  } catch (error) {
    return failureOf(error)
  }
}

const refundInput = z.object({
  id: z.string().min(1).max(255),
  amountCents: z.number({ error: REFUND_NO_AMOUNT }),
  /** What the asking page showed as left to refund. Compared with the server's own read, never used as an amount. */
  leftCents: z.number().int(),
})

/**
 * Refund: asks Stripe to give back part or all of the money it holds on an order: the order's own payment, or
 * a stray one (Stripe took money on an order paid by hand, or on one not paid). The orders section's, as Mark
 * paid: any signed-in person. The order is read here: who gets a refund (refundProblem) and how much is
 * left are the server's own, and the amount typed is checked against that, never trusted (a wrong one is the
 * field's error). The refund goes by the payment stored on the order, under an idempotency key that makes a
 * double press or a retry one refund (sendRefund, refundKey).
 *
 * The key holds what the order had refunded as the server read it, so by itself it guards a repeat only until
 * the webhook records the first refund: after that the same press from a page that never saw it would be a
 * second, real refund. So the page also says what it showed as left (`leftCents`), and a page that is behind is
 * refused (REFUND_CHANGED) with the pages read afresh. A repeat before the webhook is the same key (one refund,
 * told as one Stripe already has); a repeat after it is refused; a second part refund from a fresh page goes
 * through.
 *
 * Stripe may hold the refund for approval instead of making it (an agent-tagged key under Stripe's approval rule:
 * REFUND_HELD). That is answered as `how: 'held'`, not as a failure: no refund exists, Stripe makes it by itself
 * when a reviewer approves it, and `charge.refunded` then records it as any other. Pressed again while it waits,
 * the ask goes out under the same key, Stripe files no second request, and the answer is `held` again.
 *
 * It writes NOTHING. The webhook's `charge.refunded` stays the one writer of `refunded_cents`, so a refund is
 * never counted twice: this answers that the refund was sent, and the order shows it once that event lands. A
 * refund cancels nothing: the order, its step and its builds stay as they are. A refusal of Stripe's is told in
 * plain words (REFUND_REFUSED) with nothing changed; only its kind is logged, with the order's number.
 */
export async function refundOrder(input: unknown): Promise<ActionResult<{ sentCents: number; how: RefundHow }>> {
  try {
    await requireSectionForAction('orders')
    const { id, amountCents, leftCents: shownLeftCents } = refundInput.parse(input)
    const stripe = refunds()
    if (!stripe) return fail(NOT_CONNECTED)
    const order = await refundRead(id)
    if (!order) return fromRead(fail(REFUND_GONE))
    const problem = refundProblem(order)
    if (problem) return fromRead(fail(problem))
    const left = refundLeft(order) ?? 0
    // The page is behind (a refund was recorded since it was drawn): nothing is sent on its word
    if (shownLeftCents !== left) return fromRead(fail(REFUND_CHANGED))
    const wrong = refundAmountProblem(left, amountCents)
    if (wrong) return fail(wrong, { amountCents: wrong })
    // An order Stripe holds money of holds its payment; one that does not cannot be refunded from here
    if (order.paymentIntentId === null) return fail(REFUND_REFUSED.no_payment)
    const answer = await sendRefund(stripe, { paymentIntentId: order.paymentIntentId, refundedCents: order.refundedCents ?? 0, amountCents, orderId: id })
    // `already`: Stripe only repeated its answer to this very refund (the same key), so no second one was made
    if (answer.kind === 'sent') return ok({ sentCents: amountCents, how: answer.replayed ? 'already' : 'sent' })
    if (answer.kind === 'held') {
      // Not a refusal and not an error: Stripe keeps the ask for a reviewer and makes the refund itself once it is
      // approved. Nothing is stored for it here (the webhook is the one writer): the page says it at the press
      console.warn(`Refund held by Stripe for approval: order #${order.number}`)
      return ok({ sentCents: amountCents, how: 'held' })
    }
    if (answer.kind === 'refused') {
      console.error(`Refund refused by Stripe: order #${order.number}, ${answer.why}`)
      // The pages are read afresh: a refusal often means the order is not what the page showed (refunded already)
      return fromRead(fail(REFUND_REFUSED[answer.refusal]))
    }
    if (answer.kind === 'not_through') {
      console.error(`Refund made but not through: order #${order.number}`)
      return fromRead(fail(REFUND_NOT_THROUGH))
    }
    console.error(`Refund not answered by Stripe: order #${order.number}, ${answer.why}`)
    // The refund may exist: the pages are read afresh, so the one behind the dialog shows it once it is recorded
    return fromRead(fail(answer.replayed ? REFUND_FAILED_BEFORE : REFUND_NO_ANSWER))
  } catch (error) {
    // Nothing is saved by a refund, so never "That did not save."
    return failureOf(error, REFUND_FAILED)
  }
}

// Labs' customer links: a paid link becomes an order with one button (Add to orders on the Orders page).
// `shared_designs` is labs' table and is only read. The order is made, paid and its build tasks reconciled in
// one transaction; the token on it is unique (orders_share_token_unique), which is what decides two presses at
// once: the second's transaction fails whole, writing nothing, and it answers with the first's order.

/** A labs link's token, as labs makes them (labs' SHARE_TOKEN_PATTERN). */
const SHARE_TOKEN = /^[A-Za-z0-9_-]{22}$/
const byToken = z.object({ token: z.string().regex(SHARE_TOKEN) })
const SHARE_TAKEN = 'orders_share_token_unique'
/** The Postgres code newOrderPaid fails its transaction with (division_by_zero). */
const NOT_PAID = '22012'

/**
 * Add to orders: the order a paid link becomes (orderFromLink: from its paid rows, paid on labs' paid day),
 * with its project, its lines, paid and its build tasks reconciled, in one transaction: newOrderRows, then each
 * line as a typed line is added and saved (addLine, saveLine), then payOrder inside an orderWrite, as Mark paid
 * does, and last newOrderPaid, which fails the whole transaction if the pay took nothing. Answers the order's
 * id and number, `already` false. A link an order already carries (found first, or made by another press at the
 * same moment) answers that order with `already` true, made by nobody now; a link not paid, or one whose rows
 * cannot be read, is refused with why.
 */
export async function addLinkToOrders(input: unknown): Promise<ActionResult<{ id: string; number: number; already: boolean }>> {
  try {
    await requireSectionForAction('orders')
    const { token } = byToken.parse(input)
    const made = await orderOfLink(token)
    if (made) return fromRead(ok({ ...made, already: true }))
    const order = orderFromLink(await paidLinkRows(token))
    if ('problem' in order) return fromRead(fail(order.problem))
    const orderId = crypto.randomUUID()
    const rows = [
      // The link's lock first, as a website payment of the same link takes it: of the two, one decides after the other has committed,
      // so a payment racing this press is recorded paid_twice in SQL and its insert never meets orders_share_token_unique
      lockLink(order.shareToken),
      ...newOrderRows({
        id: orderId,
        projectId: crypto.randomUUID(),
        source: 'custom_link',
        customerName: order.customerName,
        customerEmail: order.customerEmail,
        placedDay: order.paidDay,
        shippingCents: order.shippingCents,
        shareToken: order.shareToken,
      }),
      ...order.lines.flatMap((line) => {
        const id = crypto.randomUUID()
        return [addLine({ id, orderId, title: line.title, unitCents: line.unitCents }), saveLine({ id, ...line })]
      }),
    ]
    const pay = payOrder({ id: orderId, paidDay: order.paidDay, paidVia: order.paidVia, dueDay: dueDayFor(order.paidDay, await getLeadTimeDays()) })
    try {
      await writeNewOrder(orderId, rows, pay, [newOrderPaid(orderId)])
    } catch (error) {
      // The pay took nothing (it cannot on a new order with lines, but if it did): newOrderPaid failed the
      // whole transaction, so no unpaid order was left behind
      if (postgresCodeOf(error) === NOT_PAID) {
        console.error('Add to orders: the new order was not paid, so nothing was written.')
        return fail(SAVE_FAILED)
      }
      if (!refusedBy(error, '23505', SHARE_TAKEN)) throw error
      // Pressed twice at once: the other press made the order, and this transaction wrote nothing
      const winner = await orderOfLink(token)
      if (winner) return fromRead(ok({ ...winner, already: true }))
      throw error
    }
    const now = await orderOfLink(token)
    return now ? ok({ ...now, already: false }) : fail(SAVE_FAILED)
  } catch (error) {
    return failureOf(error)
  }
}
