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
  /** The X-Entity-Ref-ID header. Give the same one on every attempt at one message (a retry is then byte for byte the first request, which Resend compares); left out, a fresh one is made. */
  refId?: string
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
    // Trimmed once: the guard compares this value and Resend gets this value
    const to = message.to.trim()
    const verdict = mailVerdict(env, to)
    if (!verdict.send) return { kind: 'held', reason: HELD_WORDS[verdict.why] }
    const from = env.RESEND_FROM_EMAIL || DEFAULT_SENDER
    try {
      const { data, error } = await withDeadline(SEND_TIMEOUT_MS, (signal) =>
        mailer(apiKey).emails.send(
          {
            from: `Squarage <${from}>`,
            to,
            replyTo: env.RESEND_REPLY_TO || DEFAULT_SENDER,
            subject: message.subject,
            html: message.html,
            ...(message.text === undefined ? {} : { text: message.text }),
            headers: { 'X-Entity-Ref-ID': message.refId ?? randomUUID() },
            ...(message.tags === undefined ? {} : { tags: message.tags }),
          },
          { idempotencyKey: message.idempotencyKey, signal },
        ),
      )
      // Resend stores a key only for a request that succeeded, so 409 invalid_idempotent_request (the key was used
      // within 24 hours with a different body) means a mail with this key already went out: never a failure to
      // record, and never a reason to send again under a new key. 409 concurrent_idempotent_requests is a failure:
      // the first request is still running, and a later retry is safe.
      if (error?.name === 'invalid_idempotent_request') return { kind: 'sent', id: null }
      if (error) return { kind: 'failed', reason: `Resend refused it (${String(error.name).slice(0, 40)})` }
      return { kind: 'sent', id: data?.id ?? null }
    } catch (error) {
      return { kind: 'failed', reason: error instanceof DeadlineError ? 'No answer from Resend in time.' : 'The send failed.' }
    }
  }
}

/** The live one. */
export const sendMail = makeSendMail({ env: process.env })
