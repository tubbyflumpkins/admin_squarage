import 'server-only'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import { catalogCollections, catalogPhotos, catalogProducts, catalogVariants } from '@/db/schema'
import type { FeedRows } from './feed'

/** The rows of the products On the website, in admin's own order: three reads, no row of any other product. Throws with no database. */
export async function readFeedRows(): Promise<FeedRows> {
  if (!db) throw new Error('No database')
  const products = await db
    .select({
      id: catalogProducts.id, handle: catalogProducts.handle, title: catalogProducts.title,
      description: catalogProducts.description, productType: catalogProducts.productType, tags: catalogProducts.tags,
      sizeText: catalogProducts.sizeText, optionNames: catalogProducts.optionNames, collectionId: catalogProducts.collectionId,
      createdAt: catalogProducts.createdAt, updatedAt: catalogProducts.updatedAt,
    })
    .from(catalogProducts)
    .where(eq(catalogProducts.onWebsite, true))
    .orderBy(asc(catalogProducts.position), asc(catalogProducts.title), asc(catalogProducts.id))
  const ids = products.map((p) => p.id)
  const [collections, variants, photos] = await Promise.all([
    db.select({ id: catalogCollections.id, handle: catalogCollections.handle, title: catalogCollections.title })
      .from(catalogCollections)
      .orderBy(asc(catalogCollections.position), asc(catalogCollections.createdAt), asc(catalogCollections.id)),
    ids.length === 0 ? [] : db
      .select({ id: catalogVariants.id, productId: catalogVariants.productId, optionValues: catalogVariants.optionValues, priceCents: catalogVariants.priceCents, forSale: catalogVariants.forSale })
      .from(catalogVariants)
      .where(inArray(catalogVariants.productId, ids))
      .orderBy(asc(catalogVariants.position), asc(catalogVariants.id)),
    ids.length === 0 ? [] : db
      .select({
        id: catalogPhotos.id, productId: catalogPhotos.productId, url: catalogPhotos.url, pathname: catalogPhotos.pathname,
        alt: catalogPhotos.alt, width: catalogPhotos.width, height: catalogPhotos.height, isDimensions: catalogPhotos.isDimensions,
        variantId: catalogPhotos.variantId, optionValues: catalogPhotos.optionValues,
      })
      .from(catalogPhotos)
      .where(inArray(catalogPhotos.productId, ids))
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  return { collections, products, variants, photos }
}

/** A photo's pathname, only when its product is On the website: the one lookup the photo route makes. */
export async function photoPathname(id: string): Promise<string | null> {
  if (!db) throw new Error('No database')
  const [row] = await db
    .select({ pathname: catalogPhotos.pathname })
    .from(catalogPhotos)
    .innerJoin(catalogProducts, eq(catalogProducts.id, catalogPhotos.productId))
    .where(and(eq(catalogPhotos.id, id), eq(catalogProducts.onWebsite, true)))
    .limit(1)
  return row?.pathname ?? null
}
