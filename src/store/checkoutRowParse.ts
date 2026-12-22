import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { OFFER_KINDS } from '@/shipping/rates'
import type { Delivery, ShipTo, StoredOffers } from './checkout'
import type { FrozenLine } from './freeze'

// A website checkout's row as the code reads it: the type, the select and the tolerant reading of what the
// database holds (pure: no database, so the webhook's glue and the browser specs can use it too; checkoutRows.ts
// has the writes). Only unreadable `lines`, kind, status, delivery or ids make a row unusable. An address or
// offers this code cannot read are read as "none" (the paid check then fails closed on them), and an offer keeps
// every key it has (`carrier`, `serviceToken` from the shipping-prices task), so a write of a read-back copy
// loses nothing.

export type CheckoutRow = {
  id: string
  kind: 'cart' | 'link'
  status: 'open' | 'completed' | 'expired'
  orderId: string | null
  /** Null only on a row this code did not make. Never logged. */
  statusToken: string | null
  sessionId: string | null
  /** A link's checkout: the link's token (a bearer: never logged), the option's number and the link's fingerprint when the checkout was made. Null on a cart. */
  shareToken: string | null
  shareOption: number | null
  shareFingerprint: string | null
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
  officeTitle: z.string().optional(),
})
const shipTo = z.object({
  name: z.string(),
  phone: z.string().optional(),
  address: z.object({ line1: z.string(), line2: z.string().optional(), city: z.string(), state: z.string(), postal_code: z.string(), country: z.literal('US') }),
})
const offer = z.looseObject({ id: z.string(), kind: z.enum(OFFER_KINDS), label: z.string(), amountCents: z.number().int().min(0), minDays: z.number().int().optional(), maxDays: z.number().int().optional(), carrier: z.string().optional(), serviceToken: z.string().optional() })
const cents = z.number().int().min(0)
const storedOffers = z.object({ options: z.array(offer), selectedId: z.string().nullable(), totals: z.object({ subtotalCents: cents, discountCents: cents.optional(), shippingCents: cents, taxCents: cents, totalCents: cents }) })

const stored = z.object({
  id: z.string(),
  kind: z.enum(['cart', 'link']),
  status: z.enum(['open', 'completed', 'expired']),
  order_id: z.string().nullable(),
  status_token: z.string().nullable(),
  stripe_session_id: z.string().nullable(),
  share_token: z.string().nullish(),
  share_option: z.number().int().nullish(),
  share_fingerprint: z.string().nullish(),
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

/** A stored jsonb text as `schema` reads it, or null when it is not JSON or not that shape. */
function tolerated<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    const found = schema.safeParse(JSON.parse(text))
    return found.success ? found.data : null
  } catch {
    return null
  }
}

/** A stored row as a CheckoutRow, or null when what it holds is not what this code writes (never thrown: the caller starts anew). */
export function checkoutRowOf(found: unknown): CheckoutRow | null {
  const row = stored.safeParse(found)
  if (!row.success) return null
  try {
    const lines = z.array(frozenLine).safeParse(JSON.parse(row.data.lines))
    if (!lines.success) return null
    // An address or offers this code cannot read are none: "an address in flight", which every check fails closed on
    const to = row.data.ship_to === null ? null : tolerated(shipTo, row.data.ship_to)
    const offers = row.data.offers === null ? null : tolerated(storedOffers, row.data.offers)
    return {
      id: row.data.id,
      kind: row.data.kind,
      status: row.data.status,
      orderId: row.data.order_id,
      statusToken: row.data.status_token,
      sessionId: row.data.stripe_session_id,
      shareToken: row.data.share_token ?? null,
      shareOption: row.data.share_option ?? null,
      shareFingerprint: row.data.share_fingerprint ?? null,
      lines: lines.data,
      subtotalCents: row.data.subtotal_cents,
      delivery: row.data.delivery,
      contact: { name: row.data.customer_name, email: row.data.customer_email, phone: row.data.customer_phone },
      shipTo: to,
      offers,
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
    select c.id, c.kind, c.status, c.order_id, c.status_token, c.stripe_session_id, c.share_token, c.share_option, c.share_fingerprint, c.lines::text as lines, c.subtotal_cents, c.delivery,
      c.customer_name, c.customer_email, c.customer_phone, c.ship_to::text as ship_to, c.offers::text as offers,
      (extract(epoch from c.expires_at) * 1000)::float8 as expires_ms, c.updated_at::text as marker
    from checkouts c where c.id = ${id}
    limit 1`
}


/** What ending a link's checkout needs of its row: read on its own, so a row whose lines or offers this code cannot read is still found, and ended. */
export type OpenCheckout = { id: string; sessionId: string | null; statusToken: string | null; shareOption: number | null; marker: string }

/** The open checkouts of a link, by its token (the one-open-checkout rule): only the columns ending one needs, never the lines, address or offers. */
export function openOfLinkStatement(token: string): SQL {
  return sql`
    select c.id, c.stripe_session_id, c.status_token, c.share_option, c.updated_at::text as marker
    from checkouts c where c.share_token = ${token} and c.kind = 'link' and c.status = 'open'
    order by c.created_at, c.id`
}

/** How many sessions of a link the read after a payment answers (a link has one open checkout at a time; a race makes two or three). */
export const LEFT_SESSIONS_MOST = 10

/**
 * After a link's payment is recorded: the sessions of the link's other checkouts (not `paidId`, the one paid) that
 * the payment's batch ended, or that are open still. The batch ends them in SQL without touching Stripe, so their
 * sessions stay payable until someone expires them. "Ended by the batch" is read from the rows themselves: the paid
 * row's `completed_at` is the batch's own time, and a row the batch ended was written at or after it; a row ended
 * before (by the start call, which expires the session first, or by Stripe's own expiry) was written earlier and is
 * never written again, so it is not asked about. Never a completed row: it is paid. Newest first.
 */
export function leftOfLinkStatement(token: string, paidId: string): SQL {
  return sql`
    select c.stripe_session_id
    from checkouts c
    where c.share_token = ${token} and c.kind = 'link' and c.id <> ${paidId} and c.status <> 'completed' and c.stripe_session_id is not null
      and (c.status = 'open' or c.updated_at >= (select p.completed_at from checkouts p where p.id = ${paidId}))
    order by c.updated_at desc, c.id
    limit ${LEFT_SESSIONS_MOST}`
}

const openRow = z.object({ id: z.string(), stripe_session_id: z.string().nullish(), status_token: z.string().nullish(), share_option: z.number().int().nullish(), marker: z.string() })

/** A row of openOfLinkStatement, or null when not even that can be read. */
export function openCheckoutOf(found: unknown): OpenCheckout | null {
  const row = openRow.safeParse(found)
  if (!row.success) return null
  return { id: row.data.id, sessionId: row.data.stripe_session_id ?? null, statusToken: row.data.status_token ?? null, shareOption: row.data.share_option ?? null, marker: row.data.marker }
}
