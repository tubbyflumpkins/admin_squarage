import 'server-only'
import { asc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { catalogProducts, catalogVariants } from '@/db/schema'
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
