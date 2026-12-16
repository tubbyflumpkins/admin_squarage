import 'server-only'
import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { orders, sharedDesigns } from '@/db/schema'
import { groupLinks, type CustomLink, type LinkPaidRow } from './links'

// The reads of labs' customer links. `shared_designs` is labs' table: read here, never written by this app.
// A failed read's error carries its query's parameters (a token) and may carry a row's values: each read
// catches it, logs one fixed line by the error's name, and throws a plain error with no cause.

function database() {
  if (!db) throw new Error('No database: the customer links cannot be read.')
  return db
}

async function quietly<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    console.error(`Customer links: ${what} could not be read: ${error instanceof Error ? error.name : 'unknown error'}`)
    throw new Error(`The customer links could not be read.`)
  }
}

/**
 * Every link labs has made, grouped by token, newest first (groupLinks), with the order that carries its token
 * if one does. Never reads svg_preview, design or render.
 */
export async function listCustomLinks(): Promise<CustomLink[]> {
  const store = database()
  const rows = await quietly('the list', () =>
    store
      .select({
        token: sharedDesigns.token,
        optionNumber: sharedDesigns.optionNumber,
        status: sharedDesigns.status,
        customerName: sharedDesigns.customerName,
        priceCents: sharedDesigns.priceCents,
        variant: sharedDesigns.variant,
        finish: sharedDesigns.finish,
        createdAt: sharedDesigns.createdAt,
        orderId: orders.id,
        orderNumber: orders.number,
      })
      .from(sharedDesigns)
      .leftJoin(orders, eq(orders.shareToken, sharedDesigns.token)),
  )
  return groupLinks(rows)
}

/** The paid rows of one link, with what an order is made from (an invoice's lines are in `render`). */
export async function paidLinkRows(token: string): Promise<LinkPaidRow[]> {
  const store = database()
  return quietly('a paid link', () =>
    store
      .select({
        token: sharedDesigns.token,
        optionNumber: sharedDesigns.optionNumber,
        status: sharedDesigns.status,
        customerName: sharedDesigns.customerName,
        customerEmail: sharedDesigns.customerEmail,
        priceCents: sharedDesigns.priceCents,
        currency: sharedDesigns.currency,
        shippingCents: sharedDesigns.shippingCents,
        variant: sharedDesigns.variant,
        finish: sharedDesigns.finish,
        render: sharedDesigns.render,
        shopifyOrderName: sharedDesigns.shopifyOrderName,
        paidAt: sharedDesigns.paidAt,
      })
      .from(sharedDesigns)
      .where(and(eq(sharedDesigns.token, token), eq(sharedDesigns.status, 'paid'))),
  )
}

/** The order made from this link, or null when none carries its token. */
export async function orderOfLink(token: string): Promise<{ id: string; number: number } | null> {
  const store = database()
  const [row] = await quietly('a link\'s order', () =>
    store.select({ id: orders.id, number: orders.number }).from(orders).where(eq(orders.shareToken, token)).limit(1),
  )
  return row && row.number !== null ? { id: row.id, number: row.number } : null
}
