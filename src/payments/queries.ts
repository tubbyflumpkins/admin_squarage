import 'server-only'
import { count, eq } from 'drizzle-orm'
import { db } from '@/db'
import { orders, stripeEvents } from '@/db/schema'
import { payPath, type Outcome } from './payment'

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

/**
 * The order's stored open Checkout Session: `{ sessionId }` (null when it has none), or null when there is no
 * such order. What closeOpenSession closes, and what a refused guarded write reads to tell "changed" from a
 * failure. Never on a type a page holds.
 */
export async function storedSessionOf(orderId: string): Promise<{ sessionId: string | null } | null> {
  if (!db) throw new Error('No database: the order cannot be read.')
  const [row] = await db.select({ sessionId: orders.stripeSessionId }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row ?? null
}

/**
 * The order's payment link as its path (/pay/<token>), or null when it has none (or there is no such order).
 * The one read of a token for a page: the order's page, guarded by `orders`, hands it to the Payment link card
 * as its own prop. Never put it on Order or any other type the pages share.
 */
export async function payLinkPathOf(orderId: string): Promise<string | null> {
  if (!db) throw new Error('No database: the order cannot be read.')
  const [row] = await db.select({ token: orders.payToken }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row?.token ? payPath(row.token) : null
}
