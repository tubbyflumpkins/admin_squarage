import 'server-only'
import { and, asc, eq, gte, isNotNull, lte, or, type SQL } from 'drizzle-orm'
import type { Role } from '@/auth/roles'
import { db } from '@/db'
import { events, orders, projects } from '@/db/schema'
import { addDays, compareDays, type Day } from '@/kit/days'
import { hiddenInOrderProject } from '@/orders/projectAccess'
import { listOpenTasks } from '@/tasks/queries'
import { calendarItems, occurrencesBetween, type CalendarItem, type EventRow } from './occurrences'

function database() {
  if (!db) throw new Error('No database: the calendar cannot be read.')
  return db
}

/**
 * Events as `viewer` may read them. An event in an order's project is, to a role that cannot see orders, its
 * title and its time: its place and notes are blanked in the read itself (`hiddenInOrderProject`).
 */
function rowsOf(where: SQL | undefined, viewer: Role): Promise<EventRow[]> {
  return database()
    .select({
      id: events.id,
      title: events.title,
      startDay: events.startDay,
      endDay: events.endDay,
      startTime: events.startTime,
      endTime: events.endTime,
      location: hiddenInOrderProject(events.location, events.projectId, viewer),
      notes: hiddenInOrderProject(events.notes, events.projectId, viewer),
      repeat: events.repeat,
      repeatUntil: events.repeatUntil,
      projectId: events.projectId,
      projectName: projects.name,
      orderId: orders.id,
    })
    .from(events)
    .leftJoin(projects, eq(projects.id, events.projectId))
    .leftJoin(orders, eq(orders.projectId, events.projectId))
    .where(where)
    .orderBy(asc(events.startDay), asc(events.title))
}

/**
 * Every event that may show from `from` to `to`: one that touches the range, and every series begun by its
 * end (`occurrencesBetween` finds which of its repeats do). Narrowed to one project when asked.
 */
export function listEvents(from: Day, to: Day, viewer: Role, projectId?: string): Promise<EventRow[]> {
  return rowsOf(
    and(
      lte(events.startDay, to),
      or(gte(events.endDay, from), isNotNull(events.repeat)),
      projectId !== undefined ? eq(events.projectId, projectId) : undefined,
    ),
    viewer,
  )
}

/** One event, the whole series; null when there is none with that id. */
export async function getEvent(id: string, viewer: Role): Promise<EventRow | null> {
  const [row] = await rowsOf(eq(events.id, id), viewer)
  return row ?? null
}

/** What the calendar shows from `from` to `to`: events on each day they cover, and open tasks due then. */
export async function listCalendarItems(from: Day, to: Day, viewer: Role): Promise<CalendarItem[]> {
  const [eventRows, tasks] = await Promise.all([listEvents(from, to, viewer), listOpenTasks({ viewer })])
  return calendarItems(eventRows, tasks, from, to)
}

/**
 * The events coming up from `from` (one under way counts, on `from`) to `to` (a year on, unless asked): each
 * once, on its next occurrence, so a weekly meeting is one line, not fifty. By day, all-day first, then by time.
 * Narrowed to one project, and cut to `limit`, when asked. Each says its project (the Projects page's cards sort them).
 */
export async function listUpcomingEvents(opts: { viewer: Role; projectId?: string; from: Day; to?: Day; limit?: number }): Promise<{ id: string; title: string; day: Day; time: string | null; projectId: string | null }[]> {
  const to = opts.to ?? addDays(opts.from, 366)
  const rows = await listEvents(opts.from, to, opts.viewer, opts.projectId)
  const upcoming = rows.flatMap((event) => {
    const [next] = occurrencesBetween(event, opts.from, to)
    if (!next) return []
    const underWay = compareDays(next.startDay, opts.from) < 0
    // one already under way has no start time left to show
    return [{ id: event.id, title: event.title, day: underWay ? opts.from : next.startDay, time: underWay ? null : event.startTime, projectId: event.projectId }]
  })
  upcoming.sort((a, b) => compareDays(a.day, b.day) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title))
  return opts.limit !== undefined ? upcoming.slice(0, opts.limit) : upcoming
}
