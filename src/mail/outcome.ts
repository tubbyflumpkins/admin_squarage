import { fail, ok, type ActionResult } from '@/lib/result'
import { NOT_SET_UP, type SendOutcome } from './orderMail'
import type { MailResult } from './send'

/** What a press that sent one order_emails row is told: sent, held on this machine, or why not. The one wording, for the Emails tab and an order's page. */
export function sendAnswer(outcome: SendOutcome): ActionResult<{ message: string }> {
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
}

/**
 * What "Send me a test" (the Emails tab) is told. A hold by the guard starts with "Held", as an order email's does:
 * on Production nothing is ever held, so the go-live checklist stops on that word. No variable is named to the office.
 */
export function testSendAnswer(result: MailResult): ActionResult<{ message: string }> {
  switch (result.kind) {
    case 'off':
      return fail(NOT_SET_UP)
    case 'held':
      return fail('Held: this machine does not mail your address. It sends in production.')
    case 'failed':
      return fail(`It did not send. ${result.reason}`)
    case 'sent':
      return ok({ message: 'Test sent to you.' })
  }
}
