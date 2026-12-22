// What the catalog is, for the pages and the actions alike: its shapes and the small rules about them that a
// client component may use too (pure, no database). The handle and price rules are in rules.ts.

export type Collection = { id: string; handle: string; title: string }

/** A product's photo as a page shows it. */
export type PhotoRef = { url: string; alt: string }

/** One product on the Products page. */
export type ProductSummary = {
  id: string
  handle: string
  title: string
  collectionTitle: string | null
  onWebsite: boolean
  /** The first photo by position that is not the dimensions drawing; null with none. */
  leadPhoto: PhotoRef | null
  variantCount: number
  /** Each variant's price in cents, in the variants' order. */
  prices: number[]
}

export type Variant = { id: string; optionValues: string[]; priceCents: number; weightLb: number | null; forSale: boolean }

export type ProductPhoto = PhotoRef & {
  id: string
  position: number
  isDimensions: boolean
  variantId: string | null
  /** The option values the photo shows: what the website uses to pick it for a finish, a size or a colour. */
  optionValues: string[]
}

/** One product on its own page, its variants and photos in their order. */
export type Product = {
  id: string
  handle: string
  title: string
  description: string
  sizeText: string
  productType: string
  tags: string[]
  collectionId: string | null
  collectionTitle: string | null
  /** Its collection's handle, or null: the website picks the page that draws a product by it (website.ts). */
  collectionHandle: string | null
  optionNames: string[]
  /** The labs design it is made from (a preset's id or a saved design's), or null. */
  designId: string | null
  onWebsite: boolean
  variants: Variant[]
  photos: ProductPhoto[]
}

/** A variant as the order page's picker offers it: its id, its option values, its price and whether it is for sale. */
export type PickableVariant = { id: string; optionValues: string[]; priceCents: number; forSale: boolean }

/**
 * A product as the order page's picker offers it: its title, its collection's title, its lead photo's address
 * (never the photo itself), whether it is on the website, and its variants in their order (at least one).
 */
export type PickableProduct = {
  id: string
  title: string
  collectionTitle: string | null
  onWebsite: boolean
  leadPhoto: PhotoRef | null
  variants: PickableVariant[]
}

/** The products whose title or collection holds `search` (without case, trimmed; blank is all), in their order. */
export function productsMatching<P extends { title: string; collectionTitle: string | null }>(products: readonly P[], search: string): P[] {
  const words = search.trim().toLowerCase()
  if (words === '') return [...products]
  return products.filter((product) => product.title.toLowerCase().includes(words) || (product.collectionTitle ?? '').toLowerCase().includes(words))
}

/** A product's address on the website: `/products/the-chuck`. */
export function productPath(handle: string): string {
  return `/products/${handle}`
}

/** Tags typed as one comma-separated line: each trimmed, without blanks or repeats, in the order typed. */
export function tagsOf(text: string): string[] {
  const tags: string[] = []
  for (const part of text.split(',')) {
    const tag = part.trim()
    if (tag !== '' && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

/** Tags written as the dialog shows them: `walnut, shelf`. */
export function tagsText(tags: readonly string[]): string {
  return tags.join(', ')
}

/** The photo a product is shown by: the first by position that is not the dimensions drawing, or null. */
export function leadPhotoOf(photos: readonly { url: string; alt: string; position: number; isDimensions: boolean }[]): PhotoRef | null {
  let lead: (typeof photos)[number] | null = null
  for (const photo of photos) if (!photo.isDimensions && (lead === null || photo.position < lead.position)) lead = photo
  return lead === null ? null : { url: lead.url, alt: lead.alt }
}

/** The collection the address asks for (`?collection=<handle>`), or null for All: none asked, or one that is not there. */
export function pickCollection<C extends { handle: string }>(asked: string | string[] | undefined, collections: readonly C[]): C | null {
  if (typeof asked !== 'string' || asked === '') return null
  return collections.find((collection) => collection.handle === asked) ?? null
}

/** The Products page's address for a tab: All, or one collection. */
export function productsHref(collectionHandle: string | null): string {
  return collectionHandle === null ? '/products' : `/products?collection=${encodeURIComponent(collectionHandle)}`
}
