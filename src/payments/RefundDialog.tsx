'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import type { ActionResult } from '@/lib/result'
import { useAction } from '@/lib/useAction'
import { refundOrder } from './actions'
import { REFUND_UNREACHED, REFUND_UNREADABLE, refundAmountProblem, refundButton, refundStale, refundTitle, refundUndone, refundUpTo, type RefundHow } from './refund'

/**
 * A refund being asked about: the order, its number, what is left to refund of its Stripe payment, and whether
 * that payment is a stray one (not how the order was paid: the words then name Stripe's payment).
 */
export type RefundAsk = { id: string; number: number; leftCents: number; stray: boolean }

type Sent = { sentCents: number; how: RefundHow }
type Props = { onClose: () => void; onSent: (cents: number, how: RefundHow) => void; onStale: (message: string) => void }

function Asked({ asking, onClose, onSent, onStale }: { asking: RefundAsk } & Props) {
  // What this dialog showed as left when it opened. It is what the button's amount was typed against, so it is
  // what is sent beside it: a page read afresh under the open dialog never re-arms it with new numbers
  const [leftCents] = useState(asking.leftCents)
  const [cents, setCents] = useState<number | null>(leftCents)
  // Whether the field's text is an amount. While it is not, the field keeps the last cents that were one to itself
  // (MoneyField), and those must never be what the button sends
  const [readable, setReadable] = useState(true)
  const page = useRef({ onClose, onStale })
  useEffect(() => {
    page.current = { onClose, onStale }
  })
  // refundOrder, with two answers that are this dialog's to deal with: a call that never came back (the action may
  // have run, so never "That did not save."), and a refusal that says the order is not what was shown here (the
  // dialog closes, and the page says the words)
  const send = useCallback(async (input: { id: string; amountCents: number; leftCents: number }): Promise<ActionResult<Sent>> => {
    const result = await refundOrder(input).catch((): ActionResult<Sent> => ({ ok: false, message: REFUND_UNREACHED }))
    if (!result.ok && refundStale(result.message)) {
      page.current.onStale(result.message)
      page.current.onClose()
    }
    return result
  }, [])
  const refund = useAction(send, {
    onDone: (data) => {
      onSent(data.sentCents, data.how)
      onClose()
    },
  })
  const problem = readable ? refundAmountProblem(leftCents, cents) : REFUND_UNREADABLE
  // What may be sent: the amount typed, while the field's text is that amount and it can be refunded
  const amount = problem === null ? cents : null
  // The server's word on the amount, else this dialog's own once something is typed
  const fieldError = refund.fields.amountCents ?? (problem !== null && (cents !== null || !readable) ? problem : undefined)
  return (
    <Dialog open onClose={() => !refund.busy && onClose()} title={refundTitle(asking.number, amount, asking.stray)}>
      <DialogBody>
        <MoneyField
          label="Amount"
          name="amount"
          cents={cents}
          onChange={(next) => {
            refund.clear()
            setCents(next)
          }}
          onReadable={setReadable}
          required
          error={fieldError}
        />
        <Text size="sm" tone="muted">
          {refundUpTo(leftCents)}
        </Text>
        <Text>{refundUndone(asking.stray)}</Text>
        {refund.message && !refund.fields.amountCents && <Notice tone="danger">{refund.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={refund.busy} autoFocus>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => amount !== null && void refund.run({ id: asking.id, amountCents: amount, leftCents })}
          disabled={amount === null}
          busy={refund.busy}
        >
          {refundButton(amount)}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/**
 * Asks before a refund is sent (refundOrder): the amount, filled with all that is left and editable down for a
 * part refund. More than is left, nothing, or text that is no amount ("5,50") is said in the field and the button
 * cannot be pressed: what is typed and what the button names always agree. It says where the money goes and that
 * it cannot be undone. Focus starts on Cancel, and the amount is no form: Enter in it refunds nothing, only the
 * button does.
 *
 * It sends, beside the amount, what it showed as left when it opened, and the server refuses a page that is
 * behind. A refusal of Stripe's is said here and the dialog stays. One that means the order is not what was
 * shown (refundStale: it changed, is gone, is refunded in full) closes the dialog and goes to the page
 * (`onStale`), which says it: the next refund then starts from what the order holds now. Sent, it tells the page
 * how much and how it ended (`onSent`: sent, one Stripe already had, or held by Stripe for approval, which is
 * nobody's error and is said as calmly as a refund sent), and closes; the page says so
 * until the order shows it. Each time it is asked it starts afresh.
 */
export default function RefundDialog({ asking, ...page }: { asking: RefundAsk | null } & Props) {
  return asking ? <Asked key={asking.id} asking={asking} {...page} /> : null
}
