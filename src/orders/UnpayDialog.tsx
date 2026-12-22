'use client'

import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { STRIPE_HOLDS_PAYMENT } from '@/payments/rules'
import { markOrderUnpaid } from './actions'
import { orderNumber } from './order'

/**
 * Says what marking an order not paid clears before the second press: the paid day, how it was paid and a due
 * day set by hand, and every open build task with whatever was typed on it. Once confirmed the dialog stays
 * until it is done; a refusal (work has started) shows in it. While Stripe holds the order's money
 * (`stripeHolds`) it says to refund it first (Refund, on the Receipt card), and offers nothing but to keep it as paid.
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
 * Not paid after all, asked first: the order page's menu opens it, and so does a row's money tag on the list.
 * Open while `open`. With `number` its title names the order (the list, where it is one of many).
 */
export default function UnpayDialog({ orderId, number, stripeHolds = false, open, onClose }: { orderId: string; number?: number; stripeHolds?: boolean; open: boolean; onClose: () => void }) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={open} onClose={requestClose} title={number === undefined ? 'Mark this order not paid?' : `Mark order ${orderNumber(number)} not paid?`}>
      {open && <ConfirmUnpay orderId={orderId} stripeHolds={stripeHolds} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
