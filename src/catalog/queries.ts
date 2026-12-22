import 'server-only'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '@/db'
import { catalogCollections, catalogPhotos, catalogProducts, catalogVariants, labsDesigns } from '@/db/schema'
import { leadPhotoOf, type Collection, type PickableProduct, type Product, type ProductSummary } from './catalog'
import { designKind, presetRef, savedThumbUrl, type DesignRef } from './designs'
import manifest from './photoBackup.json'
import { displayAddress, photoBackupOn } from './photoDisplay'
import { PRESETS } from './presets'

function database() {
  if (!db) throw new Error('No database: the catalog cannot be read.')
  return db
}

/**
 * A photo row as a page shows it: its address the one to display (the repo backup's while PHOTO_BACKUP is on and
 * the manifest has it, else the stored one; photoDisplay.ts), its pathname dropped. Every read that hands a page a
 * photo's address goes through here; writes never do.
 */
function shown<P extends { url: string; pathname: string }>({ pathname, ...photo }: P): Omit<P, 'pathname'> {
  return { ...photo, url: displayAddress({ url: photo.url, pathname }, { backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }) }, manifest) }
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
      .select({ productId: catalogPhotos.productId, url: catalogPhotos.url, pathname: catalogPhotos.pathname, alt: catalogPhotos.alt, position: catalogPhotos.position, isDimensions: catalogPhotos.isDimensions })
      .from(catalogPhotos)
      .where(inArray(catalogPhotos.productId, ids))
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  return rows.map((row) => {
    const prices = variants.filter((variant) => variant.productId === row.id).map((variant) => variant.priceCents)
    return { ...row, leadPhoto: leadPhotoOf(photos.filter((photo) => photo.productId === row.id).map(shown)), variantCount: prices.length, prices }
  })
}

/**
 * Every product with its variants, for the order page's picker: each product's title, its collection's title,
 * whether it is on the website and its lead photo's address; each variant's values, price and whether it is for
 * sale; all in their order. Products off the website and variants not for sale are in it: the office sells what
 * it likes. Plain data, a few dozen rows: no photo is read. The one catalog read the orders page makes besides
 * listCollections, and it asks for no section: the page that calls it is guarded by `orders`. Throws with no database.
 */
export async function listPickable(): Promise<PickableProduct[]> {
  const store = database()
  const [rows, variants, photos] = await Promise.all([
    store
      .select({ id: catalogProducts.id, title: catalogProducts.title, collectionTitle: catalogCollections.title, onWebsite: catalogProducts.onWebsite })
      .from(catalogProducts)
      .leftJoin(catalogCollections, eq(catalogCollections.id, catalogProducts.collectionId))
      .orderBy(asc(catalogProducts.position), asc(catalogProducts.title), asc(catalogProducts.id)),
    store
      .select({
        id: catalogVariants.id,
        productId: catalogVariants.productId,
        optionValues: catalogVariants.optionValues,
        priceCents: catalogVariants.priceCents,
        forSale: catalogVariants.forSale,
      })
      .from(catalogVariants)
      .orderBy(asc(catalogVariants.position), asc(catalogVariants.id)),
    store
      .select({ productId: catalogPhotos.productId, url: catalogPhotos.url, pathname: catalogPhotos.pathname, alt: catalogPhotos.alt, position: catalogPhotos.position, isDimensions: catalogPhotos.isDimensions })
      .from(catalogPhotos)
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  return rows.flatMap((row) => {
    const own = variants
      .filter((variant) => variant.productId === row.id)
      .map((variant) => ({ id: variant.id, optionValues: variant.optionValues, priceCents: variant.priceCents, forSale: variant.forSale }))
    // A product with no variant (made between two reads) cannot be picked
    if (own.length === 0) return []
    return [{ ...row, leadPhoto: leadPhotoOf(photos.filter((photo) => photo.productId === row.id).map(shown)), variants: own }]
  })
}

/** Whether there is a product with this id: the photo upload route asks before it hands out a token. Throws with no database. */
export async function productExists(id: string): Promise<boolean> {
  const [row] = await database().select({ id: catalogProducts.id }).from(catalogProducts).where(eq(catalogProducts.id, id)).limit(1)
  return row !== undefined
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
        collectionHandle: catalogCollections.handle,
        optionNames: catalogProducts.optionNames,
        designId: catalogProducts.designId,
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
        pathname: catalogPhotos.pathname,
        alt: catalogPhotos.alt,
        position: catalogPhotos.position,
        isDimensions: catalogPhotos.isDimensions,
        variantId: catalogPhotos.variantId,
        optionValues: catalogPhotos.optionValues,
      })
      .from(catalogPhotos)
      .where(eq(catalogPhotos.productId, id))
      .orderBy(asc(catalogPhotos.position), asc(catalogPhotos.id)),
  ])
  if (!product) return null
  return { ...product, variants, photos: photos.map(shown) }
}

// Labs' designs. Labs owns `labs_designs` and this app only reads it. A saved design's drawing can be hundreds of
// kilobytes, so no list ever selects `svg_preview`: each is served on its own by the thumb route.

/** What a saved design is, without its drawing. */
const designFields = { id: labsDesigns.id, name: labsDesigns.name, collection: labsDesigns.collection, variant: labsDesigns.variant }

function savedRef(row: { id: string; name: string; collection: string; variant: string | null }): DesignRef {
  return { ...row, kind: 'saved', thumbUrl: savedThumbUrl(row.id) }
}

/** Every design a product can be made from: labs' presets in labs' order, then the saved designs not deleted, newest first. */
export async function listDesigns(): Promise<DesignRef[]> {
  const rows = await database().select(designFields).from(labsDesigns).where(isNull(labsDesigns.deletedAt)).orderBy(desc(labsDesigns.createdAt), desc(labsDesigns.id))
  return [...PRESETS.map(presetRef), ...rows.map(savedRef)]
}

/**
 * One design by id, or null: a preset no longer in the manifest, or a saved design that is gone or deleted. A
 * preset is found without a read. Throws with no database for a saved one.
 */
export async function getDesign(id: string): Promise<DesignRef | null> {
  if (designKind(id) === 'preset') {
    const preset = PRESETS.find((p) => p.id === id)
    return preset ? presetRef(preset) : null
  }
  const [row] = await database()
    .select(designFields)
    .from(labsDesigns)
    .where(and(eq(labsDesigns.id, id), isNull(labsDesigns.deletedAt)))
    .limit(1)
  return row ? savedRef(row) : null
}

/** A saved design's drawing (an SVG document as labs stored it), or null: none, blank, deleted, or a preset's id. */
export async function getSavedDesignThumb(id: string): Promise<string | null> {
  if (designKind(id) === 'preset') return null
  const [row] = await database()
    .select({ svg: labsDesigns.svgPreview })
    .from(labsDesigns)
    .where(and(eq(labsDesigns.id, id), isNull(labsDesigns.deletedAt)))
    .limit(1)
  return row?.svg ? row.svg : null
}
