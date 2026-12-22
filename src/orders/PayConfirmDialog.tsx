'use client'

import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import { formatMoney } from '@/kit/money'
import Text from '@/kit/Text'
import { PAY_WAY_WORDS } from './list'
import { orderNumber } from './order'
import type { HAND_PAID_VIAS } from './rules'

/** A payment picked on the list that could not be taken back: the order, what it comes to, and the way picked. */
export type PayAsk = { id: string; number: number; totalCents: number; via: (typeof HAND_PAID_VIAS)[number] }

/**
 * Asked once before the list marks an order paid when that could not be undone (payIsFinal, rules.ts: Not paid
 * after all would be refused straight after). It says the order, the whole amount as the list shows it and the
 * way picked. Focus starts on Cancel, so a slip of the keyboard (a menu opened, an arrow, Enter, Enter) pays
 * nothing. It saves nothing itself: `onConfirm` hands the payment back to the list, which saves it as any other.
 */
export default function PayConfirmDialog({ asking, onCancel, onConfirm }: { asking: PayAsk | null; onCancel: () => void; onConfirm: (asked: PayAsk) => void }) {
  return (
    <Dialog open={asking !== null} onClose={onCancel} title={asking ? `Mark order ${orderNumber(asking.number)} paid?` : ''}>
      {asking && (
        <>
          <DialogBody>
            <Text>
              {formatMoney(asking.totalCents, { cents: 'auto' })} {PAY_WAY_WORDS[asking.via]}. This cannot be undone here.
            </Text>
          </DialogBody>
          <DialogActions>
            <Button onClick={onCancel} autoFocus>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => onConfirm(asking)}>
              Mark paid
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  )
}
