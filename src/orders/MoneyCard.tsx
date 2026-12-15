'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import DateField from '@/kit/DateField'
import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Facts from '@/kit/Facts'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { stopWaitingForPayment } from '@/payments/actions'
import { strayPayment, stripeDifference } from '@/payments/rules'
import { saveOrderMoney, setOrderDueDay } from './actions'
import { totalsOf } from './money'
import type { Order } from './order'
import PaidDialog from './PaidDialog'
import { paidLine } from './rules'

type Money = Pick<
  Order,
  | 'id' | 'items' | 'shippingCents' | 'taxCents' | 'paidDay' | 'paidVia' | 'dueDay' | 'cancelled'
  | 'paymentPendingAt' | 'stripePaidCents' | 'stripePaidAt' | 'refundedCents'
>

const amount = (cents: number) => <Text as="span" numeric>{formatMoney(cents, { cents: 'always' })}</Text>

/** Shipping and tax, as a real form (MoneyField needs one). While either differs from what it opened with, closing asks first. */
function MoneyForm({ order, onClose, guard }: { order: Money; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState(() => ({ shippingCents: order.shippingCents as number | null, taxCents: order.taxCents as number | null }))
  const [form, setForm] = useState(start)
  const save = useAction(saveOrderMoney, { onDone: onClose })
  const changed = form.shippingCents !== start.shippingCents || form.taxCents !== start.taxCents
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const set = (key: 'shippingCents' | 'taxCents') => (cents: number | null) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: cents }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: order.id, shippingCents: form.shippingCents ?? 0, taxCents: form.taxCents ?? 0 })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <div className="grid grid-cols-2 gap-4">
          <MoneyField label="Shipping" name="shipping" cents={form.shippingCents} onChange={set('shippingCents')} error={save.fields.shippingCents} />
          <MoneyField label="Tax" name="tax" cents={form.taxCents} onChange={set('taxCents')} error={save.fields.taxCents} />
        </div>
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
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * The due day, changed in place: a date field on the card with its own Save (a browser's date input hands on
 * every half-typed date, so nothing saves until asked). The open build tasks move with it.
 */
function DueDayForm({ orderId, dueDay, onClose }: { orderId: string; dueDay: Day; onClose: () => void }) {
  const [day, setDay] = useState<Day | null>(dueDay)
  const save = useAction(setOrderDueDay, { onDone: onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (day === dueDay) onClose()
    else void save.run({ id: orderId, dueDay: day })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DateField label="Due day" name="dueDay" value={day} onChange={setDay} required error={save.fields.dueDay} />
      {save.message && !save.fields.dueDay && <Notice tone="danger">{save.message}</Notice>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" busy={save.busy}>
          Save
        </Button>
        <Button size="sm" onClick={onClose} disabled={save.busy}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const STOP_WAITING_ASK = 'Stop waiting for this bank payment? If it arrives later, the order is still marked paid.'

/**
 * Stop waiting, beside Mark paid on an order whose bank payment is clearing: a quiet button that asks first in a
 * dialog (STOP_WAITING_ASK). Confirmed, the order no longer reads clearing; a refusal shows in the dialog.
 */
function StopWaiting({ orderId }: { orderId: string }) {
  const [asking, setAsking] = useState(false)
  const close = () => setAsking(false)
  const stop = useAction(stopWaitingForPayment, { onDone: close })
  return (
    <>
      <Button onClick={() => setAsking(true)}>Stop waiting</Button>
      <Dialog open={asking} onClose={() => !stop.busy && close()} title="Stop waiting">
        {asking && (
          <>
            <DialogBody>
              <Text>{STOP_WAITING_ASK}</Text>
              {stop.message && <Notice tone="danger">{stop.message}</Notice>}
            </DialogBody>
            <DialogActions>
              <Button onClick={close} disabled={stop.busy}>
                Keep waiting
              </Button>
              <Button onClick={() => void stop.run({ id: orderId })} busy={stop.busy}>
                Stop waiting
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </>
  )
}

/**
 * The order's money: the lines added up, shipping, tax and the total; Edit opens shipping and tax. Under them,
 * whether it is paid. Not paid, the one primary button marks it paid (asking first while a bank payment is
 * clearing, when a quiet Stop waiting sits beside it). Paid, it says when and how ("Dec 5 by Stripe"), what Stripe refunded of its payment, and when it is
 * due, with the due day changed in place. A cancelled order offers neither. Money Stripe took that is not
 * the order's payment (strayPayment: paid another way, or cancelled) and not yet all refunded is said in red,
 * with what is still to refund once part of it was: a person refunds it in Stripe. On an order Stripe paid, an
 * amount other than the total is said there too (stripeDifference).
 */
export default function MoneyCard({ order, today }: { order: Money; today: Day }) {
  const [open, setOpen] = useState(false)
  const [paying, setPaying] = useState(false)
  const [changingDue, setChangingDue] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  const totals = totalsOf(order)
  // Paid and due are set together, or neither is
  const paid = order.paidDay !== null && order.dueDay !== null ? { paidDay: order.paidDay, dueDay: order.dueDay } : null
  const stray = strayPayment(order)
  const differs = stripeDifference(order)
  // A refund of the order's own Stripe payment; a stray payment's refund is the stray line's to say
  const refunded = order.paidVia === 'stripe' && !order.cancelled && (order.refundedCents ?? 0) > 0 ? (order.refundedCents ?? 0) : null
  const clearing = order.paidDay === null && order.paymentPendingAt !== null
  const strayOn = order.stripePaidAt ? ` on ${formatDay(dayOfInstant(order.stripePaidAt), today)}` : ''
  return (
    <Card title="Money" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <div className="flex flex-col gap-4">
        <Facts
          rows={[
            { label: 'Subtotal', value: amount(totals.subtotalCents) },
            { label: 'Shipping', value: amount(totals.shippingCents) },
            { label: 'Tax', value: amount(totals.taxCents) },
            { label: 'Total', value: <Text as="span" weight="medium" numeric>{formatMoney(totals.totalCents, { cents: 'always' })}</Text> },
            ...(paid ? [{ label: 'Paid', value: paidLine(paid.paidDay, order.paidVia, today) }] : []),
            ...(refunded !== null ? [{ label: 'Refunded', value: amount(refunded) }] : []),
            ...(paid ? [{ label: 'Due', value: formatDay(paid.dueDay, today) }] : []),
          ]}
        />
        {stray && (
          <Text tone="danger">
            Stripe took {formatMoney(stray.takenCents, { cents: 'always' })}
            {strayOn}.{' '}
            {stray.refundedCents > 0 ? `${formatMoney(stray.leftCents, { cents: 'always' })} is still to refund.` : 'Refund it in Stripe.'}
          </Text>
        )}
        {differs && (
          <Text tone="danger">
            Stripe took {formatMoney(differs.takenCents, { cents: 'always' })}. The order&apos;s total is {formatMoney(differs.totalCents, { cents: 'always' })}.
          </Text>
        )}
        {paid && !order.cancelled && changingDue && <DueDayForm orderId={order.id} dueDay={paid.dueDay} onClose={() => setChangingDue(false)} />}
        {paid && !order.cancelled && !changingDue && (
          <div>
            <Button size="sm" onClick={() => setChangingDue(true)}>
              Change due day
            </Button>
          </div>
        )}
        {!paid && !order.cancelled && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => setPaying(true)}>
              Mark paid
            </Button>
            {clearing && <StopWaiting orderId={order.id} />}
          </div>
        )}
      </div>
      <Dialog open={open} onClose={requestClose} title="Shipping and tax">
        {open && <MoneyForm order={order} onClose={close} guard={guard} />}
      </Dialog>
      <PaidDialog orderId={order.id} today={today} clearing={clearing} open={paying} onClose={() => setPaying(false)} />
    </Card>
  )
}
