'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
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
        <Text>Its items, to-dos, links and notes go with it.</Text>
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

/** Says cancelling is final before the second press. Once confirmed the dialog stays until the order is cancelled. */
function ConfirmCancel({ orderId, onClose, guard }: { orderId: string; onClose: () => void; guard: CloseGuard }) {
  const cancel = useAction(cancelOrder, { onDone: onClose })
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
 * The order page's menu. A paid order can be marked not paid after all (refused once work has started, said in
 * a toast). Any order not yet cancelled can be cancelled, for good. Only an order not paid can be deleted. A
 * cancelled order that was paid has nothing left to offer, so no menu.
 */
export default function OrderActions({ orderId, paid, cancelled }: { orderId: string; paid: boolean; cancelled: boolean }) {
  const toast = useToast()
  const [asking, setAsking] = useState<'delete' | 'cancel' | null>(null)
  const stop = () => setAsking(null)
  const { guard, requestClose } = useGuardedClose(stop)

  async function unpay() {
    const result = await callAction(markOrderUnpaid, { id: orderId })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  const items = [
    ...(paid && !cancelled ? [{ label: 'Not paid after all', onSelect: () => void unpay() }] : []),
    ...(!cancelled ? [{ label: 'Cancel order', tone: 'danger' as const, onSelect: () => setAsking('cancel') }] : []),
    ...(!paid ? [{ label: 'Delete order', tone: 'danger' as const, onSelect: () => setAsking('delete') }] : []),
  ]
  if (items.length === 0) return null
  return (
    <>
      <Menu label="Order actions" items={items} />
      <Dialog open={asking === 'delete'} onClose={requestClose} title="Delete this order?">
        {asking === 'delete' && <ConfirmDelete orderId={orderId} onClose={stop} guard={guard} />}
      </Dialog>
      <Dialog open={asking === 'cancel'} onClose={requestClose} title="Cancel this order?">
        {asking === 'cancel' && <ConfirmCancel orderId={orderId} onClose={stop} guard={guard} />}
      </Dialog>
    </>
  )
}
