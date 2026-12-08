'use client'

import { useRef, useState, type FormEvent, type SyntheticEvent } from 'react'
import Button from '@/kit/Button'
import DateField from '@/kit/DateField'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import type { Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import TextField from '@/kit/TextField'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { deleteTask, updateTask } from './actions'
import type { TaskRow } from './groups'
import { REPEATS, REPEAT_LABELS, type Repeat } from './repeat'

type Option = { id: string; name: string }

/** The list's choices, with the task's own (a project since closed, say) kept in, so a save never drops it. */
function choices(list: Option[], id: string | null, name: string | null): { value: string; label: string }[] {
  const all = id && !list.some((o) => o.id === id) ? [...list, { id, name: name ?? 'Unknown' }] : list
  return all.map((o) => ({ value: o.id, label: o.name }))
}

const repeatOptions = REPEATS.map((r) => ({ value: r, label: REPEAT_LABELS[r] }))

type Failure = { message: string; fields?: Record<string, string> }
const UNREACHABLE: Failure = { message: 'That did not save. Try again.' }

/** The form inside the dialog, made afresh for each task it opens. */
function TaskForm({ task, people, projects, onClose, guard }: { task: TaskRow; people: Option[]; projects: Option[]; onClose: () => void; guard: CloseGuard }) {
  const [title, setTitle] = useState(task.title)
  const [ownerId, setOwnerId] = useState(task.ownerId)
  const [dueDay, setDueDay] = useState<Day | null>(task.dueDay)
  const [repeat, setRepeat] = useState<Repeat | null>(task.repeat)
  const [projectId, setProjectId] = useState(task.projectId)
  const [notes, setNotes] = useState(task.notes)
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  // Delete takes two presses: the first arms it ("Delete for good?"), anything else in the dialog disarms it
  const [armed, setArmed] = useState(false)
  const deleteBox = useRef<HTMLDivElement>(null)
  const disarmUnlessDelete = (e: SyntheticEvent) => {
    if (armed && !(e.target instanceof Node && deleteBox.current?.contains(e.target))) setArmed(false)
  }
  const changed =
    title !== task.title || ownerId !== task.ownerId || dueDay !== task.dueDay || repeat !== task.repeat || projectId !== task.projectId || notes !== task.notes
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose, onAsk: () => setArmed(false) })

  async function run(which: 'save' | 'delete', action: () => Promise<{ ok: true } | ({ ok: false } & Failure)>) {
    setBusy(which)
    setFailure(null)
    let result: Awaited<ReturnType<typeof action>>
    try {
      result = await action()
    } catch {
      result = { ok: false, ...UNREACHABLE }
    }
    setBusy(null)
    if (result.ok) onClose()
    else setFailure({ message: result.message, fields: result.fields })
  }

  function save(e: FormEvent) {
    e.preventDefault()
    void run('save', () => updateTask({ id: task.id, title, ownerId, dueDay, notes, projectId, repeat }))
  }

  const error = (field: string) => failure?.fields?.[field]

  return (
    <form
      onSubmit={save}
      onChange={() => {
        setArmed(false)
        stopAsking()
      }}
      onPointerDown={disarmUnlessDelete}
      onFocus={disarmUnlessDelete}
      onKeyDown={(e) => {
        // Escape first puts Delete back; only then does it close the dialog
        if (armed && e.key === 'Escape') {
          e.stopPropagation()
          setArmed(false)
        }
      }}
    >
      <DialogBody>
        <TextField label="Title" name="title" value={title} onChange={setTitle} required autoFocus error={error('title')} />
        <div className="grid grid-cols-2 gap-4">
          <Select label="Owner" name="ownerId" value={ownerId} onChange={setOwnerId} placeholder="Nobody" options={choices(people, task.ownerId, task.ownerName)} error={error('ownerId')} />
          <DateField label="Due" name="dueDay" value={dueDay} onChange={setDueDay} error={error('dueDay')} />
          <Select label="Repeat" name="repeat" value={repeat} onChange={setRepeat} placeholder="Does not repeat" options={repeatOptions} error={error('repeat')} />
          <Select label="Project" name="projectId" value={projectId} onChange={setProjectId} placeholder="No project" options={choices(projects, task.projectId, task.projectName)} error={error('projectId')} />
        </div>
        <TextField label="Notes" name="notes" value={notes} onChange={setNotes} multiline error={error('notes')} />
        {failure && <Notice tone="danger">{failure.message}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={busy === 'save'}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={busy === 'save'}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          <div ref={deleteBox} className="mr-auto">
            <Button
              variant="danger"
              busy={busy === 'delete'}
              disabled={busy === 'save'}
              onClick={() => (armed ? void run('delete', () => deleteTask({ id: task.id })) : setArmed(true))}
            >
              {armed ? 'Delete for good?' : 'Delete'}
            </Button>
          </div>
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={busy === 'save'} disabled={busy === 'delete'}>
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
