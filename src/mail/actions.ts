'use server'

import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { welcomeLinkOf } from '@/email-capture/discount'
import { failureOf } from '@/lib/action'
import type { ActionResult } from '@/lib/result'
import { textNumberOf } from '@/orders/customer'
import { revalidateOffice } from '@/lib/revalidate'
import { sendRow } from './orderMailLive'
import { photoOriginOf, pictureOrigin, wordmarkOf } from './pictures'
import { sendAnswer, testSendAnswer } from './outcome'
import { readSamplePhotos } from './queries'
import { sampleEmail, samplePhotosAsSent, TEMPLATES } from './samples'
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
    return sendAnswer(outcome)
  } catch (error) {
    return failureOf(error)
  }
}

/** Send the sample of a template to the signed-in user's own address. Not written to order_emails. */
export async function sendTestEmail(input: unknown): Promise<ActionResult<{ message: string }>> {
  try {
    const user = await requireSectionForAction('emails')
    const { template } = testSchema.parse(input)
    // Its pictures load from where a real one's do: the website once its address is set, else this app (pictures.ts)
    const site = pictureOrigin()
    // (the preview on the Emails tab keeps a sample photo on this app, where the office is: only what is sent is moved)
    const photos = samplePhotosAsSent(await readSamplePhotos().catch(() => []), site, photoOriginOf())
    const sample = sampleEmail(template, photos, wordmarkOf(site), false, textNumberOf(process.env.STUDIO_TEXT_NUMBER), welcomeLinkOf(), site)
    const result = await sendMail({
      to: user.email,
      subject: `[Test] ${sample.subject}`,
      html: sample.html,
      ...(sample.text === '' ? {} : { text: sample.text }),
      idempotencyKey: `test-email/${randomUUID()}`,
      tags: [{ name: 'category', value: 'test' }],
    })
    return testSendAnswer(result)
  } catch (error) {
    return failureOf(error)
  }
}
