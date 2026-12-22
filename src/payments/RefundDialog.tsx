'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { refundOrder } from './actions'
import { REFUND_UNDONE, refundAmountProblem, refundButton, refundTitle, refundUpTo } from './refund'

/** A refund being asked about: the order, its number, and what is left to refund of its Stripe payment. */
export type RefundAsk = { id: string; number: number; leftCents: number }

function Asked({ asking, onClose, onSent }: { asking: RefundAsk; onClose: () => void; onSent: (cents: number) => void }) {
  const [cents, setCents] = useState<number | null>(asking.leftCents)
  const refund = useAction(refundOrder, {
    onDone: (data) => {
      onSent(data.sentCents)
      onClose()
    },
  })
  const problem = refundAmountProblem(asking.leftCents, cents)
  // What may be sent: the amount typed while it is one that can be refunded
  const amount = problem === null ? cents : null
  // The server's word on the amount (it found less left than this page showed), else this page's own once something is typed
  const fieldError = refund.fields.amountCents ?? (cents !== null && problem ? problem : undefined)
  return (
    <Dialog open onClose={() => !refund.busy && onClose()} title={refundTitle(asking.number, amount)}>
      <DialogBody>
        <MoneyField
          label="Amount"
          name="amount"
          cents={cents}
          onChange={(next) => {
            refund.clear()
            setCents(next)
          }}
          required
          error={fieldError}
        />
        <Text size="sm" tone="muted">
          {refundUpTo(asking.leftCents)}
        </Text>
        <Text>{REFUND_UNDONE}</Text>
        {refund.message && !refund.fields.amountCents && <Notice tone="danger">{refund.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={refund.busy} autoFocus>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => amount !== null && void refund.run({ id: asking.id, amountCents: amount })} disabled={amount === null} busy={refund.busy}>
          {refundButton(amount)}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

/**
 * Asks before a refund is sent (refundOrder): the amount, filled with all that is left and editable down for a
 * part refund; more than is left, or nothing, is refused in the field and the button cannot be pressed. It says
 * where the money goes and that it cannot be undone. Focus starts on Cancel, and the amount is no form: Enter in
 * it refunds nothing, only the button does. A refusal of Stripe's is said here and the dialog stays. Sent, it
 * tells the page how much (`onSent`) and closes; the page says so until the order shows it. Each time it is
 * asked it starts afresh.
 */
export default function RefundDialog({ asking, onClose, onSent }: { asking: RefundAsk | null; onClose: () => void; onSent: (cents: number) => void }) {
  return asking ? <Asked key={`${asking.id}:${asking.leftCents}`} asking={asking} onClose={onClose} onSent={onSent} /> : null
}
