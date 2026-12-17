import 'server-only'
import { makeSendMail, type SendMailOptions } from '@/mail/send'
import { AFTER_LINK, BEFORE_CODE, BETWEEN } from './welcomeEmail.email'

/** The subject the old admin sends the welcome email with. */
export const WELCOME_SUBJECT = 'Welcome to Squarage! Your 10% discount is inside'

/** Text made safe inside HTML, attributes included. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

/** The welcome email's HTML for one code: escaped in the text, encoded and escaped in the link. Pure. */
export function welcomeEmailHtml(code: string): string {
  return BEFORE_CODE + escapeHtml(code) + BETWEEN + escapeHtml(encodeURIComponent(code)) + AFTER_LINK
}

export type WelcomeEmailOptions = SendMailOptions

/**
 * Sends the welcome email through the one guarded sender (src/mail/send.ts): the old admin's sender, reply-to,
 * subject, HTML and tag, and the code as the idempotency key, so a retry never sends it twice. Never throws: a
 * send that cannot be made (no RESEND_API_KEY, the guard holding it, Resend refusing it, the network, the
 * deadline) is logged as a short reason, never the address or code.
 */
export function makeSendWelcomeEmail(options: WelcomeEmailOptions) {
  const send = makeSendMail(options)
  return async function sendWelcomeEmail(to: string, code: string): Promise<void> {
    const result = await send({
      to,
      subject: WELCOME_SUBJECT,
      html: welcomeEmailHtml(code),
      idempotencyKey: `welcome-email/${code}`,
      tags: [{ name: 'category', value: 'marketing' }],
    })
    if (result.kind === 'off') console.warn('Welcome email: not sent, Resend is not configured')
    else if (result.kind === 'held') console.warn(`Welcome email: ${result.reason}`)
    else if (result.kind === 'failed') console.error(`Welcome email: ${result.reason}`)
  }
}

/** The live one. */
export const sendWelcomeEmail = makeSendWelcomeEmail({ env: process.env })
