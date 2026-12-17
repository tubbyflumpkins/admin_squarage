'use server'

import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { NOT_SET_UP } from './orderMail'
import { sendRow } from './orderMailLive'
import { readSamplePhotos } from './queries'
import { sampleEmail, TEMPLATES } from './samples'
import { sendMail } from './send'
import { randomUUID } from 'node:crypto'

// The Emails tab's actions. Admins only (section emails). Everything sent goes through the one guarded function
// (send.ts); with no mail key on this machine nothing is sent and the answer says so.

const sendSchema = z.object({ id: z.string().min(1).max(255) })
const testSchema = z.object({ template: z.enum(TEMPLATES) })

/** Send one waiting, held or failed row. The words are the answer: sent, held, or why not. */
export async function sendEmailRow(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    await requireSectionForAction('emails')
    const { id } = sendSchema.parse(input)
    const outcome = await sendRow(id)
    revalidateOffice()
    switch (outcome.kind) {
      case 'off':
        return fail(NOT_SET_UP)
      case 'taken':
        return fail('That email is sent or being sent already.')
      case 'held':
        return ok({ message: 'Held: this machine does not mail that address. It sends in production.' })
      case 'not_sent':
        return fail(outcome.reason)
      case 'failed':
        return fail(`It did not send. ${outcome.reason}`)
      case 'sent':
        return ok({ message: 'Sent.' })
    }
  } catch (error) {
    return failureOf(error)
  }
}

/** Send the sample of a template to the signed-in user's own address. Not written to order_emails. */
export async function sendTestEmail(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    const user = await requireSectionForAction('emails')
    const { template } = testSchema.parse(input)
    const sample = sampleEmail(template, await readSamplePhotos().catch(() => []))
    const result = await sendMail({
      to: user.email,
      subject: `[Test] ${sample.subject}`,
      html: sample.html,
      ...(sample.text === '' ? {} : { text: sample.text }),
      idempotencyKey: `test-email/${randomUUID()}`,
      tags: [{ name: 'category', value: 'test' }],
    })
    switch (result.kind) {
      case 'off':
        return fail(NOT_SET_UP)
      case 'held':
        return fail('This machine does not mail your address. Set MAIL_ALLOWED_TO to it to try the test here.')
      case 'failed':
        return fail(`It did not send. ${result.reason}`)
      case 'sent':
        return ok({ message: 'Test sent to you.' })
    }
  } catch (error) {
    return failureOf(error)
  }
}
