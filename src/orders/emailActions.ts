'use server'

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { failureOf } from '@/lib/action'
import { fail, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { OFFICE_KINDS } from '@/mail/orderMail'
import { sendRow } from '@/mail/orderMailLive'
import { queueOfficeEmail } from '@/mail/orderMailStatements'
import { sendAnswer } from '@/mail/outcome'

// The emails the office sends from an order's page by its own press: the three a status offers (in production,
// built, ready for pickup) and the receipt. Admins only (section orders). Nothing here mails by itself: a step
// that moved is never a reason to send. Every send goes through the one guarded sender (src/mail), so on a
// machine with no mail key the row waits and the answer says so.

const emailSchema = z.object({ id: z.string().min(1).max(255), kind: z.enum(OFFICE_KINDS, { error: 'Pick an email.' }) })

/**
 * Queues the email and sends it now. An email about a step goes once for an order: asked again, the row it has
 * is sent if it still waits or failed, and otherwise the answer says it went already. The receipt can be sent
 * again: each ask is a new send. Refused for an order that is gone or cancelled, that has no email address, or
 * that is no longer at the step the email is about. The words are the answer: sent, held, or why not.
 */
export async function emailOrder(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('orders')
    const { id, kind } = emailSchema.parse(input)
    if (!db) throw new Error('No database.')
    try {
      const [queued] = (await db.execute(queueOfficeEmail({ emailId: randomUUID(), orderId: id, kind, again: kind === 'receipt', now: new Date() }))).rows
      if (!queued || Number(queued.found) === 0) return fail('That order is gone.')
      if (queued.cancelled === true) return fail('This order is cancelled.')
      if (queued.has_email !== true) return fail('This order has no email address.')
      if (queued.at_step !== true) return fail('This order is not at that step now.')
      const row = typeof queued.id === 'string' ? queued.id : typeof queued.existing === 'string' ? queued.existing : null
      // No row made and none there: another press took it between the two reads of the one statement
      if (row === null) return fail('That did not send. Try again.')
      return sendAnswer(await sendRow(row))
    } finally {
      revalidateOffice()
    }
  } catch (error) {
    return failureOf(error)
  }
}
