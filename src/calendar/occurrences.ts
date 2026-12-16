import { addDays, addMonths, compareDays, countDays, daysBetween, type Day } from '@/kit/days'
import type { TaskRow } from '@/tasks/groups'

/** How an event repeats. The same four as the events table's check (`EVENT_REPEATS` in the schema). */
export const EVENT_REPEATS = ['daily', 'weekly', 'monthly', 'yearly'] as const
export type EventRepeat = (typeof EVENT_REPEATS)[number]

/** One event, a whole series when it repeats, as the calendar and its dialog read it. Both times null: all day. */
export type EventRow = {
  id: string
  title: string
  startDay: Day
  endDay: Day
  startTime: string | null
  endTime: string | null
  location: string
  notes: string
  repeat: EventRepeat | null
  repeatUntil: Day | null
  projectId: string | null
  projectName: string | null
  /** The order whose project holds the event, or null. */
  orderId: string | null
}

/** One line on a calendar day: an event (on each day it covers; `continues` after its first) or a task due. */
export type CalendarItem =
  | { kind: 'event'; id: string; title: string; day: Day; time: string | null; continues: boolean }
  | { kind: 'task'; id: string; title: string; day: Day; ownerName: string | null }

/** Never more occurrences than this from one call, however long the range. */
export const MAX_OCCURRENCES = 400

const STEP_DAYS = { daily: 1, weekly: 7 } as const
const STEP_MONTHS = { monthly: 1, yearly: 12 } as const

/** The start of the series' `n`th occurrence. Monthly and yearly aim for the first day's day of the month, clamped. */
function startOf(event: EventRow, repeat: EventRepeat, n: number): Day {
  return repeat === 'daily' || repeat === 'weekly' ? addDays(event.startDay, n * STEP_DAYS[repeat]) : addMonths(event.startDay, n * STEP_MONTHS[repeat])
}

/**
 * The event's occurrences that touch `from`..`to` (both included), each as long as the event. A repeat starts
 * no later than its Until day. Never more than 400.
 */
export function occurrencesBetween(event: EventRow, from: Day, to: Day): { startDay: Day; endDay: Day }[] {
  const length = countDays(event.startDay, event.endDay)
  const touches = (start: Day) => compareDays(start, to) <= 0 && compareDays(addDays(start, length), from) >= 0
  if (event.repeat === null) return touches(event.startDay) ? [{ startDay: event.startDay, endDay: event.endDay }] : []

  const repeat = event.repeat
  const last = event.repeatUntil !== null && compareDays(event.repeatUntil, to) < 0 ? event.repeatUntil : to
  // Daily and weekly skip straight to the first occurrence that can reach `from`; the months are few enough to walk
  let n = 0
  if (repeat === 'daily' || repeat === 'weekly') n = Math.max(0, Math.floor((countDays(event.startDay, from) - length) / STEP_DAYS[repeat]))
  const found: { startDay: Day; endDay: Day }[] = []
  for (let start = startOf(event, repeat, n); compareDays(start, last) <= 0 && found.length < MAX_OCCURRENCES; start = startOf(event, repeat, ++n)) {
    if (touches(start)) found.push({ startDay: start, endDay: addDays(start, length) })
  }
  return found
}

/** A day's order: all-day events (and the days after a timed event's first), then timed ones by start, then tasks. */
function rank(item: CalendarItem): [number, string] {
  if (item.kind === 'task') return [2, '']
  return item.time === null ? [0, ''] : [1, item.time]
}

function byDayThenOrder(a: CalendarItem, b: CalendarItem): number {
  if (a.day !== b.day) return compareDays(a.day, b.day)
  const [ra, ta] = rank(a)
  const [rb, tb] = rank(b)
  if (ra !== rb) return ra - rb
  if (ta !== tb) return ta < tb ? -1 : 1
  return a.title.localeCompare(b.title)
}

/**
 * What the calendar shows from `from` to `to`: each event on every day it covers (once a day, even when it
 * repeats more often than it lasts; its time only on its first day), and each open task due in the range.
 * By day, then all-day events, timed events by start, tasks.
 */
export function calendarItems(events: EventRow[], tasks: TaskRow[], from: Day, to: Day): CalendarItem[] {
  const items: CalendarItem[] = []
  for (const event of events) {
    const days = new Map<Day, boolean>() // day → continues
    for (const occurrence of occurrencesBetween(event, from, to)) {
      for (const day of daysBetween(occurrence.startDay, occurrence.endDay)) {
        if (compareDays(day, from) < 0 || compareDays(day, to) > 0) continue
        const continues = day !== occurrence.startDay
        days.set(day, (days.get(day) ?? true) && continues)
      }
    }
    for (const [day, continues] of days) {
      items.push({ kind: 'event', id: event.id, title: event.title, day, time: continues ? null : event.startTime, continues })
    }
  }
  for (const task of tasks) {
    if (task.completedAt !== null || task.dueDay === null) continue
    if (compareDays(task.dueDay, from) < 0 || compareDays(task.dueDay, to) > 0) continue
    items.push({ kind: 'task', id: task.id, title: task.title, day: task.dueDay, ownerName: task.ownerName })
  }
  return items.sort(byDayThenOrder)
}
