import { mapTodo, pastTaskFormLimits, type OldTodo } from './todos'

const users = [
  { id: 'u-dylan', name: 'Dylan Selden' },
  { id: 'u-thomas', name: 'Thomas' },
  { id: 'u-mateo', name: 'Mateo' },
]

const todo: OldTodo = {
  id: 'abc1234',
  title: 'Sand the legs',
  owner: 'Dylan',
  status: 'not_started',
  completed: false,
  dueDate: null,
  notes: null,
  createdAt: '2026-02-12T05:17:00Z',
  updatedAt: '2026-02-27T23:16:00Z',
}

function task(result: ReturnType<typeof mapTodo>) {
  if (!('task' in result)) throw new Error(`skipped: ${result.skip}`)
  return result.task
}

test('a due date stored at midnight UTC is that UTC day', () => {
  expect(task(mapTodo({ ...todo, dueDate: '2026-03-05T00:00:00Z' }, [], users)).dueDay).toBe('2026-03-05')
})

test('a due date stored at local noon (20:00 UTC) is that UTC day', () => {
  expect(task(mapTodo({ ...todo, dueDate: '2026-03-05T20:00:00Z' }, [], users)).dueDay).toBe('2026-03-05')
  expect(task(mapTodo({ ...todo, dueDate: '2026-05-29T19:00:00Z' }, [], users)).dueDay).toBe('2026-05-29')
})

test('no due date is no due day', () => {
  expect(task(mapTodo(todo, [], users)).dueDay).toBeNull()
})

test('an unreadable due date is skipped, never guessed', () => {
  expect(mapTodo({ ...todo, dueDate: 'soon' }, [], users)).toEqual({ skip: 'unreadable due date' })
})

test('the owner matches the first word of a user name, without case', () => {
  expect(task(mapTodo({ ...todo, owner: 'dylan' }, [], users)).ownerId).toBe('u-dylan')
  expect(task(mapTodo({ ...todo, owner: ' THOMAS ' }, [], users)).ownerId).toBe('u-thomas')
})

test('All, blank or no match is nobody', () => {
  expect(task(mapTodo({ ...todo, owner: 'All' }, [], users)).ownerId).toBeNull()
  expect(task(mapTodo({ ...todo, owner: '' }, [], users)).ownerId).toBeNull()
  expect(task(mapTodo({ ...todo, owner: 'Phil' }, [], users)).ownerId).toBeNull()
  expect(task(mapTodo({ ...todo, owner: 'Dylan Selden' }, [], users)).ownerId).toBeNull()
})

test('an owner whose first word two users share is nobody, and says so', () => {
  const twins = [...users, { id: 'u-dylan-2', name: 'Dylan Other' }]
  const result = mapTodo({ ...todo, owner: 'Dylan' }, [], twins)
  expect(task(result).ownerId).toBeNull()
  expect('ownerNote' in result && result.ownerNote).toMatch(/two or more people/)
})

test('two subtasks fold into the notes, in order, after a blank line', () => {
  const subtasks = [
    { text: 'Cut', completed: true },
    { text: 'Glue', completed: false },
  ]
  expect(task(mapTodo({ ...todo, notes: 'Walnut' }, subtasks, users)).notes).toBe('Walnut\n\n[x] Cut\n[ ] Glue')
})

test('subtasks with no notes are the notes alone', () => {
  expect(task(mapTodo(todo, [{ text: 'Cut\nclean', completed: false }], users)).notes).toBe('[ ] Cut clean')
})

test('no notes and no subtasks is empty notes', () => {
  expect(task(mapTodo(todo, [], users)).notes).toBe('')
})

test('a dead open to-do is skipped', () => {
  expect(mapTodo({ ...todo, status: 'dead' }, [], users)).toEqual({ skip: 'dead' })
})

test('a dead to-do that was completed is carried done', () => {
  expect(task(mapTodo({ ...todo, status: 'dead', completed: true }, [], users)).completedAt).toBe('2026-02-27T23:16:00.000Z')
})

test('status completed with completed false is open', () => {
  expect(task(mapTodo({ ...todo, status: 'completed' }, [], users)).completedAt).toBeNull()
})

test('a completed to-do is done at its updated_at; created and updated are kept', () => {
  const t = task(mapTodo({ ...todo, completed: true }, [], users))
  expect(t.completedAt).toBe('2026-02-27T23:16:00.000Z')
  expect(t.createdAt).toBe('2026-02-12T05:17:00.000Z')
  expect(t.updatedAt).toBe('2026-02-27T23:16:00.000Z')
})

test('a carried task never repeats, has no project and names its old row', () => {
  const t = task(mapTodo(todo, [], users))
  expect(t).toMatchObject({ legacyTodoId: 'abc1234', title: 'Sand the legs' })
  expect(t).not.toHaveProperty('repeat')
  expect(t).not.toHaveProperty('repeatOfId')
  expect(t).not.toHaveProperty('projectId')
})

test('a to-do with no title is skipped', () => {
  expect(mapTodo({ ...todo, title: '   ' }, [], users)).toEqual({ skip: 'no title' })
})

test('unreadable created or updated times are skipped', () => {
  expect(mapTodo({ ...todo, createdAt: 'x' }, [], users)).toEqual({ skip: 'unreadable created or updated time' })
  expect(mapTodo({ ...todo, updatedAt: '' }, [], users)).toEqual({ skip: 'unreadable created or updated time' })
})

test('a subtask with no text is left out, never a bare box', () => {
  const subtasks = [{ text: '  ', completed: true }, { text: 'Glue', completed: false }, { text: '', completed: false }]
  expect(task(mapTodo({ ...todo, notes: 'Walnut' }, subtasks, users)).notes).toBe('Walnut\n\n[ ] Glue')
  expect(task(mapTodo({ ...todo, notes: 'Walnut' }, [{ text: '', completed: true }], users)).notes).toBe('Walnut')
})

test('a title or notes past the task form limits is noted', () => {
  expect(pastTaskFormLimits({ title: 'x'.repeat(500), notes: 'y'.repeat(10_000) })).toEqual([])
  expect(pastTaskFormLimits({ title: 'x'.repeat(501), notes: 'y'.repeat(10_001) })).toEqual([
    "title over the form's 500 characters",
    "notes over the form's 10000 characters",
  ])
})
