import { variantTitle } from '@/catalog/rules'
import { isBackupPath, type PhotoBackupManifest } from '@/catalog/photoDisplay'

// The product feed the public website reads (GET /api/store/catalog; the design's Part 1). Pure: rows in, the
// feed out, so it is tested without a database. Only products with On the website on are handed in.

export type FeedRows = {
  collections: Array<{ id: string; handle: string; title: string }>
  products: Array<{
    id: string; handle: string; title: string; description: string; productType: string; tags: string[]
    sizeText: string; optionNames: string[]; collectionId: string | null; createdAt: Date; updatedAt: Date
  }>
  variants: Array<{ id: string; productId: string; optionValues: string[]; priceCents: number; forSale: boolean }>
  photos: Array<{
    id: string; productId: string; url: string; pathname: string; alt: string; width: number; height: number
    isDimensions: boolean; variantId: string | null; optionValues: string[]
  }>
}

export type Feed = {
  version: 1
  generatedAt: string
  collections: Array<{ handle: string; title: string; productHandles: string[] }>
  products: FeedProduct[]
}

export type FeedProduct = {
  id: string; handle: string; title: string; description: string; productType: string; tags: string[]
  createdAt: string; updatedAt: string
  availableForSale: boolean
  collections: Array<{ handle: string; title: string }>
  sizeText: string
  options: Array<{ id: string; name: string; values: string[] }>
  variants: Array<{
    id: string; title: string; availableForSale: boolean; priceCents: number
    selectedOptions: Array<{ name: string; value: string }>; imageId: string | null
  }>
  images: Array<{
    id: string; src: string; alt: string; width: number; height: number
    role: 'photo' | 'dimensions'; variantId: string | null; optionValues: string[]
  }>
}

export type FeedSettings = {
  /** The origin photo addresses are built on: no trailing slash. */
  origin: string
  /** PHOTO_BACKUP is on: a photo the manifest has is served by admin's own photo route. */
  backup: boolean
  manifest: PhotoBackupManifest
  now: Date
}

/** The path of a photo's address on admin. Built from the photo's id only, never from a file name. */
export const PHOTO_PATH = '/api/store/photo/'

/**
 * A photo's address and the size of the file that address serves. Backup on and the manifest has the photo (its
 * own entry, a valid backup path): admin's copy, with the copy's own width and height (the copies are light
 * versions of the originals, so the row's numbers may not be true of them). Otherwise the stored address and
 * the row's numbers.
 */
export function photoAddress(
  photo: { id: string; url: string; pathname: string; width: number; height: number },
  { origin, backup, manifest }: Pick<FeedSettings, 'origin' | 'backup' | 'manifest'>,
): { src: string; width: number; height: number } {
  if (backup && Object.hasOwn(manifest, photo.pathname)) {
    const entry = manifest[photo.pathname]
    if (entry && isBackupPath(entry.path) && entry.width > 0 && entry.height > 0) {
      return { src: `${origin}${PHOTO_PATH}${encodeURIComponent(photo.id)}`, width: entry.width, height: entry.height }
    }
  }
  return { src: photo.url, width: photo.width, height: photo.height }
}

/**
 * A variant's title as the website knows it: its option values joined ' / ', or 'Default Title' for no options
 * (rule 1: the value the site's pages already know from Shopify). The checkout's frozen lines use the same one.
 */
export function feedVariantTitle(optionNames: readonly string[], optionValues: readonly string[]): string {
  return optionNames.length === 0 || optionValues.length === 0 ? 'Default Title' : variantTitle(optionValues)
}

/** Admin's rows as the feed. Products come in admin's order; a product with no variant is left out (the site refuses a feed holding one). */
export function buildFeed(rows: FeedRows, settings: FeedSettings): Feed {
  const collectionById = new Map(rows.collections.map((c) => [c.id, c]))
  const variantsOf = new Map<string, FeedRows['variants']>()
  for (const v of rows.variants) variantsOf.set(v.productId, [...(variantsOf.get(v.productId) ?? []), v])
  const photosOf = new Map<string, FeedRows['photos']>()
  for (const p of rows.photos) photosOf.set(p.productId, [...(photosOf.get(p.productId) ?? []), p])

  const products: FeedProduct[] = []
  const handlesOf = new Map<string, string[]>()
  for (const product of rows.products) {
    const variants = variantsOf.get(product.id) ?? []
    if (variants.length === 0) continue
    const photos = photosOf.get(product.id) ?? []
    const collection = product.collectionId === null ? undefined : collectionById.get(product.collectionId)

    const names = product.optionNames
    const options = names.map((name, at) => {
      const values: string[] = []
      for (const v of variants) {
        const value = v.optionValues[at]
        if (value !== undefined && !values.includes(value)) values.push(value)
      }
      return { id: `${product.id}:option:${at}`, name, values }
    })

    products.push({
      id: product.id,
      handle: product.handle,
      title: product.title,
      description: product.description,
      productType: product.productType,
      tags: [...product.tags],
      createdAt: product.createdAt.toISOString(),
      updatedAt: product.updatedAt.toISOString(),
      availableForSale: variants.some((v) => v.forSale),
      collections: collection ? [{ handle: collection.handle, title: collection.title }] : [],
      sizeText: product.sizeText,
      options,
      variants: variants.map((v) => ({
        id: v.id,
        title: feedVariantTitle(names, v.optionValues),
        availableForSale: v.forSale,
        priceCents: v.priceCents,
        selectedOptions: names.flatMap((name, at) => (v.optionValues[at] === undefined ? [] : [{ name, value: v.optionValues[at] }])),
        // the first photo tied to this variant that is not the drawing, in the photos' order
        imageId: photos.find((p) => p.variantId === v.id && !p.isDimensions)?.id ?? null,
      })),
      images: photos.map((p) => ({
        id: p.id,
        ...photoAddress(p, settings),
        alt: p.alt,
        role: p.isDimensions ? ('dimensions' as const) : ('photo' as const),
        // a photo tied to a variant of another product (nothing in the database forbids it) is tied to none
        variantId: p.variantId !== null && variants.some((v) => v.id === p.variantId) ? p.variantId : null,
        optionValues: [...p.optionValues],
      })),
    })
    if (collection) handlesOf.set(collection.id, [...(handlesOf.get(collection.id) ?? []), product.handle])
  }

  return {
    version: 1,
    generatedAt: settings.now.toISOString(),
    // collections in their order; one with no product on the website is left out
    collections: rows.collections.flatMap((c) => {
      const productHandles = handlesOf.get(c.id)
      return productHandles ? [{ handle: c.handle, title: c.title, productHandles }] : []
    }),
    products,
  }
}
