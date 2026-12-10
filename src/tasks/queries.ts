import 'server-only'
import { and, asc, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import { orders, projects, tasks, users } from '@/db/schema'
import type { TaskRow } from './groups'

function database() {
  if (!db) throw new Error('No database: the tasks cannot be read.')
  return db
}

const columns = {
  id: tasks.id,
  title: tasks.title,
  ownerId: tasks.ownerId,
  ownerName: users.name,
  dueDay: tasks.dueDay,
  notes: tasks.notes,
  projectId: tasks.projectId,
  projectName: projects.name,
  orderId: orders.id,
  repeat: tasks.repeat,
  completedAt: tasks.completedAt,
}

function rowsOf(where: SQL | undefined) {
  return database()
    .select(columns)
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .leftJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(orders, eq(orders.projectId, tasks.projectId))
    .where(where)
}

function toTaskRow(row: Omit<TaskRow, 'completedAt'> & { completedAt: Date | null }): TaskRow {
  return { ...row, completedAt: row.completedAt ? row.completedAt.toISOString() : null }
}

/** Open tasks, by due day (none last), then title. Narrowed to one owner or one project when asked. */
export async function listOpenTasks(opts: { ownerId?: string; projectId?: string } = {}): Promise<TaskRow[]> {
  const rows = await rowsOf(
    and(
      isNull(tasks.completedAt),
      opts.ownerId !== undefined ? eq(tasks.ownerId, opts.ownerId) : undefined,
      opts.projectId !== undefined ? eq(tasks.projectId, opts.projectId) : undefined,
    ),
  ).orderBy(sql`${tasks.dueDay} asc nulls last`, asc(tasks.title))
  return rows.map(toTaskRow)
}

/** Completed tasks, newest first, 200 at most unless asked otherwise. Narrowed to one project when asked. */
export async function listDoneTasks(opts: { projectId?: string; limit?: number } = {}): Promise<TaskRow[]> {
  const rows = await rowsOf(
    and(isNotNull(tasks.completedAt), opts.projectId !== undefined ? eq(tasks.projectId, opts.projectId) : undefined),
  )
    .orderBy(desc(tasks.completedAt), asc(tasks.title))
    .limit(opts.limit ?? 200)
  return rows.map(toTaskRow)
}

/** How many tasks are done, in one project or in all. */
export async function countDoneTasks(projectId?: string): Promise<number> {
  const [row] = await database()
    .select({ n: count() })
    .from(tasks)
    .where(and(isNotNull(tasks.completedAt), projectId !== undefined ? eq(tasks.projectId, projectId) : undefined))
  return row?.n ?? 0
}

/** Everyone who can own a task: every user, by name. */
export async function listPeople(): Promise<{ id: string; name: string }[]> {
  return database().select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name))
}
