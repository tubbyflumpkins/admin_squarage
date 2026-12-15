'use server'

import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { getOrder } from '@/orders/queries'
import { fromRead, writeClosedOrder } from '@/orders/write'
import { getStripeSettings } from '@/settings/queries'
import { ORDER_CHANGED, closeFirst } from './close'
import { newPayToken, payAddress } from './payment'
import { payLinkOf } from './queries'
import { linkProblem } from './rules'
import { requireSiteBaseUrl } from './site'
import { clearPayToken, setPayToken } from './statements'
import { payments } from './stripe'

// The payment link on an order (the orders section's, admin only). One link per order: a token on the order,
// whose address is /pay/<token>. Get payment link makes one, New link replaces it (the old address finds
// nothing), Turn off link clears it. Each first closes the order's open Checkout Session (closeFirst), and its
// write is an order write behind the order's lock and the session's guard (writeClosedOrder). The token reaches
// the admin only as the whole address these answer (on this site's own base, siteBaseUrl) and the order page's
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
  const base = requireSiteBaseUrl()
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
