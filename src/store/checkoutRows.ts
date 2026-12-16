import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { OFFER_KINDS } from '@/shipping/rates'
import type { Delivery, ShipTo, StoredOffers } from './checkout'
import type { FrozenLine } from './freeze'

// A website checkout's row (`checkouts`, migration 0005): read, insert, and one compare-and-set write. The Neon
// HTTP driver holds no lock across a call to Stripe, so every change is compare-and-set on `updated_at` (the
// marker): the start and shipping calls write the row FIRST, then call Stripe, then store Stripe's answer, each
// write only while the row is open and still as it was read. Every write here moves the marker; so must any
// other writer of this table (the webhook), or a call that read the row before it could write over it.

export type CheckoutRow = {
  id: string
  kind: 'cart' | 'link'
  status: 'open' | 'completed' | 'expired'
  orderId: string | null
  /** Null only on a row this code did not make. Never logged. */
  statusToken: string | null
  sessionId: string | null
  lines: FrozenLine[]
  subtotalCents: number
  delivery: Delivery
  contact: { name: string | null; email: string | null; phone: string | null }
  shipTo: ShipTo | null
  offers: StoredOffers | null
  expiresAt: Date
  /** `updated_at` as text, to the microsecond: what a write compares. */
  marker: string
}

export type NewCheckout = {
  id: string
  orderId: string
  projectId: string
  statusToken: string
  lines: FrozenLine[]
  subtotalCents: number
  delivery: Delivery
  contact: { name?: string; email?: string; phone?: string }
  expiresAt: Date
}

/** What one write may change. A key left out is left as it is; `contact` sets only the fields it names. */
export type CheckoutChange = {
  lines?: FrozenLine[]
  subtotalCents?: number
  delivery?: Delivery
  contact?: { name?: string; email?: string; phone?: string }
  shipTo?: ShipTo | null
  offers?: StoredOffers | null
  sessionId?: string
  expiresAt?: Date
  status?: 'expired'
}

export interface CheckoutRows {
  /** The row, or null: no such row, or one whose stored lines, address or offers are not what this code writes. Throws when the database cannot be asked. */
  read(id: string): Promise<CheckoutRow | null>
  /** A new open cart row with no session yet; its marker. Throws when it could not be written. */
  insert(row: NewCheckout): Promise<string>
  /** Writes only while the row is open and its marker is `marker`: the new marker, or null when it lost. Throws when the database cannot be asked. */
  change(id: string, marker: string, change: CheckoutChange): Promise<string | null>
}

const frozenLine = z.object({
  variantId: z.string().nullable(),
  productId: z.string().nullable(),
  title: z.string(),
  variantTitle: z.string(),
  collection: z.string(),
  quantity: z.number().int().min(1),
  unitCents: z.number().int().min(0),
  fromStock: z.boolean(),
  imageSrc: z.string().nullable(),
})
const shipTo = z.object({
  name: z.string(),
  phone: z.string().optional(),
  address: z.object({ line1: z.string(), line2: z.string().optional(), city: z.string(), state: z.string(), postal_code: z.string(), country: z.literal('US') }),
})
const offer = z.object({ id: z.string(), kind: z.enum(OFFER_KINDS), label: z.string(), amountCents: z.number().int().min(0), minDays: z.number().int().optional(), maxDays: z.number().int().optional() })
const cents = z.number().int().min(0)
const storedOffers = z.object({ options: z.array(offer), selectedId: z.string().nullable(), totals: z.object({ subtotalCents: cents, shippingCents: cents, taxCents: cents, totalCents: cents }) })

const stored = z.object({
  id: z.string(),
  kind: z.enum(['cart', 'link']),
  status: z.enum(['open', 'completed', 'expired']),
  order_id: z.string().nullable(),
  status_token: z.string().nullable(),
  stripe_session_id: z.string().nullable(),
  lines: z.string(),
  subtotal_cents: z.number().int(),
  delivery: z.enum(['ship', 'pickup']),
  customer_name: z.string().nullable(),
  customer_email: z.string().nullable(),
  customer_phone: z.string().nullable(),
  ship_to: z.string().nullable(),
  offers: z.string().nullable(),
  expires_ms: z.number(),
  marker: z.string(),
})

/** A stored row as a CheckoutRow, or null when what it holds is not what this code writes (never thrown: the caller starts anew). */
export function checkoutRowOf(found: unknown): CheckoutRow | null {
  const row = stored.safeParse(found)
  if (!row.success) return null
  try {
    const lines = z.array(frozenLine).safeParse(JSON.parse(row.data.lines))
    const to = row.data.ship_to === null ? null : shipTo.safeParse(JSON.parse(row.data.ship_to))
    const offers = row.data.offers === null ? null : storedOffers.safeParse(JSON.parse(row.data.offers))
    if (!lines.success || (to !== null && !to.success) || (offers !== null && !offers.success)) return null
    return {
      id: row.data.id,
      kind: row.data.kind,
      status: row.data.status,
      orderId: row.data.order_id,
      statusToken: row.data.status_token,
      sessionId: row.data.stripe_session_id,
      lines: lines.data,
      subtotalCents: row.data.subtotal_cents,
      delivery: row.data.delivery,
      contact: { name: row.data.customer_name, email: row.data.customer_email, phone: row.data.customer_phone },
      shipTo: to === null ? null : to.data,
      offers: offers === null ? null : offers.data,
      expiresAt: new Date(row.data.expires_ms),
      marker: row.data.marker,
    }
  } catch {
    return null
  }
}

/** The row by its id, with its marker, in one statement. */
export function readStatement(id: string): SQL {
  return sql`
    select c.id, c.kind, c.status, c.order_id, c.status_token, c.stripe_session_id, c.lines::text as lines, c.subtotal_cents, c.delivery,
      c.customer_name, c.customer_email, c.customer_phone, c.ship_to::text as ship_to, c.offers::text as offers,
      (extract(epoch from c.expires_at) * 1000)::float8 as expires_ms, c.updated_at::text as marker
    from checkouts c where c.id = ${id}
    limit 1`
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`
const text = (value: string | undefined) => (value === undefined || value === '' ? null : value)

/** A new open cart row, no session yet. Answers its marker. */
export function insertStatement(row: NewCheckout): SQL {
  return sql`
    insert into checkouts (id, kind, status, order_id, project_id, status_token, lines, subtotal_cents, delivery, customer_name, customer_email, customer_phone, expires_at)
    values (${row.id}, 'cart', 'open', ${row.orderId}, ${row.projectId}, ${row.statusToken}, ${json(row.lines)}, ${row.subtotalCents}, ${row.delivery},
      ${text(row.contact.name)}, ${text(row.contact.email)}, ${text(row.contact.phone)}, ${row.expiresAt.toISOString()}::timestamptz)
    returning updated_at::text as marker`
}

/**
 * One compare-and-set write: only while the row is open and `updated_at` is the marker, exactly. It always moves
 * `updated_at`, and always forward (a clock that stood still still moves it a microsecond), so a marker is never
 * seen twice. Answers the new marker when it wrote.
 */
export function changeStatement(id: string, marker: string, change: CheckoutChange): SQL {
  const sets: SQL[] = []
  if (change.lines !== undefined) sets.push(sql`lines = ${json(change.lines)}`)
  if (change.subtotalCents !== undefined) sets.push(sql`subtotal_cents = ${change.subtotalCents}`)
  if (change.delivery !== undefined) sets.push(sql`delivery = ${change.delivery}`)
  if (text(change.contact?.name) !== null) sets.push(sql`customer_name = ${text(change.contact?.name)}`)
  if (text(change.contact?.email) !== null) sets.push(sql`customer_email = ${text(change.contact?.email)}`)
  if (text(change.contact?.phone) !== null) sets.push(sql`customer_phone = ${text(change.contact?.phone)}`)
  if (change.shipTo !== undefined) sets.push(change.shipTo === null ? sql`ship_to = null` : sql`ship_to = ${json(change.shipTo)}`)
  if (change.offers !== undefined) sets.push(change.offers === null ? sql`offers = null` : sql`offers = ${json(change.offers)}`)
  if (change.sessionId !== undefined) sets.push(sql`stripe_session_id = ${change.sessionId}`)
  if (change.expiresAt !== undefined) sets.push(sql`expires_at = ${change.expiresAt.toISOString()}::timestamptz`)
  if (change.status !== undefined) sets.push(sql`status = ${change.status}`)
  sets.push(sql`updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')`)
  return sql`
    update checkouts set ${sql.join(sets, sql`, `)}
    where id = ${id} and status = 'open' and updated_at = ${marker}::timestamptz
    returning updated_at::text as marker`
}

const markerOf = (rows: unknown[]): string | null => {
  const [row] = rows
  const marker = (row as { marker?: unknown } | undefined)?.marker
  return typeof marker === 'string' ? marker : null
}

/** The checkout rows on this server's database. */
export function liveCheckoutRows(): CheckoutRows {
  const run = async (statement: SQL): Promise<unknown[]> => {
    if (!db) throw new Error('No database: the checkout cannot be read or saved.')
    return (await db.execute(statement)).rows
  }
  return {
    read: async (id) => {
      const [found] = await run(readStatement(id))
      return found === undefined ? null : checkoutRowOf(found)
    },
    insert: async (row) => {
      const marker = markerOf(await run(insertStatement(row)))
      if (marker === null) throw new Error('The checkout was not saved.')
      return marker
    },
    change: async (id, marker, change) => markerOf(await run(changeStatement(id, marker, change))),
  }
}
