import { MAX_ORDER_CENTS } from '@/orders/money'
import { feedVariantTitle, photoAddress, type FeedRows, type FeedSettings } from './feed'

// Pricing and freezing a website cart (POST /api/store/checkout). Pure: the cart's variant ids and quantities
// in, the catalog's rows in, the frozen lines out. A price never comes from the request: `unitCents` on a cart
// line is only what the site showed, compared with the catalog's price to say "the price changed".

/** The fewest and the most of one variant in a cart. A quantity outside them is clamped and named in `changes`. */
export const MIN_QUANTITY = 1
export const MAX_QUANTITY = 99
/** The most lines a cart may send. */
export const MAX_CART_LINES = 50

/** A cart line as the site sends it. `unitCents` is the price the site showed: a hint, never used as a price. */
export type CartLine = { variantId: string; quantity: number; unitCents?: number }

/**
 * A line as the checkout row keeps it, and as the order's line is later made from. The ids are null only on a
 * line with no catalog row behind it (a custom link's, task A5); a cart's always has both.
 */
export type FrozenLine = {
  variantId: string | null
  productId: string | null
  /** The product's title. */
  title: string
  /** The variant's title as the feed gives it: its option values joined ' / ', or 'Default Title' with none. */
  variantTitle: string
  /** The product's collection's title, or '' with none: an order line's collection. */
  collection: string
  quantity: number
  unitCents: number
  /** Whether it is sold from stock: false for a website line (made to order), as a line picked in admin is. */
  fromStock: boolean
  /** The photo's absolute address, as the feed gives it, or null with no photo. */
  imageSrc: string | null
  /**
   * What the order's line, and so its build task and project, are named when that is not the customer-facing name
   * (a custom link's shelf: the design, which the studio names after the customer; the customer reads the product's name).
   * Absent: the line is named as the customer reads it (frozenLineName).
   */
  officeTitle?: string
}

/** Why a cart line is not as the site sent it (a link's option has no variant: `variantId` null, reason `price` when its price moved): the variant cannot be bought, its price differs from the one shown, or its quantity was clamped. */
export type CartChange = { variantId: string | null; reason: 'gone' | 'price' | 'quantity' }

/**
 * The catalog rows a cart is priced from: only products On the website (the reader hands in no other), each
 * variant with whether it is for sale. A narrower FeedRows, so the feed's own rows fit.
 */
export type CartRows = {
  collections: Array<Pick<FeedRows['collections'][number], 'id' | 'title'>>
  products: Array<Pick<FeedRows['products'][number], 'id' | 'title' | 'optionNames' | 'collectionId'>>
  variants: FeedRows['variants']
  photos: Array<Pick<FeedRows['photos'][number], 'id' | 'productId' | 'url' | 'pathname' | 'width' | 'height' | 'isDimensions' | 'variantId'>>
}

/** Where photo addresses are built: the feed's own settings. `origin` null: none can be built while the backup is on. */
export type PhotoSettings = { origin: string | null; backup: FeedSettings['backup']; manifest: FeedSettings['manifest'] }

export type Frozen = { lines: FrozenLine[]; subtotalCents: number; changes: CartChange[] }

/** The name of a frozen line for Stripe and for an order's line: `The Chuck, Yellow`, or the bare title with no options. */
export function frozenLineName(line: Pick<FrozenLine, 'title' | 'variantTitle'>): string {
  return line.variantTitle === '' || line.variantTitle === 'Default Title' ? line.title : `${line.title}, ${line.variantTitle}`
}

/** The name the order's line is made with: the office's when the line has one, else what the customer reads. */
export function frozenOrderTitle(line: Pick<FrozenLine, 'title' | 'variantTitle' | 'officeTitle'>): string {
  return line.officeTitle ?? frozenLineName(line)
}

/** What a frozen line costs: its quantity times its price each. */
export function frozenLineCents(line: Pick<FrozenLine, 'quantity' | 'unitCents'>): number {
  return line.quantity * line.unitCents
}

/**
 * The cart, priced and frozen. The same variant twice is one line (the quantities added, in the place of the
 * first). A quantity outside 1 to 99 is clamped (`quantity`). A variant that is missing, off the website (its
 * product is not among the rows) or not for sale is dropped (`gone`). A line whose hint differs from the
 * catalog's price is kept at the catalog's price (`price`). Each variant is named at most once per reason.
 * The photo is the variant's own (the first tied to it that is not the drawing), else the product's first that
 * is not the drawing, at the address the feed gives it; null with none, or while no address can be built.
 */
export function freezeCart(cart: readonly CartLine[], rows: CartRows, photos: PhotoSettings): Frozen {
  const merged = new Map<string, { quantity: number; hints: number[] }>()
  for (const line of cart) {
    const held = merged.get(line.variantId) ?? { quantity: 0, hints: [] }
    held.quantity += line.quantity
    if (line.unitCents !== undefined) held.hints.push(line.unitCents)
    merged.set(line.variantId, held)
  }

  const variants = new Map(rows.variants.map((v) => [v.id, v]))
  const products = new Map(rows.products.map((p) => [p.id, p]))
  const collections = new Map(rows.collections.map((c) => [c.id, c]))
  const canAddress = !photos.backup || photos.origin !== null

  const lines: FrozenLine[] = []
  const changes: CartChange[] = []
  for (const [variantId, asked] of merged) {
    const variant = variants.get(variantId)
    const product = variant ? products.get(variant.productId) : undefined
    if (!variant || !product || !variant.forSale) {
      changes.push({ variantId, reason: 'gone' })
      continue
    }
    const quantity = Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, asked.quantity))
    if (quantity !== asked.quantity) changes.push({ variantId, reason: 'quantity' })
    if (asked.hints.some((hint) => hint !== variant.priceCents)) changes.push({ variantId, reason: 'price' })

    const shots = rows.photos.filter((photo) => photo.productId === product.id && !photo.isDimensions)
    const photo = shots.find((shot) => shot.variantId === variant.id) ?? shots[0]
    lines.push({
      variantId: variant.id,
      productId: product.id,
      title: product.title,
      variantTitle: feedVariantTitle(product.optionNames, variant.optionValues),
      collection: (product.collectionId === null ? undefined : collections.get(product.collectionId))?.title ?? '',
      quantity,
      unitCents: variant.priceCents,
      fromStock: false,
      imageSrc: photo && canAddress ? photoAddress(photo, { origin: photos.origin ?? '', backup: photos.backup, manifest: photos.manifest }).src : null,
    })
  }
  return { lines, subtotalCents: lines.reduce((sum, line) => sum + frozenLineCents(line), 0), changes }
}

/** Stripe's most for one unit amount (`unit_amount`: 8 digits). The order's own most (MAX_ORDER_CENTS) is separate. */
export const MAX_UNIT_CENTS = 99_999_999

/** Whether a frozen cart is one an order can hold (orders' own most) and one Stripe can charge (no unit amount past its own most). */
export function withinOrderLimit(frozen: Pick<Frozen, 'subtotalCents'> & { lines?: readonly Pick<FrozenLine, 'unitCents'>[] }): boolean {
  return frozen.subtotalCents <= MAX_ORDER_CENTS && (frozen.lines ?? []).every((line) => line.unitCents <= MAX_UNIT_CENTS)
}
