'use client'

import { startTransition, useOptimistic, useState } from 'react'
import Card from '@/kit/Card'
import EmptyState from '@/kit/EmptyState'
import FilePicker from '@/kit/FilePicker'
import type { MenuItem } from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import SortGrid, { type SortBox, type SortDrop } from '@/kit/SortGrid'
import Swatch from '@/kit/Swatch'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { placePhoto } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { everyLabel, swatchOf, type SwatchLook } from './colours'
import PhotoDialog from './PhotoDialog'
import { UPLOADS_PAUSED } from './photoDisplay'
import { EVERY_BOX, boxVariantOf, photoBoxes, placePhotoIn, shownApart, stepBefore, undoOf, type PhotoPlace } from './photoOrder'
import PhotoUndoLine, { type LastMove } from './PhotoUndoLine'
import { PHOTO_TYPES, variantTitle } from './rules'
import { sendPhotos, type Failure } from './upload'
import { slideshowPerColour, type WebsitePage } from './website'

/** The one grid of a product with one slideshow. */
const ALL_BOX = 'all'
/** The box of the dimensions drawing, on a product with a box a colour: it is in no slideshow, so nothing drags in or out. */
const DRAWING_BOX = 'drawing'

const swatch = (look: SwatchLook | null | undefined, size: 'sm' | 'md' = 'md') =>
  look === undefined ? undefined : <Swatch colour={look && 'colour' in look ? look.colour : null} image={look && 'image' in look ? look.image : null} size={size} />

/**
 * A product's "Photos": **Add photos** (several at once, each measured, uploaded straight to the photo store and
 * recorded, one at a time, a line counting along; a file that fails is named and the rest carry on), then the
 * photos in the order the website shows them, rearranged by dragging.
 *
 * A product the website gives one slideshow (a chair, a tiled table) has one grid. A product whose slideshow
 * differs by colour (the website's Warped page) has a box for each of its variants, each that one's slideshow in
 * order, and a box for the photos every colour shows; a photo dragged to another box then belongs to that colour
 * and shows its values, and keeps its place in the product's one order (so moved back, every row is as it was; it
 * shows in the new box where that place puts it, and a drag inside the box does the rest). A box is by what a
 * photo SHOWS (its option values, `boxVariantOf`), as the website files it, never by what it is tied to; one with
 * every colour that still shows something (a finish alone) says so on its tile, and that another box changes it. A move inside a box rearranges
 * that box's photos among the places they hold and changes nothing else. The dimensions drawing sits apart there: it
 * is in no slideshow.
 *
 * A drag shows at once and is saved behind it (`placePhoto`: rows only, never a file), said by the photos' ids so
 * a move from a page that is behind lands where it was meant or is refused; a refusal is a toast and the photos
 * go back to what is stored. Each tile's small menu has the same moves for keyboard and touch. A move that saved
 * leaves a line saying what it did, with **Undo** (PhotoUndoLine): every row back exactly as it was. A photo opens
 * its dialog. With no store connected the card says so at once and Add photos is disabled; the rest works as ever.
 */
export default function PhotosCard({
  productId,
  optionNames,
  variants,
  photos,
  page,
  storeConnected,
  uploadsPaused = false,
}: {
  productId: string
  optionNames: string[]
  variants: Variant[]
  photos: ProductPhoto[]
  /** Which of the website's pages draws the product: one slideshow, or one for each colour. */
  page: WebsitePage
  /** Whether the photo store is connected (blob.ts), read by the page. */
  storeConnected: boolean
  /** Whether uploads are paused while the repo backup is on (PHOTO_BACKUP, photoDisplay.ts), read by the page. */
  uploadsPaused?: boolean
}) {
  const toast = useToast()
  const [progress, setProgress] = useState<{ at: number; total: number } | null>(null)
  const [failures, setFailures] = useState<Failure[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [last, setLast] = useState<LastMove | null>(null)
  // What is drawn: the stored photos with the moves still being saved already made, the way the database makes them
  const [shown, moveShown] = useOptimistic(photos, (now: ProductPhoto[], move: { id: string; place: PhotoPlace }) => placePhotoIn(now, move.id, move.place, variants) ?? now)
  const opened = shown.find((photo) => photo.id === openId) ?? null
  const titles = new Map(variants.map((variant) => [variant.id, variantTitle(variant.optionValues)]))
  // With no options there is nothing a photo belongs to: no option on a tile, none in its dialog
  const hasOptions = optionNames.length > 0
  const boxed = hasOptions && slideshowPerColour(page)
  const every = everyLabel(optionNames)
  const numberOf = new Map(shown.map((photo, at) => [photo.id, at + 1]))

  async function add(files: File[]) {
    setFailures([])
    setProgress({ at: 1, total: files.length })
    try {
      setFailures(await sendPhotos(productId, files, (step, total) => setProgress({ at: step, total })))
    } finally {
      setProgress(null)
    }
  }

  /** What a move did, for the line beside Undo: where the photo went, and where it sits in a box it joined (the first leads that slideshow). */
  function saidOf(after: readonly ProductPhoto[], id: string, joined: boolean): string {
    const at = after.findIndex((photo) => photo.id === id)
    const name = after[at].alt || `Photo ${at + 1}`
    if (!joined) return `Moved ${name}.`
    const target = boxVariantOf(after[at], variants)
    const box = photoBoxes(after, variants).boxes.find((one) => one.variantId === target)?.photos ?? []
    const nth = box.findIndex((photo) => photo.id === id)
    const where = box.length < 2 ? '' : nth === 0 ? ' It is first there.' : nth === box.length - 1 ? ' It is last there.' : ` It is number ${nth + 1} there.`
    return `Moved ${name} to ${labelOf(target)}.${where}`
  }

  /**
   * Shows the move at once and saves it. The page keeps the move until the save is back with the stored photos; a
   * refusal is a toast. Saved, it can be undone: the line under the photos says what it did.
   */
  function move(id: string, place: PhotoPlace) {
    const me = shown.find((photo) => photo.id === id)
    const after = placePhotoIn(shown, id, place, variants)
    const undo = after && undoOf(shown, after, id)
    const moved: LastMove | null = me && after && undo ? { undo, said: saidOf(after, id, boxed && boxVariantOf(me, variants) !== boxVariantOf(after.find((photo) => photo.id === id)!, variants)) } : null
    startTransition(async () => {
      moveShown({ id, place })
      const result = await callAction(placePhoto, { id, ...place })
      setLast(result.ok ? moved : null)
      if (!result.ok) toast.show(result.message, 'danger')
    })
  }

  const { boxes: byVariant, drawing } = photoBoxes(shown, variants)
  /** The box a tile is in, and that box's photos in order: what Move earlier and Move later step through. */
  const boxOf = (photo: ProductPhoto) => (boxed ? byVariant.find((box) => box.photos.some((other) => other.id === photo.id)) : undefined)
  const labelOf = (variantId: string | null) => (variantId === null ? every : (titles.get(variantId) ?? every))

  const boxes: SortBox<ProductPhoto>[] = boxed
    ? [
        ...byVariant.map((box) => {
          const variant = variants.find((one) => one.id === box.variantId)
          const look = variant ? swatchOf(page, optionNames, variant.optionValues) : undefined
          return {
            key: box.key,
            label: labelOf(box.variantId),
            mark: swatch(look),
            note: look === null ? 'No colour on file' : undefined,
            items: box.photos,
            empty: box.variantId === null ? 'No photos here. A photo here shows whatever is picked.' : 'No photos yet. Drag one here.',
          }
        }),
        ...(drawing ? [{ key: DRAWING_BOX, label: 'Dimensions drawing', items: [drawing], fixed: true }] : []),
      ]
    : [{ key: ALL_BOX, items: shown }]

  function dropped(key: string, to: SortDrop) {
    if (to.box === DRAWING_BOX) return
    if (!boxed) return move(key, { before: to.before })
    const box = { variantId: to.box === EVERY_BOX ? null : to.box }
    const from = byVariant.find((one) => one.photos.some((photo) => photo.id === key))
    // Inside its box: a place among that box's photos. Into another box: what it belongs to changes, its place in
    // the product's order does not (so moving it back puts every row back)
    move(key, from?.key === to.box ? { before: to.before, box } : { box })
  }

  function menuOf(photo: ProductPhoto): { label: string; items: MenuItem[] } | undefined {
    const name = photo.alt || `Photo ${numberOf.get(photo.id)}`
    const home = boxOf(photo)
    if (boxed && !home) return undefined
    const list = home ? home.photos : shown
    const within = home ? { box: { variantId: home.variantId } } : {}
    const earlier = stepBefore(list, photo.id, 'earlier')
    const later = stepBefore(list, photo.id, 'later')
    const items: MenuItem[] = [
      ...(earlier ? [{ label: 'Move earlier', onSelect: () => move(photo.id, { ...earlier, ...within }) }] : []),
      ...(later ? [{ label: 'Move later', onSelect: () => move(photo.id, { ...later, ...within }) }] : []),
      ...(list.length > 2 && list[0].id !== photo.id && list[1].id !== photo.id ? [{ label: 'Move to the front', onSelect: () => move(photo.id, { before: list[0].id, ...within }) }] : []),
      ...(home ? byVariant.filter((box) => box.key !== home.key).map((box) => ({ label: `Move to ${labelOf(box.variantId)}`, onSelect: () => move(photo.id, { box: { variantId: box.variantId } }) })) : []),
    ]
    return items.length > 0 ? { label: `Move ${name}`, items } : undefined
  }

  return (
    <Card title="Photos" action={<FilePicker label="Add photos" accept={PHOTO_TYPES.join(',')} multiple size="sm" disabled={!storeConnected || uploadsPaused || progress !== null} onFiles={(files) => void add(files)} />}>
      <div className="flex flex-col gap-4">
        {progress && (
          <div role="status">
            <Text size="sm" tone="muted">
              Uploading {progress.at} of {progress.total}
            </Text>
          </div>
        )}
        {uploadsPaused ? (
          <Notice tone="neutral">{UPLOADS_PAUSED}</Notice>
        ) : (
          !storeConnected && <Notice tone="neutral">Photo storage is not connected yet.</Notice>
        )}
        {failures.length > 0 && (
          <Notice tone="danger">
            {failures.map((failure, i) => (
              <span key={i} className="block">
                {failure.name}: {failure.why}
              </span>
            ))}
          </Notice>
        )}
        {shown.length === 0 ? (
          <EmptyState title="No photos yet." hint="The first one leads on the Products page." />
        ) : (
          <>
            <Text size="sm" tone="muted">
              {boxed
                ? 'Each box is the slideshow the website shows for that one, in this order. Drag a photo to reorder it, or into another box to change what it belongs to. Moved back, it is where it was.'
                : 'Drag a photo to reorder. This is the order the website shows.'}
            </Text>
            <SortGrid
              label="Photos"
              boxes={boxes}
              itemKey={(photo) => photo.id}
              photoOf={(photo) => photo.url}
              titleOf={(photo) => photo.alt || `Photo ${numberOf.get(photo.id)}`}
              metaOf={(photo) => {
                if (!hasOptions) return undefined
                if (!boxed) return labelOf(photo.variantId)
                // With every option, yet it shows something: the website files it by that all the same. No screen can
                // give a photo such values, so the tile says before any move that another box replaces them (Undo
                // gives them back; a move back by hand does not)
                const apart = shownApart(photo, variants)
                return apart ? `Shows ${variantTitle(apart)} on the website. Another box changes that.` : undefined
              }}
              markOf={(photo) => {
                const variant = boxed ? undefined : variants.find((one) => one.id === photo.variantId)
                return variant ? swatch(swatchOf(page, optionNames, variant.optionValues), 'sm') : undefined
              }}
              pillOf={(photo) => (photo.isDimensions && !boxed ? <Pill>Dimensions</Pill> : undefined)}
              menuOf={menuOf}
              onSelect={(photo) => setOpenId(photo.id)}
              onMove={dropped}
              across={boxed ? 'box' : 'place'}
            />
            <PhotoUndoLine photos={shown} last={last} onDone={() => setLast(null)} />
            <Text size="sm" tone="muted">
              The first photo that is not the drawing leads on the Products page.
            </Text>
          </>
        )}
      </div>
      <PhotoDialog photo={opened} optionNames={optionNames} variants={variants} page={page} onClose={() => setOpenId(null)} />
    </Card>
  )
}
