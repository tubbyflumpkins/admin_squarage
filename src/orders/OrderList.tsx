'use client'

import { useState } from 'react'
import type { Day } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Pill from '@/kit/Pill'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { setOrderStep } from './actions'
import { MONEY_LABELS, MONEY_TONES, groupsFor, rowNote, stepChoices, type ListTab } from './list'
import { orderNumber, type OrderStep, type OrderSummary } from './order'
import StepDialogs, { type StepAsk } from './StepDialogs'
import { asksFirst } from './steps'

/** A step picked in a row: shown while its save runs, and after it until the page's rows come back. */
type Picked = { step: OrderStep; busy: boolean; rows: readonly OrderSummary[] }

const EMPTY: Record<ListTab, { title: string; hint?: string }> = {
  open: { title: 'No open orders.', hint: 'Type one in with New order.' },
  unpaid: { title: 'No unpaid orders.' },
  done: { title: 'No orders done yet.' },
  cancelled: { title: 'No cancelled orders.' },
}


/**
 * One tab of the Orders list. Open and Unpaid are grouped by step, Done and Cancelled are one group each (an
 * empty group is not drawn). A row says the order's number, the customer, its lines in a few words, the total,
 * its money (a pill when it is not simply paid) and the day that matters next, and it opens the order. At its
 * end is the order's step, a select that saves as it is picked; "Shipped..." asks for the tracking first. A
 * cancelled order has no step to set.
 */
export default function OrderList({ rows, tab, today }: { rows: readonly OrderSummary[]; tab: ListTab; today: Day }) {
  const toast = useToast()
  const [picks, setPicks] = useState<ReadonlyMap<string, Picked>>(new Map())
  const [asking, setAsking] = useState<StepAsk | null>(null)

  /** What the row shows: the pick while it saves and until fresh rows arrive, then whatever is stored. */
  function stepOf(row: OrderSummary): OrderStep {
    const pick = picks.get(row.id)
    return pick && (pick.busy || pick.rows === rows) ? pick.step : row.step
  }

  /** Puts `to` where the row's pick is (or takes it away, for null), but only while the row still holds `from`: a row picked again belongs to the later pick. */
  function setPick(id: string, from: Picked | null, to: Picked | null) {
    setPicks((now) => {
      if (from && now.get(id) !== from) return now
      const next = new Map(now)
      if (to) next.set(id, to)
      else next.delete(id)
      return next
    })
  }

  async function choose(row: OrderSummary, step: OrderStep) {
    if (step === stepOf(row)) return
    if ((step === 'shipped' || step === 'ready_for_pickup') && asksFirst(stepOf(row), step, row.hasEmail)) return setAsking({ step, order: { id: row.id, number: row.number, hasEmail: row.hasEmail, tracks: row.paidDay !== null } })
    const picked: Picked = { step, busy: true, rows }
    setPick(row.id, null, picked)
    // callAction, not useAction: two rows can be set in quick succession
    const result = await callAction(setOrderStep, { id: row.id, step })
    setPick(row.id, picked, result.ok ? { ...picked, busy: false } : null)
    if (!result.ok) toast.show(result.message, 'danger')
  }

  return (
    <>
      <List
        columns={[
          {
            key: 'number',
            width: 'max-content',
            render: (row) => (
              <Text as="span" tone="muted" numeric>
                <span className="sr-only">Order</span> {orderNumber(row.number)}
              </Text>
            ),
          },
          { key: 'customer', width: '1fr', render: (row) => row.customerName },
          {
            key: 'items',
            width: '2fr',
            render: (row) => <Text as="span" size="sm" tone="muted">{row.itemsLine || 'No items yet'}</Text>,
          },
          { key: 'total', align: 'right', render: (row) => <Text as="span" numeric>{formatMoney(row.totalCents, { cents: 'auto' })}</Text> },
          {
            key: 'money',
            // Simply paid is said quietly: the pills are for the orders whose money needs a look
            render: (row) => (row.money === 'paid' ? <Text as="span" size="sm" tone="muted">Paid</Text> : <Pill tone={MONEY_TONES[row.money]}>{MONEY_LABELS[row.money]}</Pill>),
          },
          {
            key: 'note',
            align: 'right',
            render: (row) => {
              const note = rowNote({ ...row, step: stepOf(row) }, today)
              return <Text as="span" size="sm" tone={note.late ? 'danger' : 'muted'}>{note.text}</Text>
            },
          },
        ]}
        groups={groupsFor(tab, rows)}
        rowKey={(row) => row.id}
        rowHref={(row) => `/orders/${row.id}`}
        trailing={(row) =>
          row.cancelled ? null : (
            <div className="w-44">
              <Select
                label={`Status of order ${orderNumber(row.number)}`}
                hideLabel
                hideEmpty
                compact
                value={stepOf(row)}
                options={stepChoices(row.delivery, (step) => asksFirst(stepOf(row), step, row.hasEmail))}
                onChange={(step) => step && void choose(row, step)}
              />
            </div>
          )
        }
        empty={EMPTY[tab]}
      />
      <StepDialogs asking={asking} onClose={() => setAsking(null)} />
    </>
  )
}
