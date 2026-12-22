import type { ProductPhoto } from './catalog'
import { sameValues } from './rules'

// A product's photos have one order (catalog_photos.position), and that is the order the website shows. A colour's
// slideshow is the product's order, kept to that colour's photos, so one order says every slideshow. These are the
// page's side of a move: the boxes it draws, and what a move does, said the same way the database does it
// (placePhotoRow in statements.ts), so the page can show a drag at once and be right when the save comes back. Pure.

/**
 * Where a photo is put.
 * - With no `box` (a product with one grid): just before another photo (`before`), or last (`before: null`).
 * - With `box` (a product with a box for each variant; null: every option's): it goes in that box. With no
 *   `before` it keeps its place in the product's order: only what it belongs to changes. With `before` it is also
 *   given a place among that box's photos: just before one of them, or last of them (null).
 */
export type PhotoPlace = { before?: string | null; box?: { variantId: string | null } }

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
 * The photos after one is put somewhere, as the database does it (placePhotoRow). Null when the photo, or the one
 * to go before, is not there to be moved so. Positions are numbered again from 0.
 *
 * With no box (one grid): taken out, then put just before `before`, or last.
 *
 * With a box, two rules that make every move one the page can undo exactly:
 * - **A move to another box never changes a photo's place in the product's order.** It then belongs to that
 *   variant and shows its values (every option: none of either), and that is all that is written. Moved back, every
 *   row is as it was.
 * - **A place among a box's photos rearranges that box's photos among the places they already hold.** No photo of
 *   another box moves. So a reorder is undone by the reverse reorder, whatever lies between the box's photos.
 * Put in the box it is already in (`boxVariantOf`), what it is tied to and what it shows are kept, so a reorder
 * never changes which slideshow the website files it in. The drawing is in no box: null.
 */
export function placePhotoIn(photos: readonly ProductPhoto[], id: string, place: PhotoPlace, variants: readonly BoxVariant[]): ProductPhoto[] | null {
  const me = photos.find((photo) => photo.id === id)
  if (!me) return null
  const numbered = (list: readonly ProductPhoto[]) => list.map((photo, position) => (photo.position === position ? photo : { ...photo, position }))
  if (place.box === undefined) {
    if (place.before === undefined) return null
    const others = photos.filter((photo) => photo.id !== id)
    const at = place.before === null ? others.length : others.findIndex((photo) => photo.id === place.before)
    return at === -1 ? null : numbered([...others.slice(0, at), me, ...others.slice(at)])
  }
  if (me.isDimensions) return null
  const target = place.box.variantId
  const moved: ProductPhoto =
    boxVariantOf(me, variants) === target ? me : { ...me, variantId: target, optionValues: target === null ? [] : [...(variants.find((variant) => variant.id === target)?.optionValues ?? [])] }
  const list = photos.map((photo) => (photo.id === id ? moved : photo))
  if (place.before === undefined) return numbered(list)
  // The box's photos with this one, in the product's order, and the places they hold
  const places = list.flatMap((photo, at) => (photo.id === id || (!photo.isDimensions && boxVariantOf(photo, variants) === target) ? [at] : []))
  const others = places.map((at) => list[at]).filter((photo) => photo.id !== id)
  const rank = place.before === null ? others.length : others.findIndex((photo) => photo.id === place.before)
  if (rank === -1) return null
  const order = [...others.slice(0, rank), moved, ...others.slice(rank)]
  const next = [...list]
  places.forEach((at, nth) => (next[at] = order[nth]))
  return numbered(next)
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

/** What a photo is tied to (a variant, or none) and what it shows. */
export type PhotoTie = { variantId: string | null; optionValues: string[] }

/**
 * One move, said so it can be put back exactly (`undoPhotoMove`; restorePhotoRows in statements.ts): every photo
 * of the product with the position the move left it at and the one it had, and what the moved photo was tied to
 * and showed, after and before. Positions are the stored numbers, gaps and all, so Undo writes back the very rows.
 */
export type PhotoUndo = { id: string; rows: { id: string; left: number; was: number }[]; left: PhotoTie; was: PhotoTie }

const tieOf = (photo: ProductPhoto): PhotoTie => ({ variantId: photo.variantId, optionValues: [...photo.optionValues] })
const sameTie = (a: PhotoTie, b: PhotoTie) => a.variantId === b.variantId && a.optionValues.length === b.optionValues.length && a.optionValues.every((value, at) => value === b.optionValues[at])

/**
 * How to undo the move of photo `id` that turned `before` into `after` (`placePhotoIn`'s answer). Null when the
 * move changed nothing, or the two are not the same photos, or two photos shared a stored position before (old
 * rows may): the database puts back only positions that are all different, and the move has numbered them apart,
 * so the next move can be undone.
 */
export function undoOf(before: readonly ProductPhoto[], after: readonly ProductPhoto[], id: string): PhotoUndo | null {
  const was = new Map(before.map((photo) => [photo.id, photo]))
  const mine = was.get(id)
  const moved = after.find((photo) => photo.id === id)
  if (!mine || !moved || was.size !== before.length || after.length !== before.length || after.some((photo) => !was.has(photo.id))) return null
  const rows = after.map((photo) => ({ id: photo.id, left: photo.position, was: was.get(photo.id)!.position }))
  if (new Set(rows.map((row) => row.was)).size !== rows.length) return null
  const undo = { id, rows, left: tieOf(moved), was: tieOf(mine) }
  return rows.some((row) => row.left !== row.was) || !sameTie(undo.left, undo.was) ? undo : null
}

/**
 * Whether the photos are still exactly as a move left them: the same photos, each at the position it was left at,
 * the moved one tied to and showing what the move gave it. The database asks the same before it puts anything
 * back; the page asks it to know whether Undo can still be offered.
 */
export function leftAsMoved(photos: readonly ProductPhoto[], undo: PhotoUndo): boolean {
  const left = new Map(undo.rows.map((row) => [row.id, row.left]))
  if (photos.length !== undo.rows.length || left.size !== undo.rows.length) return false
  return photos.every((photo) => left.get(photo.id) === photo.position && (photo.id !== undo.id || sameTie(tieOf(photo), undo.left)))
}
