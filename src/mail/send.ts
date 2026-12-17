import 'server-only'
import { randomUUID } from 'node:crypto'
import { Resend } from 'resend'
import { DeadlineError, withDeadline } from '@/email-capture/deadline'
import { HELD_WORDS, mailVerdict, type MailEnv } from './guard'

// THE one function that hands a message to Resend. Nothing else imports 'resend' (sendMail.test.ts holds the
// source to that), so the allowed-address guard (guard.ts) is in the path of every email this app sends: the
// welcome email, an order's confirmation, a test, and whatever comes later.

/** The old admin's sender and reply-to when RESEND_FROM_EMAIL and RESEND_REPLY_TO are unset. */
const DEFAULT_SENDER = 'hello@squarage.com'
/** A send that has not answered by then is given up. */
const SEND_TIMEOUT_MS = 10_000

export type MailMessage = {
  to: string
  subject: string
  html: string
  text?: string
  idempotencyKey: string
  tags?: { name: string; value: string }[]
}

/** What became of a message. `off`: no mail key on this machine. `held`: the guard refused the recipient. `reason` is short and never holds an address. */
export type MailResult =
  | { kind: 'sent'; id: string | null }
  | { kind: 'held'; reason: string }
  | { kind: 'off' }
  | { kind: 'failed'; reason: string }

/** What sending needs of Resend: its emails.send, as the SDK has it. */
type Mailer = Pick<Resend, 'emails'>

export type SendMailOptions = {
  env: MailEnv & { RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; RESEND_REPLY_TO?: string }
  mailer?: (apiKey: string) => Mailer
}

/** Never throws. No key: `off` (nothing is built). Then the guard. Then one send with a deadline and the message's idempotency key. */
export function makeSendMail({ env, mailer = (apiKey) => new Resend(apiKey) }: SendMailOptions) {
  return async function sendMail(message: MailMessage): Promise<MailResult> {
    const apiKey = env.RESEND_API_KEY
    if (!apiKey) return { kind: 'off' }
    const verdict = mailVerdict(env, message.to)
    if (!verdict.send) return { kind: 'held', reason: HELD_WORDS[verdict.why] }
    const from = env.RESEND_FROM_EMAIL || DEFAULT_SENDER
    try {
      const { data, error } = await withDeadline(SEND_TIMEOUT_MS, (signal) =>
        mailer(apiKey).emails.send(
          {
            from: `Squarage <${from}>`,
            to: message.to,
            replyTo: env.RESEND_REPLY_TO || DEFAULT_SENDER,
            subject: message.subject,
            html: message.html,
            ...(message.text === undefined ? {} : { text: message.text }),
            headers: { 'X-Entity-Ref-ID': randomUUID() },
            ...(message.tags === undefined ? {} : { tags: message.tags }),
          },
          { idempotencyKey: message.idempotencyKey, signal },
        ),
      )
      if (error) return { kind: 'failed', reason: `Resend refused it (${String(error.name).slice(0, 40)})` }
      return { kind: 'sent', id: data?.id ?? null }
    } catch (error) {
      return { kind: 'failed', reason: error instanceof DeadlineError ? 'No answer from Resend in time.' : 'The send failed.' }
    }
  }
}

/** The live one. */
export const sendMail = makeSendMail({ env: process.env })
