'use client'

import { useEffect, useRef, useState } from 'react'
import Button from '@/kit/Button'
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
import TaskDialog, { NewTaskDialog, type AddedTask } from './TaskDialog'

type Option = { id: string; name: string }
type AddDefaults = { ownerId?: string; projectId?: string }

/** How long a task just added stays marked in the list. */
const MARK_MS = 4000

/** What the toast says once a task is added: where it went, when that is not this list (another owner on Mine, another project on a project's page). */
function addedMessage(added: AddedTask, defaults: AddDefaults, people: Option[], projects: Option[]): string {
  if (defaults.ownerId !== undefined && added.ownerId !== defaults.ownerId) {
    const owner = people.find((p) => p.id === added.ownerId)?.name.split(' ')[0]
    return owner ? `Task added for ${owner}.` : 'Task added with no owner.'
  }
  if (defaults.projectId !== undefined && added.projectId !== defaults.projectId) {
    const project = projects.find((p) => p.id === added.projectId)?.name
    return project ? `Task added to ${project}.` : 'Task added with no project.'
  }
  return 'Task added.'
}

/** Whether a task saved with these values belongs on the list opened with these defaults. */
function belongsHere(added: AddedTask, defaults: AddDefaults): boolean {
  return (defaults.ownerId === undefined || added.ownerId === defaults.ownerId) && (defaults.projectId === undefined || added.projectId === defaults.projectId)
}

/**
 * Tasks as the kit's List, grouped by time unless `grouped` is false. The circle checks an open task off (or,
 * for a done one, opens it again): the row leaves at once, and comes back with a toast if that did not save.
 * Pressing a row opens the task in a dialog. A task in an order's project shows the order's label, a link to the
 * order for someone who can open orders (`canOpenOrders`) and plain text for anyone else; for anyone else such a
 * row does not open (its notes were never read for them), and its circle still checks it off.
 *
 * With `addDefaults` an Add task button sits above the list: it opens the task dialog empty, with the place's
 * owner and project set. Once saved, the task shows where its due day puts it, marked for a moment and
 * scrolled into view; one that belongs on another list says where it went in the toast.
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
  addDefaults,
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
  /** The owner and project a task added here starts with; left out, the list has no Add task button. */
  addDefaults?: AddDefaults
}) {
  const toast = useToast()
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<TaskRow | null>(null)
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState<string | null>(null)
  const wrap = useRef<HTMLDivElement>(null)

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

  // The task just added, once the refreshed list holds it: into view, marked for a moment
  const present = added !== null && shown.some((row) => row.id === added)
  useEffect(() => {
    if (!present) return
    wrap.current?.querySelector<HTMLElement>('[data-marked]')?.scrollIntoView?.({ block: 'nearest' })
    const timer = setTimeout(() => setAdded(null), MARK_MS)
    return () => clearTimeout(timer)
  }, [present])

  function onAdded(task: AddedTask) {
    if (!addDefaults) return
    toast.show(addedMessage(task, addDefaults, people, projects))
    setAdded(belongsHere(task, addDefaults) ? task.id : null)
  }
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
    <div ref={wrap}>
      {addDefaults && (
        <div className={dense ? 'mb-3' : 'mb-6'}>
          <Button size={dense ? 'sm' : 'md'} onClick={() => setAdding(true)}>
            Add task
          </Button>
        </div>
      )}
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
        markedKey={present ? added : null}
      />
      <TaskDialog task={selected} people={people} projects={projects} onClose={() => setSelected(null)} />
      {addDefaults && (
        <NewTaskDialog open={adding} defaults={addDefaults} people={people} projects={projects} onClose={() => setAdding(false)} onAdded={onAdded} />
      )}
    </div>
  )
}
