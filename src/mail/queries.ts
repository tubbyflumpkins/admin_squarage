import 'server-only'
import { and, asc, count, desc, eq, isNull, like } from 'drizzle-orm'
import { db } from '@/db'
import { catalogPhotos, emailSubscribers, orderEmails, orders } from '@/db/schema'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { dayOfInstant, type Day } from '@/kit/days'
import { storeOrigin } from '@/store/origin'
import { samplePhotoAddresses } from './samples'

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

/**
 * Two photo addresses for the sample order, or fewer, made the way a real order's lines make theirs (`photoAddress`: admin's own photo route when the
 * backup holds the photo, else the stored address), so a stored address on a store that is gone does not give the preview broken pictures.
 */
export async function readSamplePhotos(): Promise<string[]> {
  const rows = await database()
    .select({ id: catalogPhotos.id, url: catalogPhotos.url, pathname: catalogPhotos.pathname, width: catalogPhotos.width, height: catalogPhotos.height })
    .from(catalogPhotos)
    .where(and(like(catalogPhotos.url, 'https://%'), eq(catalogPhotos.isDimensions, false)))
    .orderBy(asc(catalogPhotos.createdAt), asc(catalogPhotos.id))
    .limit(40)
  const settings = { origin: storeOrigin(process.env.STORE_PHOTO_ORIGIN) ?? '', backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }), manifest }
  return samplePhotoAddresses(rows, settings)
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
