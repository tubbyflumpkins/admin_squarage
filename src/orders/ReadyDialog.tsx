'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import Toggle from '@/kit/Toggle'
import { callAction } from '@/lib/useAction'
import { setOrderStep } from './actions'
import { emailOrder } from './emailActions'
import { orderNumber } from './order'
import type { StepOrder } from './ShippedDialog'

/**
 * "Ready for pickup...": a pickup set to Ready for pickup by hand asks one thing first, whether to tell the
 * customer. The tick is on to start (off, and held off, for an order with no email address). The step is saved
 * first; then, only when the tick was on, the email is queued and sent. Once the step is saved the dialog
 * closes whatever the email answered: what became of it is said in a toast, and it is in the Emails tab.
 */
function ReadyForm({ order, onClose }: { order: StepOrder; onClose: () => void }) {
  const toast = useToast()
  const [email, setEmail] = useState(true)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const mails = email && order.hasEmail

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setFailure(null)
    const moved = await callAction(setOrderStep, { id: order.id, step: 'ready_for_pickup' })
    if (!moved.ok) {
      setFailure(moved.message)
      setBusy(false)
      return
    }
    if (mails) {
      const sent = await callAction(emailOrder, { id: order.id, kind: 'ready_for_pickup' })
      if (sent.ok) toast.show(sent.data.message === 'Sent.' ? 'Email sent.' : sent.data.message)
      else toast.show(`Ready for pickup. The email did not go: ${sent.message}`, 'danger')
    }
    onClose()
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <Toggle checked={mails} onChange={setEmail} label="Email the customer" disabled={!order.hasEmail} />
        <Text size="sm" tone="muted">
          {order.hasEmail ? 'It says the order is ready and asks them to reply to pick a time.' : 'This order has no email address.'}
        </Text>
        {failure && <Notice tone="danger">{failure}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" busy={busy}>
          Mark ready
        </Button>
      </DialogActions>
    </form>
  )
}

/** The dialog behind "Ready for pickup..." in a pickup's status menu, on the list and on the order's page. */
export default function ReadyDialog({ order, onClose }: { order: StepOrder | null; onClose: () => void }) {
  return (
    <Dialog open={order !== null} onClose={onClose} title={order ? `Order ${orderNumber(order.number)} ready for pickup` : ''} width="w-[min(92vw,480px)]">
      {order && <ReadyForm order={order} onClose={onClose} />}
    </Dialog>
  )
}
