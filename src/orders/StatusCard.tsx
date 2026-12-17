'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import DateField from '@/kit/DateField'
import { compareDays, formatDay, type Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Steps from '@/kit/Steps'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { setOrderDueDay, setOrderStep } from './actions'
import type { Order, OrderStep, StepDays } from './order'
import ShippedDialog from './ShippedDialog'
import { STEP_LABELS, STEP_RANK, asksFirst, nextStep, trackerOf } from './steps'

type StatusOrder = Pick<Order, 'id' | 'number' | 'delivery' | 'step' | 'stepDays' | 'placedDay' | 'paidDay' | 'dueDay'> & { hasEmail: boolean }

/** The one button for the usual next step, named for the step it sets. Three dots: it asks one thing first. */
export const NEXT_LABELS: Record<Exclude<OrderStep, 'placed'>, string> = {
  in_production: 'Mark in production',
  built: 'Mark built',
  shipped: 'Mark shipped...',
  ready_for_pickup: 'Mark ready for pickup',
  delivered: 'Mark delivered',
  picked_up: 'Mark picked up',
}

/**
 * The build-by day, changed in place: a date field with its own Save (a browser's date input hands on every
 * half-typed date, so nothing saves until asked). The open build tasks move with it.
 */
function BuildByForm({ orderId, dueDay, onClose }: { orderId: string; dueDay: Day; onClose: () => void }) {
  const [day, setDay] = useState<Day | null>(dueDay)
  const save = useAction(setOrderDueDay, { onDone: onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (day === dueDay) onClose()
    else void save.run({ id: orderId, dueDay: day })
  }

  return (
    <form onSubmit={submit} className="flex items-end gap-2">
      <div className="w-44">
        <DateField label="Build by" name="dueDay" value={day} onChange={setDay} required error={save.fields.dueDay ?? save.message ?? undefined} />
      </div>
      <Button size="sm" type="submit" busy={save.busy}>
        Save
      </Button>
      <Button size="sm" onClick={onClose} disabled={save.busy}>
        Cancel
      </Button>
    </form>
  )
}

/**
 * Where the order stands, and how it moves: its delivery's steps in a row, each with the day it was reached.
 * A step pressed is saved at once, forward or back, and so is the one button under the row, which sets the
 * usual next step. Moving forward to Shipped asks for the tracking first (ShippedDialog). The row shows the
 * pick while it saves and until the page's order comes back, then whatever is stored; refused, it goes back and
 * says why. On a paid order still being built, the day to build it by sits beside the button, changed in place.
 * The page leaves this card out of a cancelled order.
 */
export default function StatusCard({ order, today }: { order: StatusOrder; today: Day }) {
  const move = useAction(setOrderStep)
  // The pick, and the stored days it was made over: fresh ones mean the page's order came back
  const [picked, setPicked] = useState<{ step: OrderStep; over: StepDays } | null>(null)
  const [shipping, setShipping] = useState(false)
  const [changingDay, setChangingDay] = useState(false)
  const shown = picked && (move.busy || picked.over === order.stepDays) ? picked.step : order.step
  const next = nextStep(order.delivery, shown)

  async function choose(step: OrderStep) {
    if (step === shown) return
    if (asksFirst(shown, step)) return setShipping(true)
    setPicked({ step, over: order.stepDays })
    if (!(await move.run({ id: order.id, step }))) setPicked(null)
  }

  const steps = trackerOf({ ...order, step: shown }).map((step) => ({ key: step.key, label: STEP_LABELS[step.key], note: step.day ? formatDay(step.day, today) : undefined }))
  const building = order.paidDay !== null && order.dueDay !== null && STEP_RANK[shown] < STEP_RANK.built ? order.dueDay : null
  return (
    <Card title="Status">
      <div className="flex flex-col gap-4">
        <Steps label="Status of the order" steps={steps} current={shown} onPick={(step) => void choose(step)} disabled={move.busy} />
        {(next !== null || building !== null) && (
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-4">
            <div>
              {next !== null && next !== 'placed' && (
                <Button variant={order.paidDay !== null ? 'primary' : 'secondary'} onClick={() => void choose(next)} busy={move.busy}>
                  {NEXT_LABELS[next]}
                </Button>
              )}
            </div>
            {building !== null &&
              (changingDay ? (
                <BuildByForm orderId={order.id} dueDay={building} onClose={() => setChangingDay(false)} />
              ) : (
                <div className="flex items-center gap-3">
                  <Text as="span" size="sm" tone={compareDays(building, today) < 0 ? 'danger' : 'muted'}>
                    Build by {formatDay(building, today)}
                  </Text>
                  <Button size="sm" onClick={() => setChangingDay(true)}>
                    Change
                  </Button>
                </div>
              ))}
          </div>
        )}
        {move.message && <Notice tone="danger">{move.message}</Notice>}
      </div>
      <ShippedDialog order={shipping ? { id: order.id, number: order.number, hasEmail: order.hasEmail } : null} onClose={() => setShipping(false)} />
    </Card>
  )
}
