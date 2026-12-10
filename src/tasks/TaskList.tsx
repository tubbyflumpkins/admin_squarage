'use client'

import { useState } from 'react'
import CheckCircle from '@/kit/CheckCircle'
import { formatDay, type Day } from '@/kit/days'
import List, { type ListColumn } from '@/kit/List'
import PersonChip from '@/kit/PersonChip'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { completeTask, reopenTask } from './actions'
import { groupTasks, type TaskRow } from './groups'
import TaskDialog from './TaskDialog'

type Option = { id: string; name: string }

/**
 * Tasks as the kit's List, grouped by time unless `grouped` is false. The circle checks an open task off (or,
 * for a done one, opens it again): the row leaves at once, and comes back with a toast if that did not save.
 * Pressing a row opens the task in a dialog. A task in an order's project shows the order's label, a link to the
 * order for someone who can open orders (`canOpenOrders`) and plain text for anyone else; for anyone else such a
 * row does not open (its notes were never read for them), and its circle still checks it off.
 */
export default function TaskList({
  rows,
  today,
  people,
  projects,
  canOpenOrders,
  showOwner = false,
  showProject = false,
  dense = false,
  grouped = true,
  empty,
}: {
  rows: TaskRow[]
  today: Day
  people: Option[]
  projects: Option[]
  canOpenOrders: boolean
  showOwner?: boolean
  showProject?: boolean
  dense?: boolean
  grouped?: boolean
  empty: { title: string; hint?: string }
}) {
  const toast = useToast()
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<TaskRow | null>(null)

  // A row stays hidden only until the list it left comes back without it: should it return later (reopened
  // in another tab, say), it shows again
  const [seenRows, setSeenRows] = useState(rows)
  if (rows !== seenRows) {
    setSeenRows(rows)
    setLeaving((now) => new Set([...now].filter((id) => rows.some((row) => row.id === id))))
  }

  function setLeavingOne(id: string, on: boolean) {
    setLeaving((now) => {
      const next = new Set(now)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  async function toggle(row: TaskRow) {
    setLeavingOne(row.id, true)
    // callAction, not useAction: two rows can be checked off in quick succession
    const result = await callAction(row.completedAt ? reopenTask : completeTask, { id: row.id })
    if (!result.ok) {
      setLeavingOne(row.id, false)
      toast.show(result.message, 'danger')
    }
  }

  const shown = rows.filter((row) => !leaving.has(row.id))
  const columns: ListColumn<TaskRow>[] = [
    { key: 'title', render: (row) => row.title },
    ...(showProject
      ? [
          {
            key: 'project',
            render: (row: TaskRow) =>
              row.projectName && (
                <Text as="span" size="sm" tone="muted">
                  {row.orderId !== null && canOpenOrders ? <TextLink href={`/orders/${row.orderId}`}>{row.projectName}</TextLink> : row.projectName}
                </Text>
              ),
          },
        ]
      : []),
    {
      key: 'due',
      align: 'right',
      render: (row) => row.dueDay && <Text as="span" size="sm" tone="muted">{formatDay(row.dueDay, today)}</Text>,
    },
    ...(showOwner ? [{ key: 'owner', render: (row: TaskRow) => <PersonChip name={row.ownerName} /> }] : []),
  ]

  return (
    <>
      <List
        columns={columns}
        {...(grouped ? { groups: groupTasks(shown, today) } : { rows: shown })}
        rowKey={(row) => row.id}
        onRowSelect={setSelected}
        // An order's task is its title, label, owner, day and tick to someone who cannot open orders: no dialog
        canSelect={(row) => row.orderId === null || canOpenOrders}
        leading={(row) => (
          <CheckCircle checked={row.completedAt !== null} onChange={() => void toggle(row)} label={row.title} />
        )}
        dense={dense}
        empty={empty}
      />
      <TaskDialog task={selected} people={people} projects={projects} onClose={() => setSelected(null)} />
    </>
  )
}
