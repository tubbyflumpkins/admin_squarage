'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import DateField from '@/kit/DateField'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import type { Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { addTask, deleteTask, updateTask } from './actions'
import type { TaskRow } from './groups'
import { REPEATS, REPEAT_LABELS, type Repeat } from './repeat'

type Option = { id: string; name: string }

/** The list's choices, with the task's own (a project since closed, say) kept in, so a save never drops it. */
function choices(list: Option[], id: string | null, name: string | null): { value: string; label: string }[] {
  const all = id && !list.some((o) => o.id === id) ? [...list, { id, name: name ?? 'Unknown' }] : list
  return all.map((o) => ({ value: o.id, label: o.name }))
}

const repeatOptions = REPEATS.map((r) => ({ value: r, label: REPEAT_LABELS[r] }))

/** What a task added from the dialog was saved with: enough for the list to find it, or say where it went. */
export type AddedTask = { id: string; ownerId: string | null; projectId: string | null }

/**
 * The form inside the dialog, made afresh for each task it opens. An order's build task (`buildItemId`) is the
 * order's: it says so, and has no Project, no Repeat and no Delete (it goes when its item is marked From stock
 * on the order; the actions hold the same rule). A new task (`onAdded` given) is added on Save, and has no
 * Delete.
 */
function TaskForm({
  task,
  people,
  projects,
  onClose,
  guard,
  onAdded,
}: {
  task: TaskRow
  people: Option[]
  projects: Option[]
  onClose: () => void
  guard: CloseGuard
  onAdded?: (added: AddedTask) => void
}) {
  const [title, setTitle] = useState(task.title)
  const [ownerId, setOwnerId] = useState(task.ownerId)
  const [dueDay, setDueDay] = useState<Day | null>(task.dueDay)
  const [repeat, setRepeat] = useState<Repeat | null>(task.repeat)
  const [projectId, setProjectId] = useState(task.projectId)
  const [notes, setNotes] = useState(task.notes)
  const isNew = onAdded !== undefined
  const update = useAction(updateTask, { onDone: onClose })
  // The values of the render whose Save ran: what was added
  const add = useAction(addTask, {
    onDone: (data) => {
      onAdded?.({ id: data.id, ownerId, projectId })
      onClose()
    },
  })
  const save = isNew ? add : update
  const remove = useAction(deleteTask, { onDone: onClose })
  // What it opened with, kept: a fresher row from the page is not an unsaved change
  const [start] = useState(() => ({ title, ownerId, dueDay, repeat, projectId, notes }))
  const changed =
    title !== start.title || ownerId !== start.ownerId || dueDay !== start.dueDay || repeat !== start.repeat || projectId !== start.projectId || notes !== start.notes
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    if (isNew) void add.run({ title, ownerId, dueDay, notes, projectId, repeat })
    else void update.run({ id: task.id, title, ownerId, dueDay, notes, projectId, repeat })
  }
  function confirmDelete() {
    save.clear()
    void remove.run({ id: task.id })
  }

  const error = (field: string) => save.fields[field]
  const failure = save.message ?? remove.message
  const build = task.buildItemId !== null

  return (
    <form onSubmit={submit} onChange={stopAsking}>
      <DialogBody>
        {build && (
          <Text size="sm" tone="muted">
            Build task for {task.projectName}
          </Text>
        )}
        <TextField label="Title" name="title" value={title} onChange={setTitle} required autoFocus error={error('title')} />
        <div className="grid grid-cols-2 gap-4">
          <Select label="Owner" name="ownerId" value={ownerId} onChange={setOwnerId} placeholder="Nobody" options={choices(people, task.ownerId, task.ownerName)} error={error('ownerId')} />
          <DateField label="Due" name="dueDay" value={dueDay} onChange={setDueDay} error={error('dueDay')} />
          {!build && (
            <>
              <Select label="Repeat" name="repeat" value={repeat} onChange={setRepeat} placeholder="Does not repeat" options={repeatOptions} error={error('repeat')} />
              <Select label="Project" name="projectId" value={projectId} onChange={setProjectId} placeholder="No project" options={choices(projects, task.projectId, task.projectName)} error={error('projectId')} />
            </>
          )}
        </div>
        <TextField label="Notes" name="notes" value={notes} onChange={setNotes} multiline error={error('notes')} />
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          {!build && !isNew && (
            <div className="mr-auto">
              <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={confirmDelete} busy={remove.busy} disabled={save.busy} />
            </div>
          )}
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy}>
            Save
          </Button>
        </DialogActions>
      )}
    </form>
  )
}

/** A task, all of it, to change or delete. Open while `task` is set. */
export default function TaskDialog({
  task,
  people,
  projects,
  onClose,
}: {
  task: TaskRow | null
  people: Option[]
  projects: Option[]
  onClose: () => void
}) {
  // The dialog's own closes (Escape, the backdrop, its close button) ask the form first
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={task !== null} onClose={requestClose} title="Task" width="w-[min(92vw,520px)]">
      {task && <TaskForm key={task.id} task={task} people={people} projects={projects} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}

/** What a new task starts with: the place's owner and project, and the project's name when the place knows it. */
export type NewTaskDefaults = { ownerId?: string; projectId?: string; projectName?: string }

/** What the Project picker says for a default project that is on no list it was given (a done project, an order's). */
const THIS_PROJECT = 'This project'

/**
 * A task not saved yet: the place's owner and project, nothing else. The project's name is the one the place
 * passed, else the list's, else "This project" (a done project or an order's is not in the open list).
 */
function blankTask(defaults: NewTaskDefaults, people: Option[], projects: Option[]): TaskRow {
  const ownerId = defaults.ownerId ?? null
  const projectId = defaults.projectId ?? null
  return {
    id: '',
    title: '',
    ownerId,
    ownerName: people.find((p) => p.id === ownerId)?.name ?? null,
    dueDay: null,
    notes: '',
    projectId,
    projectName: projectId === null ? null : (defaults.projectName ?? projects.find((p) => p.id === projectId)?.name ?? THIS_PROJECT),
    orderId: null,
    buildItemId: null,
    repeat: null,
    completedAt: null,
  }
}

/**
 * The same dialog, empty, for a new task: the owner and project of the place it was opened from already set
 * (`defaults`), everything else as the person sets it. Save adds it and hands `onAdded` what it was saved with.
 * Open while `open`; each opening starts blank (the form is drawn only while open).
 */
export function NewTaskDialog({
  open,
  defaults,
  people,
  projects,
  onClose,
  onAdded,
}: {
  open: boolean
  defaults: NewTaskDefaults
  people: Option[]
  projects: Option[]
  onClose: () => void
  onAdded: (added: AddedTask) => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={open} onClose={requestClose} title="New task" width="w-[min(92vw,520px)]">
      {open && (
        <TaskForm task={blankTask(defaults, people, projects)} people={people} projects={projects} onClose={onClose} guard={guard} onAdded={onAdded} />
      )}
    </Dialog>
  )
}
