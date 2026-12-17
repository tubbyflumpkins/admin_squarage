import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import type { Delivery, ShipTo, StoredOffers } from './checkout'
import { checkoutRowOf, openCheckoutOf, openOfLinkStatement, readStatement, type CheckoutRow, type OpenCheckout } from './checkoutRowParse'
import type { FrozenLine } from './freeze'

export { checkoutRowOf, readStatement, type CheckoutRow }

// A website checkout's row (`checkouts`, migration 0005): read, insert, and one compare-and-set write. The Neon
// HTTP driver holds no lock across a call to Stripe, so every change is compare-and-set on `updated_at` (the
// marker): the start and shipping calls write the row FIRST, then call Stripe, then store Stripe's answer, each
// write only while the row is open and still as it was read. Every write here moves the marker; so must any
// other writer of this table (the webhook), or a call that read the row before it could write over it.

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
  /** A custom link's checkout (kind `link`): the link's token, the option's number, and the link's fingerprint as the lines were frozen. Absent: a cart. */
  link?: { token: string; option: number; fingerprint: string }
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
  /** The open checkouts of a link (kind `link`, this token), oldest first, with only what ending one needs (a row whose lines cannot be read is still here). Throws when the database cannot be asked, or a row cannot be read even so. */
  openOfLink(token: string): Promise<OpenCheckout[]>
  /** A new open row with no session yet (a cart's, or a link's when `row.link` is given); its marker. Throws when it could not be written. */
  insert(row: NewCheckout): Promise<string>
  /** Writes only while the row is open and its marker is `marker`: the new marker, or null when it lost. Throws when the database cannot be asked. */
  change(id: string, marker: string, change: CheckoutChange): Promise<string | null>
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`
const text = (value: string | undefined) => (value === undefined || value === '' ? null : value)

/** A new open row, no session yet: a cart's, or a link's (its token, option and fingerprint). Answers its marker. A cart's statement is exactly what it was before links. */
export function insertStatement(row: NewCheckout): SQL {
  if (row.link) {
    return sql`
      insert into checkouts (id, kind, status, order_id, project_id, status_token, lines, subtotal_cents, delivery, customer_name, customer_email, customer_phone, expires_at, share_token, share_option, share_fingerprint)
      values (${row.id}, 'link', 'open', ${row.orderId}, ${row.projectId}, ${row.statusToken}, ${json(row.lines)}, ${row.subtotalCents}, ${row.delivery},
        ${text(row.contact.name)}, ${text(row.contact.email)}, ${text(row.contact.phone)}, ${row.expiresAt.toISOString()}::timestamptz,
        ${row.link.token}, ${row.link.option}::int, ${row.link.fingerprint})
      returning updated_at::text as marker`
  }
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
    openOfLink: async (token) =>
      (await run(openOfLinkStatement(token))).map((found) => {
        const open = openCheckoutOf(found)
        // Never skipped (its session may be payable): the whole read fails and the call says retry
        if (open === null) throw new Error('An open checkout of a link could not be read.')
        return open
      }),
    insert: async (row) => {
      const marker = markerOf(await run(insertStatement(row)))
      if (marker === null) throw new Error('The checkout was not saved.')
      return marker
    },
    change: async (id, marker, change) => markerOf(await run(changeStatement(id, marker, change))),
  }
}
