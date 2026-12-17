'use client'

import { useState } from 'react'
import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import Pill from '@/kit/Pill'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { setItemState } from './actions'
import { itemLabel, orderNumber, type ItemState } from './order'
import type { ScheduleRow } from './queries'
import { STATE_LABELS, isOverdue, scheduleChoices, stateLabel } from './rules'

/** A state picked in a row: shown while its save runs, and after it until the page's rows come back. */
type Picked = { state: ItemState; busy: boolean; toMake: readonly ScheduleRow[]; delivered: readonly ScheduleRow[] }

/**
 * The Schedule: every line that has to be made, then the ones delivered lately. A row says whose it is (and
 * opens the order), what and how many, when it was bought and when it is to be built by (in the to-do list's
 * overdue colour once that day is past and the line is not built), and where its build stands: a select of To
 * build, Building and Built that saves as it is picked. The line's build task follows the state (setItemState),
 * and the order's step follows its lines. Delivered is not picked here: it is the order's step. A line from
 * stock, and one delivered, say their state in words. A line of an order Stripe refunded in full stays, with a
 * Refunded pill: a person decides whether to stop it.
 */
export default function ScheduleList({ toMake, delivered, today }: { toMake: readonly ScheduleRow[]; delivered: readonly ScheduleRow[]; today: Day }) {
  const toast = useToast()
  const [picks, setPicks] = useState<ReadonlyMap<string, Picked>>(new Map())

  /** What the row shows: the pick while it saves and until fresh rows arrive, then whatever is stored. */
  function stateOf(row: ScheduleRow): ItemState {
    const pick = picks.get(row.itemId)
    return pick && (pick.busy || (pick.toMake === toMake && pick.delivered === delivered)) ? pick.state : row.state
  }

  /**
   * Puts `to` where the row's pick is (or takes the pick away, for null), but only while the row still holds
   * `from`: a row picked again while its first save runs belongs to the later pick, and the first save's answer
   * must not take it. `from` null starts a pick, whatever the row held.
   */
  function setPick(itemId: string, from: Picked | null, to: Picked | null) {
    setPicks((now) => {
      if (from && now.get(itemId) !== from) return now
      const next = new Map(now)
      if (to) next.set(itemId, to)
      else next.delete(itemId)
      return next
    })
  }

  async function choose(row: ScheduleRow, state: ItemState) {
    const picked: Picked = { state, busy: true, toMake, delivered }
    setPick(row.itemId, null, picked)
    // callAction, not useAction: two rows can be set in quick succession
    const result = await callAction(setItemState, { id: row.itemId, state })
    setPick(row.itemId, picked, result.ok ? { ...picked, busy: false } : null)
    if (!result.ok) toast.show(result.message, 'danger')
  }

  return (
    <List
      columns={[
        { key: 'customer', header: 'Customer', width: '1fr', render: (row) => row.customerName },
        {
          key: 'item',
          header: 'Item',
          width: '2fr',
          render: (row) => (
            <span className="flex items-center gap-2">
              <span className="truncate">{itemLabel(row)}</span>
              {row.fromStock && <Pill>From stock</Pill>}
              {row.refunded && <Pill>Refunded</Pill>}
            </span>
          ),
        },
        { key: 'bought', header: 'Bought', render: (row) => <Text as="span" size="sm" tone="muted">{formatDay(row.paidDay, today)}</Text> },
        {
          key: 'due',
          header: 'Build by',
          render: (row) => (
            <Text as="span" size="sm" tone={isOverdue({ state: stateOf(row), dueDay: row.dueDay }, today) ? 'danger' : 'muted'}>
              {formatDay(row.dueDay, today)}
            </Text>
          ),
        },
      ]}
      groups={[
        { key: 'toMake', label: 'To make', rows: toMake },
        { key: 'delivered', label: 'Delivered', rows: delivered },
      ]}
      rowKey={(row) => row.itemId}
      rowHref={(row) => `/orders/${row.orderId}`}
      trailing={(row) => {
        const line = { fromStock: row.fromStock, state: stateOf(row) }
        const choices = scheduleChoices(line)
        return (
          <div className="w-36">
            {choices.length === 0 ? (
              // Delivered, or from stock: nothing to pick here. Handing over is the order's own step
              <Text as="span" size="sm" tone="muted">{stateLabel(line)}</Text>
            ) : (
              <Select
                label={`State of ${itemLabel(row)}, order ${orderNumber(row.orderNumber)}`}
                hideLabel
                hideEmpty
                compact
                value={line.state}
                options={choices.map((state) => ({ value: state, label: STATE_LABELS[state] }))}
                onChange={(state) => state && void choose(row, state)}
              />
            )}
          </div>
        )
      }}
      showHeader
      empty={{ title: 'Nothing to make.' }}
    />
  )
}
