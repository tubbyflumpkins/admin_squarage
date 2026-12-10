import 'server-only'
import { eq } from 'drizzle-orm'
import type { Role } from '@/auth/roles'
import { canSee } from '@/auth/sections'
import { db } from '@/db'
import { orders } from '@/db/schema'

/** What the project side says when asked to rename, close or delete an order's project. */
export const BELONGS_TO_ORDER = 'This belongs to an order.'
/** What a role that cannot see orders is told when it writes into an order's project. */
export const NOT_ALLOWED = 'Not allowed.'

/**
 * The one check the project and task actions make for an order's project: which order (if any) owns this
 * project, and whether this role may write into it (its notes, links and tasks). Any other project may be
 * written by anyone its section lets in; an order's only by a role that can see orders. An order's project
 * never stops being one (it is made with its order and deleted after it), so a read before the write holds.
 */
export async function orderProjectAccess(projectId: string, role: Role): Promise<{ orderId: string | null; mayWrite: boolean }> {
  if (!db) throw new Error('No database: the project cannot be checked.')
  const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.projectId, projectId)).limit(1)
  const orderId = order?.id ?? null
  return { orderId, mayWrite: orderId === null || canSee(role, 'orders') }
}
