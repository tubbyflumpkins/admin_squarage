import 'server-only'
import { eq, sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { Role } from '@/auth/roles'
import { canSee } from '@/auth/sections'
import { db } from '@/db'
import { orders } from '@/db/schema'

/** What the project side says when asked to rename, close or delete an order's project. */
export const BELONGS_TO_ORDER = 'This belongs to an order.'
/** What a role that cannot see orders is told when it writes into an order's project. */
export const NOT_ALLOWED = 'Not allowed.'

// The whole rule for an order's project, in one place. It is the order's: a role that cannot see orders sees,
// of a task in it, only the title, the order's label, the owner, the due day and the tick; of an event in it,
// only the title and the time. It writes nothing there but a tick. Everything in that project that a person
// typed (a task's notes, an event's notes and place) is blanked in the read itself (`hiddenInOrderProject`),
// and every write asks `orderProjectAccess` or `mayWriteInProject` first. An order's project never stops being
// one (it is made with its order and deleted after it), so a read before the write holds.

/**
 * Which order (if any) owns this project, and whether this role may write in it (its notes, links, tasks and
 * events). Any other project may be written by anyone its section lets in; an order's only by a role that can
 * see orders.
 */
export async function orderProjectAccess(projectId: string, role: Role): Promise<{ orderId: string | null; mayWrite: boolean }> {
  if (!db) throw new Error('No database: the project cannot be checked.')
  const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.projectId, projectId)).limit(1)
  const orderId = order?.id ?? null
  return { orderId, mayWrite: orderId === null || canSee(role, 'orders') }
}

/** Whether this role may write a row that sits in this project (none: always). Asks nothing for no project. */
export async function mayWriteInProject(projectId: string | null | undefined, role: Role): Promise<boolean> {
  if (!projectId) return true
  return (await orderProjectAccess(projectId, role)).mayWrite
}

/**
 * A text column to read, blanked for a role that cannot see orders when the row's project (`projectId`, the
 * row's own project column) is an order's; for a role that can, the column itself. Only for a select that joins
 * another table, so drizzle writes both columns with their table's name inside the subquery.
 */
export function hiddenInOrderProject(column: AnyColumn, projectId: AnyColumn, role: Role): SQL<string> {
  if (canSee(role, 'orders')) return sql<string>`${column}`
  return sql<string>`case when exists (select 1 from orders o where o.project_id = ${projectId}) then '' else ${column} end`
}
