import type { ProductPhoto } from './catalog'
import { sameValues } from './rules'

// A product's photos have one order (catalog_photos.position), and that is the order the website shows. A colour's
// slideshow is the product's order, kept to that colour's photos, so one order says every slideshow. These are the
// page's side of a move: the boxes it draws, and what a move does, said the same way the database does it
// (placePhotoRow in statements.ts), so the page can show a drag at once and be right when the save comes back. Pure.

/** Where a photo is put: just before another photo, or last (`before: null`); and, with `box`, which variant it then belongs to (null: every option). */
export type PhotoPlace = { before: string | null; box?: { variantId: string | null } }

/** The key of the box for the photos that belong to every option. */
export const EVERY_BOX = 'every'

/** One box of the Photos card: a variant's slideshow (`variantId` its id), or the photos that belong to every option (null). */
export type PhotoBox = { key: string; variantId: string | null; photos: ProductPhoto[] }

/** What a box needs of a variant: its id and its option values. */
export type BoxVariant = { id: string; optionValues: readonly string[] }

/**
 * The variant whose box a photo is in, or null for every option. ONE rule, the website's: its page with a
 * slideshow for each reads what a photo shows (its option values), never the variant it is tied to. So a photo is
 * in the box of the variant whose values are its own (`sameValues`), tied or not; one that shows nothing, or
 * values no variant has (a finish alone on a product with sizes), is with every option. The database says the
 * same (`inBoxSql` in statements.ts; the browser spec holds the two equal): change both together.
 */
export function boxVariantOf(photo: Pick<ProductPhoto, 'optionValues'>, variants: readonly BoxVariant[]): string | null {
  if (photo.optionValues.length === 0) return null
  return variants.find((variant) => sameValues(variant.optionValues, photo.optionValues))?.id ?? null
}

/**
 * The photos as one box for each variant, in the variants' order, then the box for every option; the dimensions
 * drawing apart (it is in no slideshow). Each box holds its photos in the product's order, by `boxVariantOf`.
 */
export function photoBoxes(photos: readonly ProductPhoto[], variants: readonly BoxVariant[]): { boxes: PhotoBox[]; drawing: ProductPhoto | null } {
  const boxes: PhotoBox[] = [...variants.map((variant) => ({ key: variant.id, variantId: variant.id as string | null, photos: [] as ProductPhoto[] })), { key: EVERY_BOX, variantId: null, photos: [] }]
  const byKey = new Map(boxes.map((box) => [box.key, box]))
  let drawing: ProductPhoto | null = null
  for (const photo of photos) {
    if (photo.isDimensions) drawing ??= photo
    else byKey.get(boxVariantOf(photo, variants) ?? EVERY_BOX)!.photos.push(photo)
  }
  return { boxes, drawing }
}

/**
 * What a photo with every option still shows on the website: its option values when it has some that are no one
 * variant's (the website files it by them all the same, such as into every Walnut size), or null.
 */
export function shownApart(photo: Pick<ProductPhoto, 'optionValues'>, variants: readonly BoxVariant[]): readonly string[] | null {
  return photo.optionValues.length > 0 && boxVariantOf(photo, variants) === null ? photo.optionValues : null
}

/** The first photo of a variant's slideshow on a page with a slideshow for each: the first of its box, never the drawing. */
export function slideshowPhoto(photos: readonly ProductPhoto[], variants: readonly BoxVariant[], variantId: string): ProductPhoto | null {
  return photos.find((photo) => !photo.isDimensions && boxVariantOf(photo, variants) === variantId) ?? null
}

/** The photo the website shows for a variant: the first in the product's order that is tied to it and is not the drawing (the feed's `imageId`). */
export function variantPhoto(photos: readonly ProductPhoto[], variantId: string): ProductPhoto | null {
  return photos.find((photo) => photo.variantId === variantId && !photo.isDimensions) ?? null
}

/**
 * The photos after one is put somewhere, as the database does it: taken out, then put just before `before`, or
 * with none after the last photo of its box (the last of all when it has no box, or the box is empty). With a
 * box that is not the one it is in (`boxVariantOf`), it then belongs to that variant and shows its values, or
 * belongs to every option and shows none. Put in the box it is already in, only its place changes: what it is
 * tied to and what it shows are kept, so a reorder never changes which slideshow the website files it in.
 * Positions are numbered again from 0. Null when the photo, or the one to go before, is not there.
 */
export function placePhotoIn(photos: readonly ProductPhoto[], id: string, place: PhotoPlace, variants: readonly BoxVariant[]): ProductPhoto[] | null {
  const me = photos.find((photo) => photo.id === id)
  if (!me) return null
  const others = photos.filter((photo) => photo.id !== id)
  let at = others.length
  if (place.before !== null) {
    at = others.findIndex((photo) => photo.id === place.before)
    if (at === -1) return null
  } else if (place.box) {
    const variantId = place.box.variantId
    for (let i = others.length - 1; i >= 0; i--) {
      if (!others[i].isDimensions && boxVariantOf(others[i], variants) === variantId) {
        at = i + 1
        break
      }
    }
  }
  const target = place.box?.variantId
  const moved: ProductPhoto =
    target === undefined || boxVariantOf(me, variants) === target
      ? me
      : { ...me, variantId: target, optionValues: target === null ? [] : [...(variants.find((variant) => variant.id === target)?.optionValues ?? [])] }
  return [...others.slice(0, at), moved, ...others.slice(at)].map((photo, position) => (photo.position === position ? photo : { ...photo, position }))
}

/**
 * Where a photo goes when it is moved one place earlier or later within `list` (a box's photos, or all of them, in
 * order): just before its neighbour, or before the one after its next neighbour (last when there is none). Null at
 * either end, and for a photo not in the list.
 */
export function stepBefore(list: readonly { id: string }[], id: string, direction: 'earlier' | 'later'): { before: string | null } | null {
  const at = list.findIndex((photo) => photo.id === id)
  if (at === -1) return null
  if (direction === 'earlier') return at === 0 ? null : { before: list[at - 1].id }
  return at >= list.length - 1 ? null : { before: list[at + 2]?.id ?? null }
}

/** Whether putting a photo there would change nothing: it is already just before `before` (or last) in `list`, the photos of the box it is dropped in. */
export function staysPut(list: readonly { id: string }[], id: string, before: string | null): boolean {
  const at = list.findIndex((photo) => photo.id === id)
  if (at === -1) return false
  return before === id || (list[at + 1]?.id ?? null) === before
}
