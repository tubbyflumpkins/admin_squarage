import 'server-only'
import { count, eq } from 'drizzle-orm'
import { db } from '@/db'
import { stripeEvents } from '@/db/schema'
import type { Outcome } from './payment'

const NO_ORDER: Outcome = 'no_order'

/**
 * How many Stripe payments matched no order: the recorded events whose outcome is `no_order`. Settings shows it
 * (0 hides the line). Throws with no database or a failed read, as the settings reads do.
 */
export async function countUnmatchedPayments(): Promise<number> {
  if (!db) throw new Error('No database: the Stripe events cannot be read.')
  const [row] = await db.select({ count: count() }).from(stripeEvents).where(eq(stripeEvents.outcome, NO_ORDER))
  return row?.count ?? 0
}
