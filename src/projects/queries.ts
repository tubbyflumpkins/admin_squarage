import 'server-only'
import { asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import { db } from '@/db'
import { projectLinks, projects } from '@/db/schema'
import type { Day } from '@/kit/days'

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
}

// The earliest due day of the project's open tasks, and how many are open. Task 6 adds upcoming event days.
// `projects.id` is written out: drizzle renders a column of a one-table select unqualified ("id"), which
// inside these subqueries would be the task's own id.
const nextDay = sql<string | null>`(select min(t.due_day)::text from tasks t where t.project_id = projects.id and t.completed_at is null)`
const openTasks = sql<number>`(select count(*)::int from tasks t where t.project_id = projects.id and t.completed_at is null)`

/**
 * Open projects by their next date (none last), then name; done ones newest first. Each with its next date
 * and how many of its tasks are left.
 */
export async function listProjects(status: 'open' | 'done'): Promise<ProjectSummary[]> {
  const rows = await database()
    .select({ id: projects.id, name: projects.name, nextDay, openTasks, doneAt: projects.doneAt })
    .from(projects)
    .where(status === 'open' ? isNull(projects.doneAt) : isNotNull(projects.doneAt))
    .orderBy(...(status === 'open' ? [sql`${nextDay} asc nulls last`, asc(projects.name)] : [desc(projects.doneAt), asc(projects.name)]))
  return rows.map((row) => ({ ...row, openTasks: Number(row.openTasks), doneAt: row.doneAt ? row.doneAt.toISOString() : null }))
}

/** One project, its links in their order; null when there is none with that id. */
export async function getProject(id: string): Promise<Project | null> {
  const store = database()
  const [[project], links] = await Promise.all([
    store
      .select({ id: projects.id, name: projects.name, notes: projects.notes, doneAt: projects.doneAt })
      .from(projects)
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

/** Open projects (no `done_at`), by name: what a project picker offers. Throws with no database. */
export async function listProjectNames(): Promise<{ id: string; name: string }[]> {
  return database().select({ id: projects.id, name: projects.name }).from(projects).where(isNull(projects.doneAt)).orderBy(asc(projects.name))
}
