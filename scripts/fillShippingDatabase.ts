/**
 * The database side of `scripts/fill-shipping.ts`: the rows it plans from, and its one batch. Kept apart from the
 * entry so the browser suite can send the batch at the tests' own database (tests/e2e/shipping-setup.spec.ts).
 */
import { neon } from '@neondatabase/serverless'
import { HANDLING_KEY, LOCAL_DELIVERY_KEY, SHIP_FROM_KEY } from '@/settings/shippingValues'
import type { FillDeps, FillRows, Statement } from './fillShipping'

const KEYS = [LOCAL_DELIVERY_KEY, HANDLING_KEY, SHIP_FROM_KEY]

export function fillDatabase(url: string): FillDeps {
  const sql = neon(url)
  return {
    async read(): Promise<FillRows> {
      const [products, variants, settings] = await Promise.all([
        sql`select id, handle, size_text, option_names, shipping from catalog_products order by handle, id`,
        sql`select id, product_id, option_values, weight_lb, shipping from catalog_variants order by product_id, position, id`,
        sql`select key from settings where key = any(${KEYS}::text[])`,
      ])
      return {
        products: products.map((p) => ({ id: String(p.id), handle: String(p.handle), sizeText: String(p.size_text ?? ''), optionNames: p.option_names as string[], shipping: p.shipping ?? null })),
        variants: variants.map((v) => ({ id: String(v.id), productId: String(v.product_id), optionValues: v.option_values as string[], weightLb: v.weight_lb === null ? null : Number(v.weight_lb), shipping: v.shipping ?? null })),
        settings: settings.map((s) => String(s.key)),
      }
    },
    /** Every statement in one non-interactive transaction over HTTP: all land, or none. A write answers how many products it saved. */
    async write(statements: Statement[]): Promise<number[]> {
      const results = await sql.transaction(statements.map((s) => sql.query(s.text, s.params)))
      return results.map((rows, at) => {
        if (!Array.isArray(rows)) return 0
        return statements[at].kind === 'write' ? Number((rows[0] as { saved?: unknown } | undefined)?.saved ?? 0) : rows.length
      })
    },
  }
}
