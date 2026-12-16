import { compareDays, endOfWeek, type Day } from '@/kit/days'
import type { Repeat } from './repeat'

/** One task as every list, dialog and page reads it. */
export type TaskRow = {
  id: string
  title: string
  ownerId: string | null
  ownerName: string | null
  dueDay: Day | null
  notes: string
  projectId: string | null
  projectName: string | null
  /** The order whose project holds the task, or null. */
  orderId: string | null
  /** The order line whose build task this is, or null: such a task is the order's (it is not deleted, moved or repeated here). */
  buildItemId: string | null
  repeat: Repeat | null
  completedAt: string | null
}

export type TaskGroupKey = 'overdue' | 'today' | 'week' | 'later' | 'none'
export type TaskGroup = { key: TaskGroupKey; label: string; rows: TaskRow[]; tone?: 'danger' }

function groupOf(due: Day | null, today: Day, weekEnd: Day): TaskGroupKey {
  if (due === null) return 'none'
  const vsToday = compareDays(due, today)
  if (vsToday < 0) return 'overdue'
  if (vsToday === 0) return 'today'
  return compareDays(due, weekEnd) <= 0 ? 'week' : 'later'
}

function byDueThenTitle(a: TaskRow, b: TaskRow): number {
  if (a.dueDay !== b.dueDay) {
    if (a.dueDay === null) return 1
    if (b.dueDay === null) return -1
    return compareDays(a.dueDay, b.dueDay)
  }
  return a.title.localeCompare(b.title)
}

/**
 * Open tasks by time: Overdue, Today, This week (after today up to Sunday), Later, No date. Every group is
 * returned, empty ones too (the List leaves those out). Inside a group, by due day, then title.
 */
export function groupTasks(rows: TaskRow[], today: Day): TaskGroup[] {
  const groups: TaskGroup[] = [
    { key: 'overdue', label: 'Overdue', rows: [], tone: 'danger' },
    { key: 'today', label: 'Today', rows: [] },
    { key: 'week', label: 'This week', rows: [] },
    { key: 'later', label: 'Later', rows: [] },
    { key: 'none', label: 'No date', rows: [] },
  ]
  const weekEnd = endOfWeek(today)
  const byKey = new Map(groups.map((g) => [g.key, g]))
  for (const row of [...rows].sort(byDueThenTitle)) byKey.get(groupOf(row.dueDay, today, weekEnd))!.rows.push(row)
  return groups
}
