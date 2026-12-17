import type { ProductPhoto } from './catalog'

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

/**
 * The photos as one box for each variant, in the variants' order, then the box for every option; the dimensions
 * drawing apart (it is in no slideshow). Each box holds its photos in the product's order. A photo tied to a
 * variant the product does not have is with every option.
 */
export function photoBoxes(photos: readonly ProductPhoto[], variants: readonly { id: string }[]): { boxes: PhotoBox[]; drawing: ProductPhoto | null } {
  const known = new Set(variants.map((variant) => variant.id))
  const boxes: PhotoBox[] = [...variants.map((variant) => ({ key: variant.id, variantId: variant.id as string | null, photos: [] as ProductPhoto[] })), { key: EVERY_BOX, variantId: null, photos: [] }]
  const byKey = new Map(boxes.map((box) => [box.key, box]))
  let drawing: ProductPhoto | null = null
  for (const photo of photos) {
    if (photo.isDimensions) drawing ??= photo
    else byKey.get(photo.variantId !== null && known.has(photo.variantId) ? photo.variantId : EVERY_BOX)!.photos.push(photo)
  }
  return { boxes, drawing }
}

/** The photo the website shows for a variant: the first in the product's order that is tied to it and is not the drawing (the feed's `imageId`). */
export function variantPhoto(photos: readonly ProductPhoto[], variantId: string): ProductPhoto | null {
  return photos.find((photo) => photo.variantId === variantId && !photo.isDimensions) ?? null
}

/**
 * The photos after one is put somewhere, as the database does it: taken out, then put just before `before`, or
 * with none after the last photo of its box (the last of all when it has no box, or the box is empty). With a
 * box it then belongs to that variant and shows its values (`valuesOf`), or belongs to every option and shows
 * none. Positions are numbered again from 0. Null when the photo, or the one to go before, is not there.
 */
export function placePhotoIn(
  photos: readonly ProductPhoto[],
  id: string,
  place: PhotoPlace,
  valuesOf: (variantId: string) => readonly string[] | undefined,
): ProductPhoto[] | null {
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
      if (!others[i].isDimensions && others[i].variantId === variantId) {
        at = i + 1
        break
      }
    }
  }
  const moved: ProductPhoto = place.box
    ? { ...me, variantId: place.box.variantId, optionValues: place.box.variantId === null ? [] : [...(valuesOf(place.box.variantId) ?? [])] }
    : me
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
