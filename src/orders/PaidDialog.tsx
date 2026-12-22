'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import DateField from '@/kit/DateField'
import type { Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { markOrderPaid } from './actions'
import { orderNumber } from './order'
import { HAND_PAID_VIAS, PAID_VIA_LABELS } from './rules'

type HandPaidVia = (typeof HAND_PAID_VIAS)[number]

const HOW = HAND_PAID_VIAS.map((via) => ({ value: via, label: PAID_VIA_LABELS[via] }))

/** The day it was paid (today unless changed) and how. While either differs from what it opened with, closing asks first. */
function PaidForm({ orderId, today, onClose, guard }: { orderId: string; today: Day; onClose: () => void; guard: CloseGuard }) {
  const [paidDay, setPaidDay] = useState<Day | null>(today)
  const [paidVia, setPaidVia] = useState<HandPaidVia | null>(null)
  const save = useAction(markOrderPaid, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: paidDay !== today || paidVia !== null, onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: orderId, paidDay, paidVia })
  }

  return (
    <form onSubmit={submit} onChange={stopAsking}>
      <DialogBody>
        <div className="grid grid-cols-2 gap-4">
          <DateField label="Paid on" name="paidDay" value={paidDay} onChange={setPaidDay} required error={save.fields.paidDay} />
          <Select label="How" name="paidVia" value={paidVia} options={HOW} onChange={setPaidVia} required error={save.fields.paidVia} />
        </div>
        <Text size="sm" tone="muted">
          This sets the due day. Each item to make gets a build task.
        </Text>
        {save.message && <Notice tone="danger">{save.message}</Notice>}
        {asking && !save.message && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
        ) : (
          <Button onClick={requestClose}>Cancel</Button>
        )}
        <Button variant="primary" type="submit" busy={save.busy}>
          Mark paid
        </Button>
      </DialogActions>
    </form>
  )
}

export const CLEARING_ASK = 'A bank payment is clearing. Mark it paid anyway?'

/**
 * Before the form, on an order with a bank payment clearing: whether to mark it paid anyway. If the bank payment
 * then succeeds, Stripe's money lands on an order already paid and the receipt flags it to refund.
 */
function ClearingAsk({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  return (
    <>
      <DialogBody>
        <Text>{CLEARING_ASK}</Text>
      </DialogBody>
      <DialogActions>
        <Button onClick={onNo}>Keep waiting</Button>
        <Button variant="primary" onClick={onYes}>
          Mark paid anyway
        </Button>
      </DialogActions>
    </>
  )
}

/** The dialog's inside, made fresh each time it opens: the question first while a bank payment is clearing, then the form. */
function PaidSteps({ orderId, today, clearing, onClose, guard }: { orderId: string; today: Day; clearing: boolean; onClose: () => void; guard: CloseGuard }) {
  const [asked, setAsked] = useState(!clearing)
  return asked ? <PaidForm orderId={orderId} today={today} onClose={onClose} guard={guard} /> : <ClearingAsk onYes={() => setAsked(true)} onNo={onClose} />
}

/**
 * Marks an order paid by hand: the day and how. Open while `open`. With a bank payment `clearing` it asks first
 * (CLEARING_ASK), and only then shows the form. With `number` its title names the order (the list, where it is
 * one of many).
 */
export default function PaidDialog({ orderId, number, today, clearing = false, open, onClose }: { orderId: string; number?: number; today: Day; clearing?: boolean; open: boolean; onClose: () => void }) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={open} onClose={requestClose} title={number === undefined ? 'Mark paid' : `Mark order ${orderNumber(number)} paid`}>
      {open && <PaidSteps orderId={orderId} today={today} clearing={clearing} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
