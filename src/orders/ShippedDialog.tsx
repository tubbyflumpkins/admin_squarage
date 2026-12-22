'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { callAction } from '@/lib/useAction'
import { addTrackingByHand } from '@/shipping/shipActions'
import { setOrderStep } from './actions'
import { orderNumber } from './order'

/** The order a step dialog is about: never more of it than the dialog needs. `tracks` is whether tracking can be saved for it now (it is paid); left out, it can. */
export type StepOrder = { id: string; number: number; hasEmail: boolean; tracks?: boolean }

/**
 * "Shipped...": an order set to Shipped by hand asks one thing first, the tracking. With it, the shipment is
 * added (a carrier, a number, an address for the tracking if there is one), the customer is emailed it when the
 * tick says so, and the order is shipped by that same write (the shipment moves the step: nothing second to
 * fail). "No tracking" sets the step alone: no shipment, no email. An order not paid yet cannot hold tracking,
 * so it is offered only the step.
 */
function ShippedForm({ order, onClose }: { order: StepOrder; onClose: () => void }) {
  const [form, setForm] = useState({ carrier: '', trackingNumber: '', trackingUrl: '' })
  const [email, setEmail] = useState(true)
  const [busy, setBusy] = useState<'tracking' | 'none' | null>(null)
  const [failure, setFailure] = useState<{ message: string; fields?: Record<string, string> } | null>(null)
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  const tracks = order.tracks !== false

  async function addTracking(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!tracks) return void noTracking()
    setBusy('tracking')
    setFailure(null)
    const added = await callAction(addTrackingByHand, { orderId: order.id, ...form, emailCustomer: email && order.hasEmail })
    if (added.ok) return onClose()
    setFailure(added)
    setBusy(null)
  }

  async function noTracking() {
    if (busy) return
    setBusy('none')
    setFailure(null)
    const moved = await callAction(setOrderStep, { id: order.id, step: 'shipped' })
    if (moved.ok) return onClose()
    setFailure(moved)
    setBusy(null)
  }

  const fields = failure?.fields ?? {}
  return (
    <form onSubmit={addTracking}>
      <DialogBody>
        {tracks ? (
          <>
            <Text size="sm" tone="muted">
              Add the tracking, or mark it shipped with none.
            </Text>
            <TextField label="Carrier" name="carrier" value={form.carrier} onChange={set('carrier')} required error={fields.carrier} />
            <TextField label="Tracking number" name="trackingNumber" value={form.trackingNumber} onChange={set('trackingNumber')} required error={fields.trackingNumber} />
            <TextField label="Tracking address (optional)" name="trackingUrl" type="url" value={form.trackingUrl} onChange={set('trackingUrl')} placeholder="https://" error={fields.trackingUrl} />
            <Toggle checked={email && order.hasEmail} onChange={setEmail} label="Email the customer the tracking" disabled={!order.hasEmail} />
          </>
        ) : (
          <Text size="sm" tone="muted">
            This order is not paid yet. Tracking is added once it is paid.
          </Text>
        )}
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {tracks ? (
          <>
            <Button onClick={() => void noTracking()} busy={busy === 'none'} disabled={busy === 'tracking'}>
              No tracking
            </Button>
            <Button variant="primary" type="submit" busy={busy === 'tracking'} disabled={busy === 'none'}>
              Add tracking
            </Button>
          </>
        ) : (
          <Button variant="primary" type="submit" busy={busy === 'none'}>
            Mark shipped
          </Button>
        )}
      </DialogActions>
    </form>
  )
}

/** The dialog behind "Shipped..." in an order's status menu, on the list and on the order's page. */
export default function ShippedDialog({ order, onClose }: { order: StepOrder | null; onClose: () => void }) {
  return (
    <Dialog open={order !== null} onClose={onClose} title={order ? `Order ${orderNumber(order.number)} shipped` : ''} width="w-[min(92vw,520px)]">
      {order && <ShippedForm order={order} onClose={onClose} />}
    </Dialog>
  )
}
