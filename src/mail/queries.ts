import 'server-only'
import { and, asc, count, desc, eq, isNull, like } from 'drizzle-orm'
import { db } from '@/db'
import { catalogPhotos, emailSubscribers, orderEmails, orders } from '@/db/schema'
import { dayOfInstant, type Day } from '@/kit/days'

// What the Emails tab reads. Read only; the recipient is shown (the office needs it) and never logged.

export const PAGE_SIZE = 25

function database() {
  if (!db) throw new Error('No database: the emails cannot be read.')
  return db
}

/** A page number from the address: a whole number from 1, else 1. */
export function pageOf(value: string | string[] | undefined): number {
  const n = Number(Array.isArray(value) ? value[0] : value)
  return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : 1
}

export type SentRow = {
  id: string
  createdAt: Date
  sentAt: Date | null
  kind: string
  status: string
  error: string | null
  toEmail: string
  orderId: string
  orderNumber: number
}

/** The log, newest first: one page, and how many rows there are in all. */
export async function readSent(page: number): Promise<{ rows: SentRow[]; total: number }> {
  const store = database()
  const [rows, [counted]] = await Promise.all([
    store
      .select({
        id: orderEmails.id,
        createdAt: orderEmails.createdAt,
        sentAt: orderEmails.sentAt,
        kind: orderEmails.kind,
        status: orderEmails.status,
        error: orderEmails.error,
        toEmail: orderEmails.toEmail,
        orderId: orderEmails.orderId,
        orderNumber: orders.number,
      })
      .from(orderEmails)
      .innerJoin(orders, eq(orders.id, orderEmails.orderId))
      .orderBy(desc(orderEmails.createdAt), desc(orderEmails.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    store.select({ n: count() }).from(orderEmails),
  ])
  return { rows, total: Number(counted?.n ?? 0) }
}

export type SubscriberRow = { id: string; email: string; joined: Day; source: string }

const subscriberColumns = { id: emailSubscribers.id, email: emailSubscribers.email, createdAt: emailSubscribers.createdAt, source: emailSubscribers.source }
const asRow = (row: { id: string; email: string; createdAt: Date; source: string }): SubscriberRow => ({ id: row.id, email: row.email, joined: dayOfInstant(row.createdAt), source: row.source })

/** The newsletter's list, newest first: one page, and how many people are on it. */
export async function readSubscribers(page: number): Promise<{ rows: SubscriberRow[]; total: number }> {
  const store = database()
  const [rows, [counted]] = await Promise.all([
    store.select(subscriberColumns).from(emailSubscribers).orderBy(desc(emailSubscribers.createdAt), desc(emailSubscribers.id)).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE),
    store.select({ n: count() }).from(emailSubscribers),
  ])
  return { rows: rows.map(asRow), total: Number(counted?.n ?? 0) }
}

/** Every subscriber, newest first: the CSV. */
export async function readAllSubscribers(): Promise<SubscriberRow[]> {
  const rows = await database().select(subscriberColumns).from(emailSubscribers).orderBy(desc(emailSubscribers.createdAt), desc(emailSubscribers.id))
  return rows.map(asRow)
}

/** Two photo addresses from the catalog for the sample order, or fewer. */
export async function readSamplePhotos(): Promise<string[]> {
  const rows = await database()
    .select({ url: catalogPhotos.url })
    .from(catalogPhotos)
    .where(and(like(catalogPhotos.url, 'https://%'), eq(catalogPhotos.isDimensions, false)))
    .orderBy(asc(catalogPhotos.createdAt), asc(catalogPhotos.id))
    .limit(2)
  return rows.map((row) => row.url)
}

/** A row of an order's own emails, as its page reads it. */
export type OrderMailRow = { kind: string; status: string; error: string | null; sentAt: Date | null }

/** The order's emails that are about the order itself (no shipment): its confirmation, its receipt, the ones a status sent. At most one of each kind. */
export async function readOrderMail(orderId: string): Promise<OrderMailRow[]> {
  return database()
    .select({ kind: orderEmails.kind, status: orderEmails.status, error: orderEmails.error, sentAt: orderEmails.sentAt })
    .from(orderEmails)
    .where(and(eq(orderEmails.orderId, orderId), isNull(orderEmails.shipmentId)))
}

/** The order's confirmation row (the one with no shipment), or null. */
export async function readConfirmation(orderId: string): Promise<{ status: string; error: string | null; sentAt: Date | null } | null> {
  const [row] = await database()
    .select({ status: orderEmails.status, error: orderEmails.error, sentAt: orderEmails.sentAt })
    .from(orderEmails)
    .where(and(eq(orderEmails.orderId, orderId), eq(orderEmails.kind, 'confirmation'), isNull(orderEmails.shipmentId)))
    .limit(1)
  return row ?? null
}
