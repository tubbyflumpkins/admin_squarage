import 'server-only'
import type { SQL } from 'drizzle-orm'
import { db } from '@/db'
import type { LinkStore } from './link'
import { linkRowOf, linkRowsStatement, orderOfLinkStatement, productOfVariantStatement } from './linkRows'

// The reads of a labs link for the website checkout, on this server's database (the statements are linkRows.ts's).
// `shared_designs` is labs' table and is NEVER written here.

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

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
