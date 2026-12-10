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
import { deleteOrder } from './actions'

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

/**
 * The order page's menu. Only an order not paid can be deleted (a paid one is cancelled instead, in a later
 * stage), so with nothing to offer there is no menu.
 */
export default function OrderActions({ orderId, paid }: { orderId: string; paid: boolean }) {
  const [deleting, setDeleting] = useState(false)
  const stop = () => setDeleting(false)
  const { guard, requestClose } = useGuardedClose(stop)
  if (paid) return null
  return (
    <>
      <Menu label="Order actions" items={[{ label: 'Delete order', tone: 'danger', onSelect: () => setDeleting(true) }]} />
      <Dialog open={deleting} onClose={requestClose} title="Delete this order?">
        {deleting && <ConfirmDelete orderId={orderId} onClose={stop} guard={guard} />}
      </Dialog>
    </>
  )
}
