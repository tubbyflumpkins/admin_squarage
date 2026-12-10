import 'server-only'
import { and, asc, count, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import type { Role } from '@/auth/roles'
import { db } from '@/db'
import { orderItems, orders, projects, tasks, users } from '@/db/schema'
import { hiddenInOrderProject } from '@/orders/projectAccess'
import type { TaskRow } from './groups'

function database() {
  if (!db) throw new Error('No database: the tasks cannot be read.')
  return db
}

/**
 * What a list reads, for this viewer. A task in an order's project is, to a role that cannot see orders, its
 * title, its label, its owner, its due day and its tick: its notes are blanked in the read itself
 * (`hiddenInOrderProject`), so they never reach the page.
 */
function rowsOf(where: SQL | undefined, viewer: Role) {
  return database()
    .select({
      id: tasks.id,
      title: tasks.title,
      ownerId: tasks.ownerId,
      ownerName: users.name,
      dueDay: tasks.dueDay,
      notes: hiddenInOrderProject(tasks.notes, tasks.projectId, viewer),
      projectId: tasks.projectId,
      projectName: projects.name,
      orderId: orders.id,
      buildItemId: orderItems.id,
      repeat: tasks.repeat,
      completedAt: tasks.completedAt,
    })
    .from(tasks)
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .leftJoin(projects, eq(projects.id, tasks.projectId))
    .leftJoin(orders, eq(orders.projectId, tasks.projectId))
    // At most one line points at a task (order_items.task_id is unique)
    .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
    .where(where)
}

function toTaskRow(row: Omit<TaskRow, 'completedAt'> & { completedAt: Date | null }): TaskRow {
  return { ...row, completedAt: row.completedAt ? row.completedAt.toISOString() : null }
}

/** Open tasks, by due day (none last), then title, as `viewer` may read them. Narrowed to one owner or one project when asked. */
export async function listOpenTasks(opts: { viewer: Role; ownerId?: string; projectId?: string }): Promise<TaskRow[]> {
  const rows = await rowsOf(
    and(
      isNull(tasks.completedAt),
      opts.ownerId !== undefined ? eq(tasks.ownerId, opts.ownerId) : undefined,
      opts.projectId !== undefined ? eq(tasks.projectId, opts.projectId) : undefined,
    ),
    opts.viewer,
  ).orderBy(sql`${tasks.dueDay} asc nulls last`, asc(tasks.title))
  return rows.map(toTaskRow)
}

/** Completed tasks, newest first, 200 at most unless asked otherwise, as `viewer` may read them. Narrowed to one project when asked. */
export async function listDoneTasks(opts: { viewer: Role; projectId?: string; limit?: number }): Promise<TaskRow[]> {
  const rows = await rowsOf(
    and(isNotNull(tasks.completedAt), opts.projectId !== undefined ? eq(tasks.projectId, opts.projectId) : undefined),
    opts.viewer,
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
