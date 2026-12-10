import 'server-only'
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { occurrencesBetween } from '@/calendar/occurrences'
import { db } from '@/db'
import { events, orders, projectLinks, projects } from '@/db/schema'
import { addDays, compareDays, todayInStudio, type Day } from '@/kit/days'

function database() {
  if (!db) throw new Error('No database: the projects cannot be read.')
  return db
}

export type ProjectSummary = { id: string; name: string; nextDay: Day | null; openTasks: number; doneAt: string | null }

export type Project = {
  id: string
  name: string
  notes: string
  doneAt: string | null
  links: { id: string; label: string; url: string }[]
  /** The order that owns this project, or null: an order's project is the order's, and never listed here. */
  orderId: string | null
}

// The next date: the earliest due day of the project's open tasks (overdue ones included), or of its events
// that do not repeat and have not ended (one under way counts as today). Repeating events are added in
// TypeScript (`nextRepeatDays`): their next day is `occurrencesBetween`'s, never worked out in SQL.
// `projects.id` is written out: drizzle renders a column of a one-table select unqualified ("id"), which
// inside these subqueries would be the task's own id.
function nextDayOf(today: Day) {
  return sql<string | null>`least(
    (select min(t.due_day) from tasks t where t.project_id = projects.id and t.completed_at is null),
    (select min(greatest(e.start_day, ${today}::date)) from events e where e.project_id = projects.id and e.repeat is null and e.end_day >= ${today}::date)
  )::text`
}
// An order's project is the order's: it is on no list and in no picker. `projects.id` written out, as above
const notAnOrdersProject = sql`not exists (select 1 from orders o where o.project_id = projects.id)`
const openTasks = sql<number>`(select count(*)::int from tasks t where t.project_id = projects.id and t.completed_at is null)`

/** How far ahead a repeating event's next day is looked for. */
const LOOK_AHEAD_DAYS = 366

/** The next day of each project's repeating events, from today (one under way counts as today). */
async function nextRepeatDays(projectIds: string[], today: Day): Promise<Map<string, Day>> {
  const next = new Map<string, Day>()
  if (projectIds.length === 0) return next
  const rows = await database()
    .select({
      id: events.id, title: events.title, startDay: events.startDay, endDay: events.endDay, startTime: events.startTime, endTime: events.endTime,
      location: events.location, notes: events.notes, repeat: events.repeat, repeatUntil: events.repeatUntil, projectId: events.projectId,
    })
    .from(events)
    .where(and(inArray(events.projectId, projectIds), isNotNull(events.repeat)))
  for (const row of rows) {
    const [first] = occurrencesBetween({ ...row, projectName: null, orderId: null }, today, addDays(today, LOOK_AHEAD_DAYS))
    if (!first || row.projectId === null) continue
    const day = compareDays(first.startDay, today) < 0 ? today : first.startDay
    const known = next.get(row.projectId)
    if (known === undefined || compareDays(day, known) < 0) next.set(row.projectId, day)
  }
  return next
}

/**
 * Open projects by their next date (none last), then name; done ones newest first. Each with its next date
 * and how many of its tasks are left.
 */
export async function listProjects(status: 'open' | 'done'): Promise<ProjectSummary[]> {
  const today = todayInStudio()
  const nextDay = nextDayOf(today)
  const rows = await database()
    .select({ id: projects.id, name: projects.name, nextDay, openTasks, doneAt: projects.doneAt })
    .from(projects)
    .where(and(status === 'open' ? isNull(projects.doneAt) : isNotNull(projects.doneAt), notAnOrdersProject))
    .orderBy(...(status === 'open' ? [sql`${nextDay} asc nulls last`, asc(projects.name)] : [desc(projects.doneAt), asc(projects.name)]))
  const summaries = rows.map((row) => ({ ...row, openTasks: Number(row.openTasks), doneAt: row.doneAt ? row.doneAt.toISOString() : null }))
  if (status === 'done') return summaries
  const repeats = await nextRepeatDays(summaries.map((s) => s.id), today)
  const merged = summaries.map((s) => {
    const repeat = repeats.get(s.id)
    return repeat !== undefined && (s.nextDay === null || compareDays(repeat, s.nextDay) < 0) ? { ...s, nextDay: repeat } : s
  })
  // A repeating event can move a project's day, so the SQL's order no longer holds: by day (none last), then
  // projects with the same day (or none) by name
  return merged.sort((a, b) => {
    const byDay = a.nextDay === b.nextDay ? 0 : a.nextDay === null ? 1 : b.nextDay === null ? -1 : compareDays(a.nextDay, b.nextDay)
    return byDay !== 0 ? byDay : a.name.localeCompare(b.name)
  })
}

/** One project, its links in their order; null when there is none with that id. */
export async function getProject(id: string): Promise<Project | null> {
  const store = database()
  const [[project], links] = await Promise.all([
    store
      .select({ id: projects.id, name: projects.name, notes: projects.notes, doneAt: projects.doneAt, orderId: orders.id })
      .from(projects)
      .leftJoin(orders, eq(orders.projectId, projects.id))
      .where(eq(projects.id, id))
      .limit(1),
    store
      .select({ id: projectLinks.id, label: projectLinks.label, url: projectLinks.url })
      .from(projectLinks)
      .where(eq(projectLinks.projectId, id))
      .orderBy(asc(projectLinks.position), asc(projectLinks.createdAt)),
  ])
  if (!project) return null
  return { ...project, doneAt: project.doneAt ? project.doneAt.toISOString() : null, links }
}

/** Open projects (no `done_at`), by name, orders' projects left out: what a project picker offers. Throws with no database. */
export async function listProjectNames(): Promise<{ id: string; name: string }[]> {
  return database()
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(isNull(projects.doneAt), notAnOrdersProject))
    .orderBy(asc(projects.name))
}
