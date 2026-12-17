import { fail, ok, type ActionResult } from '@/lib/result'
import { NOT_SET_UP, type SendOutcome } from './orderMail'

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
