import 'server-only'
import { randomUUID } from 'node:crypto'
import { Resend } from 'resend'
import { DeadlineError, withDeadline } from './deadline'
import { AFTER_LINK, BEFORE_CODE, BETWEEN } from './welcomeEmail.email'

/** The subject the old admin sends the welcome email with. */
export const WELCOME_SUBJECT = 'Welcome to Squarage! Your 10% discount is inside'

/** The old admin's sender and reply-to when RESEND_FROM_EMAIL and RESEND_REPLY_TO are unset. */
const DEFAULT_SENDER = 'hello@squarage.com'

/** A send that has not answered by then is given up (logged; the subscriber's answer is unchanged). */
const SEND_TIMEOUT_MS = 10_000

/** Text made safe inside HTML, attributes included. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

/** The welcome email's HTML for one code: escaped in the text, encoded and escaped in the link. Pure. */
export function welcomeEmailHtml(code: string): string {
  return BEFORE_CODE + escapeHtml(code) + BETWEEN + escapeHtml(encodeURIComponent(code)) + AFTER_LINK
}

/** What sending needs of Resend: its emails.send, as the SDK has it. */
type Mailer = Pick<Resend, 'emails'>

export type WelcomeEmailOptions = {
  env: { RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; RESEND_REPLY_TO?: string; [name: string]: string | undefined }
  mailer?: (apiKey: string) => Mailer
}

/**
 * Sends the welcome email through Resend, once: the old admin's sender, reply-to, subject, HTML and tag, and the
 * code as Resend's idempotency key, so a retry never sends it twice, and a 10-second deadline. Never throws: a
 * send that cannot be made (no RESEND_API_KEY, Resend refusing it, the network, the deadline) is logged as a
 * short reason, never the address or code.
 */
export function makeSendWelcomeEmail({ env, mailer = (apiKey) => new Resend(apiKey) }: WelcomeEmailOptions) {
  return async function sendWelcomeEmail(to: string, code: string): Promise<void> {
    if (!env.RESEND_API_KEY) {
      console.warn('Welcome email: not sent, Resend is not configured')
      return
    }
    const from = env.RESEND_FROM_EMAIL || DEFAULT_SENDER
    const apiKey = env.RESEND_API_KEY
    try {
      const { error } = await withDeadline(SEND_TIMEOUT_MS, (signal) =>
        mailer(apiKey).emails.send(
          {
            from: `Squarage <${from}>`,
            to,
            replyTo: env.RESEND_REPLY_TO || DEFAULT_SENDER,
            subject: WELCOME_SUBJECT,
            html: welcomeEmailHtml(code),
            headers: { 'X-Entity-Ref-ID': randomUUID() },
            tags: [{ name: 'category', value: 'marketing' }],
          },
          { idempotencyKey: `welcome-email/${code}`, signal },
        ),
      )
      if (error) console.error(`Welcome email: Resend refused it (${String(error.name).slice(0, 40)})`)
    } catch (error) {
      console.error(error instanceof DeadlineError ? 'Welcome email: no answer from Resend in time' : 'Welcome email: the send failed')
    }
  }
}

/** The live one, with the old admin's environment variable names. */
export const sendWelcomeEmail = makeSendWelcomeEmail({ env: process.env })
