import 'server-only'
import { asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import { catalogProducts, catalogVariants } from '@/db/schema'
import { shippedLines, type ShippedLine } from './productShipping'
import type { RateLine } from './rates'
import { shippingStateOf, type ShippingState } from './shippingSetup'

function database() {
  if (!db) throw new Error('No database: shipping cannot be read.')
  return db
}

/** What shipping is stored on a product and each of its variants, as the card opens it. Null when there is no such product. */
export async function getStoredShipping(productId: string): Promise<{ shipping: unknown; variants: { id: string; shipping: unknown }[] } | null> {
  const store = database()
  const [products, variants] = await Promise.all([
    store.select({ id: catalogProducts.id, shipping: catalogProducts.shipping }).from(catalogProducts).where(eq(catalogProducts.id, productId)).limit(1),
    store.select({ id: catalogVariants.id, shipping: catalogVariants.shipping }).from(catalogVariants).where(eq(catalogVariants.productId, productId)).orderBy(asc(catalogVariants.position), asc(catalogVariants.id)),
  ])
  if (!products[0]) return null
  return { shipping: products[0].shipping, variants }
}

/** Every product's shipping state, for the Products page: what the checkout would find for each. */
export async function listShippingStates(): Promise<{ id: string; onWebsite: boolean; state: ShippingState }[]> {
  const store = database()
  const [products, variants] = await Promise.all([
    store
      .select({ id: catalogProducts.id, onWebsite: catalogProducts.onWebsite, shipping: catalogProducts.shipping })
      .from(catalogProducts)
      .orderBy(asc(catalogProducts.position), asc(catalogProducts.title), asc(catalogProducts.id)),
    store.select({ productId: catalogVariants.productId, shipping: catalogVariants.shipping }).from(catalogVariants),
  ])
  const byProduct = new Map<string, unknown[]>()
  for (const variant of variants) byProduct.set(variant.productId, [...(byProduct.get(variant.productId) ?? []), variant.shipping])
  return products.map((product) => ({ id: product.id, onWebsite: product.onWebsite, state: shippingStateOf(product.shipping, byProduct.get(product.id) ?? []) }))
}

/**
 * How each frozen line of a checkout ships: the variants' and the products' stored shipping, read together by the ids
 * the lines carry (two selects at once, never one per line), then resolved by `shippedLines`. A line whose variant is gone, or
 * whose product is gone, has no set-up. A product that has since left the website still counts: the line was frozen.
 */
export async function shippingOf(lines: readonly RateLine[]): Promise<ShippedLine[]> {
  const variantIds = [...new Set(lines.flatMap((line) => (line.variantId === null ? [] : [line.variantId])))]
  const productIds = [...new Set(lines.flatMap((line) => (line.productId === null ? [] : [line.productId])))]
  const store = database()
  const [variants, products] = await Promise.all([
    variantIds.length === 0 ? [] : store.select({ id: catalogVariants.id, shipping: catalogVariants.shipping }).from(catalogVariants).where(inArray(catalogVariants.id, variantIds)),
    productIds.length === 0 ? [] : store.select({ id: catalogProducts.id, shipping: catalogProducts.shipping }).from(catalogProducts).where(inArray(catalogProducts.id, productIds)),
  ])
  const found = new Set(variants.map((row) => row.id))
  const shipped = shippedLines(lines, {
    variants: new Map(variants.map((row) => [row.id, row.shipping])),
    products: new Map(products.map((row) => [row.id, row.shipping])),
  })
  // A line that names a variant which no longer exists has no set-up, whatever its product holds (a line that never had a variant keeps the product's)
  return shipped.map((one, at) => {
    const variantId = lines[at].variantId
    return variantId !== null && !found.has(variantId) ? { quantity: one.quantity, shipping: null } : one
  })
}
