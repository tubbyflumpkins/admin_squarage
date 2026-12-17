import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import type { LinkRow, LinkStore } from './link'

// The reads of a labs link for the website checkout, on this server's database. `shared_designs` is labs' table and
// is NEVER written here. Money and times are read as text (the driver's own number and date handling is not what a
// fingerprint should depend on); the design is read only for its name, never whole; svg_preview is not read.

/** The rows of the link with this token, one per option. */
export function linkRowsStatement(token: string): SQL {
  return sql`
    select s.token, s.option_number, s.status, s.customer_name, s.customer_email, s.price_cents::text as price_cents, s.currency,
      s.shipping_cents::text as shipping_cents, s.shipping_weight_lb::text as shipping_weight_lb, s.ships_like, s.ships_like_variant_id,
      s.variant, s.finish, s.design->>'name' as design_name, s.render::text as render, s.revoked_at::text as revoked_at
    from shared_designs s where s.token = ${token} order by s.option_number`
}

/** The order that holds the link's token, and the checkout it was made from. */
export function orderOfLinkStatement(token: string): SQL {
  return sql`select o.checkout_id, o.status_token from orders o where o.share_token = ${token} limit 1`
}

export function productOfVariantStatement(variantId: string): SQL {
  return sql`select v.product_id from catalog_variants v where v.id = ${variantId} limit 1`
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** A row as the statement answers it, or null when it is not one (a row that cannot be read is no option). */
export function linkRowOf(found: unknown): LinkRow | null {
  const row = found as Record<string, unknown> | null
  if (!row || typeof row !== 'object') return null
  const { token, status, customer_name: name, currency, variant, finish } = row
  const optionNumber = Number(row.option_number)
  if (typeof token !== 'string' || typeof status !== 'string' || typeof name !== 'string' || typeof currency !== 'string' || typeof variant !== 'string' || typeof finish !== 'string' || !Number.isInteger(optionNumber)) return null
  return {
    token, optionNumber, status, customerName: name, customerEmail: text(row.customer_email), priceCents: row.price_cents, currency, shippingCents: row.shipping_cents ?? null,
    shippingWeightLb: row.shipping_weight_lb ?? null, shipsLike: text(row.ships_like), shipsLikeVariantId: text(row.ships_like_variant_id), variant, finish,
    designName: text(row.design_name), render: row.render, revokedAt: text(row.revoked_at),
  }
}

export function liveLinkStore(): LinkStore {
  const run = async (statement: SQL): Promise<unknown[]> => {
    if (!db) throw new Error('No database: the link cannot be read.')
    return (await db.execute(statement)).rows
  }
  return {
    // A row that cannot be read is never skipped (it might be the paid one): the whole read fails, and the call says retry
    rows: async (token) =>
      (await run(linkRowsStatement(token))).map((found) => {
        const row = linkRowOf(found)
        if (row === null) throw new Error('A link row could not be read.')
        return row
      }),
    orderOf: async (token) => {
      const [found] = await run(orderOfLinkStatement(token))
      if (found === undefined) return null
      const order = found as { checkout_id?: unknown; status_token?: unknown }
      return { checkoutId: text(order.checkout_id), statusToken: text(order.status_token) }
    },
    productOf: async (variantId) => {
      const [found] = await run(productOfVariantStatement(variantId))
      return found === undefined ? null : text((found as { product_id?: unknown }).product_id)
    },
  }
}
