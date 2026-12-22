'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import DateField from '@/kit/DateField'
import { compareDays, formatDay, type Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Steps from '@/kit/Steps'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { setOrderDueDay, setOrderStep } from './actions'
import { emailOrder } from './emailActions'
import type { Order, OrderStep, StepDays } from './order'
import StepDialogs, { type StepAsk } from './StepDialogs'
import { STEP_LABELS, STEP_RANK, asksFirst, nextStep, stepEmailOf, trackerOf, type StepEmail } from './steps'

type StatusOrder = Pick<Order, 'id' | 'number' | 'delivery' | 'step' | 'stepDays' | 'placedDay' | 'paidDay' | 'dueDay'> & { hasEmail: boolean }

/**
 * What the order has mailed the customer about the step it is at, as the page read it: `line` is what its row
 * says ("Customer emailed 12/17", "Customer email waiting", "Customer email failed") or null when none was
 * asked for, and `again` whether a press can still send it (none yet, or one that waits or failed).
 */
export type StepMail = { kind: StepEmail; line: string | null; again: boolean }

const EMAIL_SAYS: Record<StepEmail, string> = {
  in_production: 'Tells them the order is in production.',
  built: 'Tells them the order is built.',
  ready_for_pickup: 'Tells them the order is ready and asks them to pick a time.',
}

/** The one button for the usual next step, named for the step it sets. Three dots are added when it asks one thing first (asksFirst). */
export const NEXT_LABELS: Record<Exclude<OrderStep, 'placed'>, string> = {
  in_production: 'Mark in production',
  built: 'Mark built',
  shipped: 'Mark shipped',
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
 * usual next step. Moving forward to Shipped asks for the tracking first, and to Ready for pickup whether to
 * email the customer (StepDialogs). The row shows the pick while it saves and until the page's order comes
 * back, then whatever is stored; refused, it goes back and says why. On a paid order still being built, the day
 * to build it by sits beside the button, changed in place.
 *
 * No step mails by itself. At In production, Built or Ready for pickup, an order with an email address offers
 * the email about that step under the row (`mail`): a quiet button that asks before it sends, once per order;
 * once asked for, the line says what became of it and leads to the Emails tab.
 * The page leaves this card out of a cancelled order.
 */
export default function StatusCard({ order, today, mail = null }: { order: StatusOrder; today: Day; /** What the stored step's email has done so far; null when the page could not read it */ mail?: StepMail | null }) {
  const toast = useToast()
  const move = useAction(setOrderStep)
  const send = useAction(emailOrder, { onDone: (data) => toast.show(data.message === 'Sent.' ? 'Email sent.' : data.message) })
  // The pick, and the stored days it was made over: fresh ones mean the page's order came back
  const [picked, setPicked] = useState<{ step: OrderStep; over: StepDays } | null>(null)
  const [asking, setAsking] = useState<StepAsk['step'] | null>(null)
  const [changingDay, setChangingDay] = useState(false)
  const shown = picked && (move.busy || picked.over === order.stepDays) ? picked.step : order.step
  const next = nextStep(order.delivery, shown)

  async function choose(step: OrderStep) {
    if (step === shown) return
    if ((step === 'shipped' || step === 'ready_for_pickup') && asksFirst(shown, step, order.hasEmail)) return setAsking(step)
    setPicked({ step, over: order.stepDays })
    if (!(await move.run({ id: order.id, step }))) setPicked(null)
  }

  const steps = trackerOf({ ...order, step: shown }).map((step) => ({ key: step.key, label: STEP_LABELS[step.key], note: step.day ? formatDay(step.day, today) : undefined }))
  // The email is about the step that is stored, never one still saving; and only of an order that can be written to
  const offer = mail !== null && order.hasEmail && !move.busy && mail.kind === stepEmailOf(order.step) ? mail : null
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
                  {asksFirst(shown, next, order.hasEmail) && '...'}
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
        {offer !== null && (
          <div className="flex flex-wrap items-center gap-3">
            {offer.line !== null && (
              <Text as="span" size="sm" tone="muted">
                <TextLink href="/emails">{offer.line}</TextLink>
              </Text>
            )}
            {offer.again && (
              <>
                <ConfirmButton tone="plain" label={offer.line === null ? 'Email the customer' : 'Send it now'} confirmLabel="Send it?" busy={send.busy} onConfirm={() => void send.run({ id: order.id, kind: offer.kind })} />
                {offer.line === null && (
                  <Text as="span" size="sm" tone="muted">
                    {EMAIL_SAYS[offer.kind]}
                  </Text>
                )}
              </>
            )}
          </div>
        )}
        {send.message && <Notice tone="danger">{send.message}</Notice>}
      </div>
      <StepDialogs asking={asking ? { step: asking, order: { id: order.id, number: order.number, hasEmail: order.hasEmail, tracks: order.paidDay !== null } } : null} onClose={() => setAsking(null)} />
    </Card>
  )
}
