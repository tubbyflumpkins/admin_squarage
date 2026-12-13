import 'server-only'
import { asc, eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import { catalogCollections, catalogPhotos, catalogProducts, catalogVariants } from '@/db/schema'
import { leadPhotoOf, type Collection, type Product, type ProductSummary } from './catalog'

function database() {
  if (!db) throw new Error('No database: the catalog cannot be read.')
  return db
}

/** Every collection, in its order: the Products page's tabs and the pickers. Throws with no database. */
export async function listCollections(): Promise<Collection[]> {
  return database()
    .select({ id: catalogCollections.id, handle: catalogCollections.handle, title: catalogCollections.title })
    .from(catalogCollections)
    .orderBy(asc(catalogCollections.position), asc(catalogCollections.createdAt), asc(catalogCollections.id))
}

/**
 * The products, in their order, or one collection's: each with its collection's title, its lead photo (the first
 * by position that is not the dimensions drawing), how many variants it has and their prices. Throws with no
 * database.
 */
export async function listProducts({ collectionId }: { collectionId?: string } = {}): Promise<ProductSummary[]> {
  const store = database()
  const rows = await store
    .select({
      id: catalogProducts.id,
      handle: catalogProducts.handle,
      title: catalogProducts.title,
      collectionTitle: catalogCollections.title,
      onWebsite: catalogProducts.onWebsite,
    })
    .from(catalogProducts)
    .leftJoin(catalogCollections, eq(catalogCollections.id, catalogProducts.collectionId))
    .where(collectionId === undefined ? undefined : eq(catalogProducts.collectionId, collectionId))
    .orderBy(asc(catalogProducts.position), asc(catalogProducts.title), asc(catalogProducts.id))
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const [variants, photos] = await Promise.all([
    store
      .select({ productId: catalogVariants.productId, priceCents: catalogVariants.priceCents })
      .from(catalogVariants)
      .where(inArray(catalogVariants.productId, ids))
      .orderBy(asc(catalogVariants.position), asc(catalogVariants.id)),
    store
      .select({ productId: catalogPhotos.productId, url: catalogPhotos.url, alt: catalogPhotos.alt, position: catalogPhotos.position, isDimensions: catalogPhotos.isDimensions })
      .from(catalogPhotos)
      .where(inArray(catalogPhotos.productId, ids))
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  return rows.map((row) => {
    const prices = variants.filter((variant) => variant.productId === row.id).map((variant) => variant.priceCents)
    return { ...row, leadPhoto: leadPhotoOf(photos.filter((photo) => photo.productId === row.id)), variantCount: prices.length, prices }
  })
}

/** One product with its variants and photos, each in its order; null when there is none with that id. Throws with no database. */
export async function getProduct(id: string): Promise<Product | null> {
  const store = database()
  const [[product], variants, photos] = await Promise.all([
    store
      .select({
        id: catalogProducts.id,
        handle: catalogProducts.handle,
        title: catalogProducts.title,
        description: catalogProducts.description,
        sizeText: catalogProducts.sizeText,
        productType: catalogProducts.productType,
        tags: catalogProducts.tags,
        collectionId: catalogProducts.collectionId,
        collectionTitle: catalogCollections.title,
        optionNames: catalogProducts.optionNames,
        onWebsite: catalogProducts.onWebsite,
      })
      .from(catalogProducts)
      .leftJoin(catalogCollections, eq(catalogCollections.id, catalogProducts.collectionId))
      .where(eq(catalogProducts.id, id))
      .limit(1),
    store
      .select({
        id: catalogVariants.id,
        optionValues: catalogVariants.optionValues,
        priceCents: catalogVariants.priceCents,
        weightLb: catalogVariants.weightLb,
        forSale: catalogVariants.forSale,
      })
      .from(catalogVariants)
      .where(eq(catalogVariants.productId, id))
      .orderBy(asc(catalogVariants.position), asc(catalogVariants.id)),
    store
      .select({
        id: catalogPhotos.id,
        url: catalogPhotos.url,
        alt: catalogPhotos.alt,
        position: catalogPhotos.position,
        isDimensions: catalogPhotos.isDimensions,
        variantId: catalogPhotos.variantId,
      })
      .from(catalogPhotos)
      .where(eq(catalogPhotos.productId, id))
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  if (!product) return null
  return { ...product, variants, photos }
}
