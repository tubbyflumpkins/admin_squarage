/**
 * One old to-do (the old admin's `todos` row and its `subtasks`) as a new task, or the reason it is not carried.
 * Pure: the users are handed in, and the new row's id is made where it is written. Times come in as ISO strings
 * read from the old zoneless timestamps, which hold UTC wall clock (the old admin wrote Dates through drizzle).
 */
import { TASK_NOTES_MAX, TASK_TITLE_MAX } from '@/tasks/limits'

/** An old `todos` row, as the carry-over reads it. Times: ISO, UTC. */
export type OldTodo = {
  id: string
  title: string
  owner: string
  status: string
  completed: boolean
  dueDate: string | null
  notes: string | null
  createdAt: string
  updatedAt: string
}

/** One of the to-do's subtasks, in the order they were made. */
export type OldSubtask = { text: string; completed: boolean }

/** A user, by id and name only. */
export type Person = { id: string; name: string }

/**
 * The new task. Never a repeat, never `repeat_of_id`, no project: a carried task can never be taken for the
 * unedited next copy of a repeating series. Instants are ISO strings.
 */
export type NewTask = {
  title: string
  ownerId: string | null
  dueDay: string | null
  notes: string
  completedAt: string | null
  legacyTodoId: string
  createdAt: string
  updatedAt: string
}

export type TodoOutcome = { skip: string } | { task: NewTask; ownerNote?: string }

function instant(value: string | null): string | null {
  if (!value) return null
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/**
 * The owner text against the first word of each user's name, without case. "All", blank or no match is nobody.
 * The sales carry-over matches `--owner` with it too.
 */
export function ownerOf(owner: string, users: readonly Person[]): { ownerId: string | null; ownerNote?: string } {
  const wanted = owner.trim().toLowerCase()
  if (wanted === '' || wanted === 'all') return { ownerId: null }
  const matches = users.filter((u) => (u.name.trim().split(/\s+/)[0] ?? '').toLowerCase() === wanted)
  if (matches.length > 1) return { ownerId: null, ownerNote: 'owner matches two or more people, so nobody' }
  return { ownerId: matches[0]?.id ?? null }
}

/** The notes, then a blank line and one line per subtask: `[x] text` or `[ ] text`. A sale's notes are folded the same way. */
export function notesOf(notes: string | null, subtasks: readonly OldSubtask[]): string {
  const own = (notes ?? '').trimEnd()
  // A subtask with no text says nothing: it is left out, never folded as a bare box
  const lines = subtasks
    .map((s) => ({ text: s.text.replace(/\s+/g, ' ').trim(), completed: s.completed }))
    .filter((s) => s.text !== '')
    .map((s) => `${s.completed ? '[x]' : '[ ]'} ${s.text}`)
    .join('\n')
  if (lines === '') return own
  return own === '' ? lines : `${own}\n\n${lines}`
}

export function mapTodo(todo: OldTodo, subtasks: readonly OldSubtask[], users: readonly Person[]): TodoOutcome {
  const title = todo.title.trim()
  if (title === '') return { skip: 'no title' }
  if (todo.status === 'dead' && !todo.completed) return { skip: 'dead' }
  const createdAt = instant(todo.createdAt)
  const updatedAt = instant(todo.updatedAt)
  if (!createdAt || !updatedAt) return { skip: 'unreadable created or updated time' }
  let dueDay: string | null = null
  if (todo.dueDate !== null) {
    const due = instant(todo.dueDate)
    if (!due) return { skip: 'unreadable due date' }
    // The UTC date: the old admin stored local noon (19:00 or 20:00 UTC) or, from its phone picker, midnight UTC
    dueDay = due.slice(0, 10)
  }
  const { ownerId, ownerNote } = ownerOf(todo.owner, users)
  const task: NewTask = {
    title,
    ownerId,
    dueDay,
    notes: notesOf(todo.notes, subtasks),
    completedAt: todo.completed ? updatedAt : null,
    legacyTodoId: todo.id,
    createdAt,
    updatedAt,
  }
  return ownerNote ? { task, ownerNote } : { task }
}

/**
 * What the task form would refuse in a carried task, so it could not be saved unchanged in the app: a title or
 * notes past the form's limits (`src/tasks/limits.ts`). The row still carries; the dry run notes it.
 */
export function pastTaskFormLimits(task: Pick<NewTask, 'title' | 'notes'>): string[] {
  const notes: string[] = []
  if (task.title.length > TASK_TITLE_MAX) notes.push(`title over the form's ${TASK_TITLE_MAX} characters`)
  if (task.notes.length > TASK_NOTES_MAX) notes.push(`notes over the form's ${TASK_NOTES_MAX} characters`)
  return notes
}
