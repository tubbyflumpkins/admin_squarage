'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { STRIPE_HOLDS_PAYMENT } from '@/payments/rules'
import { cancelOrder, deleteOrder, markOrderUnpaid } from './actions'

/** Asks before deleting, and says what goes. Once Delete is confirmed the dialog stays until the order is gone. */
function ConfirmDelete({ orderId, onClose, guard }: { orderId: string; onClose: () => void; guard: CloseGuard }) {
  const router = useRouter()
  // Deleted, it stays busy until the orders list has replaced the page
  const [leaving, startLeaving] = useTransition()
  const remove = useAction(deleteOrder, { onDone: () => startLeaving(() => router.replace('/orders')) })
  const busy = remove.busy || leaving
  useHoldOpen(guard, busy)
  return (
    <>
      <DialogBody>
        <Text>Its items and its to-dos go with it.</Text>
        {remove.message && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={() => void remove.run({ id: orderId })} busy={busy} />
      </DialogActions>
    </>
  )
}

/**
 * Says cancelling is final before the second press. Once confirmed the dialog stays until the order is cancelled.
 * A cancel that answers with a note (the order holds a label that can still be voided) hands it up to be said.
 */
function ConfirmCancel({ orderId, onClose, onNote, guard }: { orderId: string; onClose: () => void; onNote: (note: string) => void; guard: CloseGuard }) {
  const cancel = useAction(cancelOrder, { onDone: (data) => (data?.note ? onNote(data.note) : onClose()) })
  useHoldOpen(guard, cancel.busy)
  return (
    <>
      <DialogBody>
        <Text>This is final. A cancelled order cannot be un-cancelled. It stays in the list, and its open build tasks are removed.</Text>
        {cancel.message && <Notice tone="danger">{cancel.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={cancel.busy}>
          Keep order
        </Button>
        <ConfirmButton label="Cancel order" confirmLabel="Cancel for good?" onConfirm={() => void cancel.run({ id: orderId })} busy={cancel.busy} />
      </DialogActions>
    </>
  )
}

/**
 * Says what marking an order not paid clears before the second press: the paid day, how it was paid and a due
 * day set by hand, and every open build task with whatever was typed on it. Once confirmed the dialog stays
 * until it is done; a refusal (work has started) shows in it. While Stripe holds the order's money
 * (`stripeHolds`) it says to refund it in Stripe first, and offers nothing but to keep it as paid.
 */
function ConfirmUnpay({ orderId, stripeHolds, onClose, guard }: { orderId: string; stripeHolds: boolean; onClose: () => void; guard: CloseGuard }) {
  const unpay = useAction(markOrderUnpaid, { onDone: onClose })
  useHoldOpen(guard, unpay.busy)
  return (
    <>
      <DialogBody>
        {stripeHolds ? (
          <Notice tone="danger">{STRIPE_HOLDS_PAYMENT}</Notice>
        ) : (
          <Text>The paid day and the due day are cleared. Its build tasks are removed.</Text>
        )}
        {unpay.message && <Notice tone="danger">{unpay.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={unpay.busy}>
          Keep as paid
        </Button>
        {!stripeHolds && (
          <ConfirmButton
            label="Not paid after all"
            confirmLabel="Mark not paid?"
            tone="plain"
            onConfirm={() => void unpay.run({ id: orderId })}
            busy={unpay.busy}
          />
        )}
      </DialogActions>
    </>
  )
}

/**
 * The order page's menu. A paid order can be marked not paid after all, asked first in a dialog (refused once
 * work has started, or while Stripe holds its money, said there). Any order not yet cancelled can be cancelled,
 * for good. Only an order not paid can be deleted, and not while Stripe holds a payment for it (`stripeHolds`:
 * money not all refunded; `clearing`: a bank payment on its way; `stripeWaiting`: a Stripe payment that has taken
 * nothing yet, such as one someone stopped waiting for). A cancelled order that was paid has nothing
 * left to offer, so no menu. What a cancel had to say (its label is still live) stays in its own dialog until
 * it is closed, menu or no menu: the page draws the order cancelled underneath it.
 */
export default function OrderActions({
  orderId,
  paid,
  cancelled,
  stripeHolds = false,
  clearing = false,
  stripeWaiting = false,
}: {
  orderId: string
  paid: boolean
  cancelled: boolean
  stripeHolds?: boolean
  clearing?: boolean
  stripeWaiting?: boolean
}) {
  const [asking, setAsking] = useState<'delete' | 'cancel' | 'unpay' | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const stop = () => setAsking(null)
  const { guard, requestClose } = useGuardedClose(stop)

  const items = [
    ...(paid && !cancelled ? [{ label: 'Not paid after all', onSelect: () => setAsking('unpay') }] : []),
    ...(!cancelled ? [{ label: 'Cancel order', tone: 'danger' as const, onSelect: () => setAsking('cancel') }] : []),
    ...(!paid && !stripeHolds && !clearing && !stripeWaiting ? [{ label: 'Delete order', tone: 'danger' as const, onSelect: () => setAsking('delete') }] : []),
  ]
  const note = (
    <Dialog open={said !== null} onClose={() => setSaid(null)} title="Order cancelled">
      <DialogBody>
        <Text>{said}</Text>
      </DialogBody>
      <DialogActions>
        <Button variant="primary" onClick={() => setSaid(null)}>
          OK
        </Button>
      </DialogActions>
    </Dialog>
  )
  if (items.length === 0) return said === null ? null : note
  return (
    <>
      <Menu label="Order actions" items={items} />
      {note}
      <Dialog open={asking === 'delete'} onClose={requestClose} title="Delete this order?">
        {asking === 'delete' && <ConfirmDelete orderId={orderId} onClose={stop} guard={guard} />}
      </Dialog>
      <Dialog open={asking === 'cancel'} onClose={requestClose} title="Cancel this order?">
        {asking === 'cancel' && (
          <ConfirmCancel
            orderId={orderId}
            onClose={stop}
            onNote={(text) => {
              setSaid(text)
              stop()
            }}
            guard={guard}
          />
        )}
      </Dialog>
      <Dialog open={asking === 'unpay'} onClose={requestClose} title="Mark this order not paid?">
        {asking === 'unpay' && <ConfirmUnpay orderId={orderId} stripeHolds={stripeHolds} onClose={stop} guard={guard} />}
      </Dialog>
    </>
  )
}
