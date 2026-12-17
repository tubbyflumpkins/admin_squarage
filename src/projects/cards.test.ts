import type { TaskRow } from '@/tasks/groups'
import { projectCards } from './cards'

const today = '2026-12-17'

function task(id: string, projectId: string | null, dueDay: string | null, ownerName: string | null = null): TaskRow {
  return { id, title: `Task ${id}`, ownerId: null, ownerName, dueDay, notes: '', projectId, projectName: null, orderId: null, buildItemId: null, repeat: null, completedAt: null }
}
const event = (id: string, projectId: string | null, day: string) => ({ id, title: `Event ${id}`, day, time: null, projectId })

test('each project gets its own next three events and next three open tasks, in the order they came, the overdue ones marked', () => {
  const projects = [
    { id: 'a', name: 'Pop-up', openTasks: 4 },
    { id: 'b', name: 'Shelves', openTasks: 0 },
  ]
  const tasks = [task('1', 'a', '2026-12-10', 'Dylan Selden'), task('2', 'x', '2026-12-11'), task('3', 'a', '2026-12-20'), task('4', 'a', '2026-12-21'), task('5', 'a', null)]
  const events = [event('e1', 'a', '2026-12-18'), event('e2', null, '2026-12-18'), event('e3', 'a', '2026-12-19'), event('e4', 'a', '2026-12-22'), event('e5', 'a', '2027-01-02')]
  const [popUp, shelves] = projectCards(projects, tasks, events, today)
  expect(popUp.events.map((e) => e.id)).toEqual(['e1', 'e3', 'e4'])
  expect(popUp.openTasks).toBe(4)
  expect(popUp.tasks.map((t) => [t.id, t.overdue])).toEqual([
    ['1', true],
    ['3', false],
    ['4', false],
  ])
  expect(popUp.tasks[0].ownerName).toBe('Dylan Selden')
  expect(shelves).toEqual({ id: 'b', name: 'Shelves', events: [], openTasks: 0, tasks: [] })
})

test('a task due today is not overdue, and one with no day never is', () => {
  const [card] = projectCards([{ id: 'a', name: 'A', openTasks: 2 }], [task('1', 'a', today), task('2', 'a', null)], [], today)
  expect(card.tasks.map((t) => t.overdue)).toEqual([false, false])
})
