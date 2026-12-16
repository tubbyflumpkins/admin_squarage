'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import DateField from '@/kit/DateField'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import { addDays, compareDays, countDays, formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import TextLink from '@/kit/TextLink'
import TimeField from '@/kit/TimeField'
import Toggle from '@/kit/Toggle'
import type { TaskRow } from '@/tasks/groups'
import { deleteEvent, saveEvent } from './actions'
import { EVENT_REPEATS, type EventRepeat, type EventRow } from './occurrences'

type Option = { id: string; name: string }

const REPEAT_LABELS: Record<EventRepeat, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }
const repeatOptions = EVENT_REPEATS.map((r) => ({ value: r, label: REPEAT_LABELS[r] }))

/** The open projects, with the event's own (one since closed, say) kept in, so a save never drops it. */
function projectChoices(list: Option[], id: string | null, name: string | null): { value: string; label: string }[] {
  const all = id && !list.some((o) => o.id === id) ? [...list, { id, name: name ?? 'Unknown' }] : list
  return all.map((o) => ({ value: o.id, label: o.name }))
}

/** The form inside the dialog, made afresh for each event (or new day) it opens. */
function EventForm({
  event,
  day,
  today,
  tasks,
  projects,
  onClose,
  guard,
}: {
  event: EventRow | null
  day: Day
  today: Day
  tasks: TaskRow[]
  projects: Option[]
  onClose: () => void
  guard: CloseGuard
}) {
  const [title, setTitle] = useState(event?.title ?? '')
  const [allDay, setAllDay] = useState(event ? event.startTime === null : true)
  const [startDay, setStartDay] = useState<Day | null>(event?.startDay ?? day)
  const [endDay, setEndDay] = useState<Day | null>(event?.endDay ?? day)
  const [startTime, setStartTime] = useState<string | null>(event?.startTime ?? null)
  const [endTime, setEndTime] = useState<string | null>(event?.endTime ?? null)
  const [location, setLocation] = useState(event?.location ?? '')
  const [notes, setNotes] = useState(event?.notes ?? '')
  const [repeat, setRepeat] = useState<EventRepeat | null>(event?.repeat ?? null)
  const [repeatUntil, setRepeatUntil] = useState<Day | null>(event?.repeatUntil ?? null)
  const [projectId, setProjectId] = useState<string | null>(event?.projectId ?? null)
  const save = useAction(saveEvent, { onDone: onClose })
  const remove = useAction(deleteEvent, { onDone: onClose })
  // What a save would store differs from what the dialog opened with: times only count when not all day, and
  // Until only with a repeat, so All day flipped and flipped back is no change
  const [start] = useState(() => ({ title, allDay, startDay, endDay, startTime, endTime, location, notes, repeat, repeatUntil, projectId }))
  const timesOf = (on: boolean, from: string | null, to: string | null) => (on ? '' : `${from} ${to}`)
  const changed =
    title !== start.title ||
    allDay !== start.allDay ||
    startDay !== start.startDay ||
    endDay !== start.endDay ||
    timesOf(allDay, startTime, endTime) !== timesOf(start.allDay, start.startTime, start.endTime) ||
    location !== start.location ||
    notes !== start.notes ||
    repeat !== start.repeat ||
    (repeat === null ? null : repeatUntil) !== (start.repeat === null ? null : start.repeatUntil) ||
    projectId !== start.projectId
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })

  /** A new start moves the end with it, so the event keeps its length. */
  function changeStart(next: Day | null) {
    if (next !== null && startDay !== null && endDay !== null && compareDays(endDay, startDay) >= 0) setEndDay(addDays(next, countDays(startDay, endDay)))
    setStartDay(next)
  }

  function changeAllDay(on: boolean) {
    // A switch is a button: the form's change event never sees it
    stopAsking()
    setAllDay(on)
    if (!on && startTime === null && endTime === null) {
      setStartTime('09:00')
      setEndTime('10:00')
    }
  }

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void save.run({
      id: event?.id,
      title,
      // a cleared day is sent empty, and refused on its own field
      startDay: startDay ?? '',
      endDay: endDay ?? '',
      allDay,
      startTime: allDay ? null : startTime,
      endTime: allDay ? null : endTime,
      location,
      notes,
      repeat,
      repeatUntil: repeat === null ? null : repeatUntil,
      projectId,
    })
  }
  function confirmDelete() {
    if (!event) return
    save.clear()
    void remove.run({ id: event.id })
  }

  const error = (field: string) => save.fields[field]
  const failure = save.message ?? remove.message
  const projectTasks = projectId === null ? [] : tasks.filter((t) => t.projectId === projectId)

  return (
    <form onSubmit={submit} onChange={stopAsking}>
      <DialogBody>
        {event?.repeat && <Notice tone="neutral">This changes every repeat.</Notice>}
        <TextField label="Title" name="title" value={title} onChange={setTitle} required autoFocus error={error('title')} />
        <Toggle label="All day" checked={allDay} onChange={changeAllDay} />
        <div className="grid grid-cols-2 gap-4">
          <DateField label="Start day" name="startDay" value={startDay} onChange={changeStart} required error={error('startDay')} />
          {!allDay && <TimeField label="Start time" name="startTime" value={startTime} onChange={setStartTime} required error={error('startTime')} />}
          <DateField label="End day" name="endDay" value={endDay} onChange={setEndDay} required error={error('endDay')} />
          {!allDay && <TimeField label="End time" name="endTime" value={endTime} onChange={setEndTime} required error={error('endTime')} />}
          <Select label="Repeat" name="repeat" value={repeat} onChange={setRepeat} placeholder="Does not repeat" options={repeatOptions} error={error('repeat')} />
          {repeat !== null && <DateField label="Until" name="repeatUntil" value={repeatUntil} onChange={setRepeatUntil} error={error('repeatUntil')} />}
        </div>
        <TextField label="Location" name="location" value={location} onChange={setLocation} error={error('location')} />
        <Select
          label="Project"
          name="projectId"
          value={projectId}
          onChange={setProjectId}
          placeholder="No project"
          options={projectChoices(projects, event?.projectId ?? null, event?.projectName ?? null)}
          error={error('projectId')}
        />
        <TextField label="Notes" name="notes" value={notes} onChange={setNotes} multiline error={error('notes')} />
        {projectId !== null && (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-4">
              <Text size="sm" weight="medium">
                The project&apos;s open tasks
              </Text>
              <Text size="sm">
                <TextLink href={`/projects/${encodeURIComponent(projectId)}`}>Open the project</TextLink>
              </Text>
            </div>
            <List
              columns={[
                { key: 'title', render: (t) => t.title },
                { key: 'due', align: 'right', render: (t) => t.dueDay && <Text as="span" size="sm" tone="muted">{formatDay(t.dueDay, today)}</Text> },
              ]}
              rows={projectTasks}
              rowKey={(t) => t.id}
              dense
              empty={{ title: 'No open tasks.' }}
            />
          </div>
        )}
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
          {event && (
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

/**
 * An event, the whole series when it repeats, to change or delete; or a new one, all day on `day`. Open while
 * `open`. With a project, it lists that project's open tasks (from `tasks`, every open task) and links to it.
 */
export default function EventDialog({
  open,
  event,
  day,
  today,
  tasks,
  projects,
  onClose,
}: {
  open: boolean
  event: EventRow | null
  day: Day
  today: Day
  tasks: TaskRow[]
  projects: Option[]
  onClose: () => void
}) {
  // The dialog's own closes (Escape, the backdrop, its close button) ask the form first
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={open} onClose={requestClose} title={event ? 'Event' : 'New event'} width="w-[min(92vw,560px)]">
      {open && <EventForm key={event?.id ?? `new ${day}`} event={event} day={day} today={today} tasks={tasks} projects={projects} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
