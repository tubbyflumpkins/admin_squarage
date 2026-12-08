import 'server-only'
import { and, asc, eq, gte, isNotNull, lte, or, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import { events, projects } from '@/db/schema'
import { addDays, compareDays, type Day } from '@/kit/days'
import { listOpenTasks } from '@/tasks/queries'
import { calendarItems, occurrencesBetween, type CalendarItem, type EventRow } from './occurrences'

function database() {
  if (!db) throw new Error('No database: the calendar cannot be read.')
  return db
}

const columns = {
  id: events.id,
  title: events.title,
  startDay: events.startDay,
  endDay: events.endDay,
  startTime: events.startTime,
  endTime: events.endTime,
  location: events.location,
  notes: events.notes,
  repeat: events.repeat,
  repeatUntil: events.repeatUntil,
  projectId: events.projectId,
  projectName: projects.name,
}

function rowsOf(where: SQL | undefined): Promise<EventRow[]> {
  return database()
    .select(columns)
    .from(events)
    .leftJoin(projects, eq(projects.id, events.projectId))
    .where(where)
    .orderBy(asc(events.startDay), asc(events.title))
}

/**
 * Every event that may show from `from` to `to`: one that touches the range, and every series begun by its
 * end (`occurrencesBetween` finds which of its repeats do). Narrowed to one project when asked.
 */
export function listEvents(from: Day, to: Day, projectId?: string): Promise<EventRow[]> {
  return rowsOf(
    and(
      lte(events.startDay, to),
      or(gte(events.endDay, from), isNotNull(events.repeat)),
      projectId !== undefined ? eq(events.projectId, projectId) : undefined,
    ),
  )
}

/** One event, the whole series; null when there is none with that id. */
export async function getEvent(id: string): Promise<EventRow | null> {
  const [row] = await rowsOf(eq(events.id, id))
  return row ?? null
}

/** What the calendar shows from `from` to `to`: events on each day they cover, and open tasks due then. */
export async function listCalendarItems(from: Day, to: Day): Promise<CalendarItem[]> {
  const [eventRows, tasks] = await Promise.all([listEvents(from, to), listOpenTasks()])
  return calendarItems(eventRows, tasks, from, to)
}

/**
 * Every occurrence from `from` (one under way counts, on `from`) to `to` (a year on, unless asked), by day,
 * all-day first, then by time. Narrowed to one project, and cut to `limit`, when asked.
 */
export async function listUpcomingEvents(opts: { projectId?: string; from: Day; to?: Day; limit?: number }): Promise<{ id: string; title: string; day: Day; time: string | null }[]> {
  const to = opts.to ?? addDays(opts.from, 366)
  const rows = await listEvents(opts.from, to, opts.projectId)
  const upcoming = rows.flatMap((event) =>
    occurrencesBetween(event, opts.from, to).map((o) => ({
      id: event.id,
      title: event.title,
      day: compareDays(o.startDay, opts.from) < 0 ? opts.from : o.startDay,
      // an occurrence already under way has no start time left to show
      time: compareDays(o.startDay, opts.from) < 0 ? null : event.startTime,
    })),
  )
  upcoming.sort((a, b) => compareDays(a.day, b.day) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title))
  return opts.limit !== undefined ? upcoming.slice(0, opts.limit) : upcoming
}
