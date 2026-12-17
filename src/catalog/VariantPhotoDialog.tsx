'use client'

import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import PickGrid from '@/kit/PickGrid'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { placePhoto, setVariantPhoto } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { everyLabel } from './colours'
import { boxVariantOf, slideshowPhoto, variantPhoto } from './photoOrder'
import { variantTitle } from './rules'
import { COLOUR_PHOTO_USE, slideshowPerColour, type WebsitePage } from './website'

function Chooser({ variant, variants, photos, optionNames, page, onClose }: { variant: Variant; variants: readonly Variant[]; photos: readonly ProductPhoto[]; optionNames: readonly string[]; page: WebsitePage; onClose: () => void }) {
  const set = useAction(setVariantPhoto, { onDone: onClose })
  const place = useAction(placePhoto, { onDone: onClose })
  const slideshows = slideshowPerColour(page)
  // The photo this one has now: with a slideshow for each, the first of its slideshow (by what the photos show); else the one tied to it
  const current = slideshows ? slideshowPhoto(photos, variants, variant.id) : variantPhoto(photos, variant.id)
  const homeOf = (photo: ProductPhoto) => (slideshows ? boxVariantOf(photo, variants) : photo.variantId)
  const choices = photos.filter((photo) => !photo.isDimensions)
  const busy = set.busy || place.busy
  const titles = new Map(variants.map((v) => [v.id, variantTitle(v.optionValues)]))
  const every = everyLabel(optionNames)

  function choose(photo: ProductPhoto) {
    if (busy) return
    if (photo.id === current?.id) return onClose()
    set.clear()
    place.clear()
    // A slideshow for each colour: the photo joins this one's and goes first in it. One photo a colour: it is this colour's alone
    if (slideshows) void place.run({ id: photo.id, before: current?.id ?? null, box: { variantId: variant.id } })
    else void set.run({ variantId: variant.id, photoId: photo.id })
  }

  const failure = set.message ?? place.message
  return (
    <>
      <DialogBody>
        <Text size="sm" tone="muted">
          {COLOUR_PHOTO_USE[page]}
        </Text>
        <PickGrid
          label="Photos"
          items={choices}
          itemKey={(photo) => photo.id}
          photoOf={(photo) => photo.url}
          titleOf={(photo) => photo.alt || 'No alt text'}
          metaOf={(photo) => titles.get(homeOf(photo) ?? '') ?? every}
          selected={current?.id ?? null}
          onSelect={choose}
          empty={{ title: 'No photos yet.', hint: 'Add photos in the Photos card below.' }}
        />
        {failure && <Notice tone="danger">{failure}</Notice>}
      </DialogBody>
      <DialogActions>
        {!slideshows && current && (
          <div className="mr-auto">
            <Button onClick={() => void set.run({ variantId: variant.id, photoId: null })} busy={set.busy} disabled={place.busy}>
              No photo
            </Button>
          </div>
        )}
        <Button onClick={onClose}>Cancel</Button>
      </DialogActions>
    </>
  )
}

/**
 * The photo the website shows for one colour, picked from the product's photos: open while `variant` is set. A
 * press on a photo saves and closes. On a product with one photo a colour the photo becomes that colour's alone
 * (any other it had goes to every colour) and No photo takes it away; on one with a slideshow for each colour it
 * joins that colour's slideshow, first. The dimensions drawing is not offered. Rows only: no file is touched.
 */
export default function VariantPhotoDialog({
  variant,
  variants,
  photos,
  optionNames,
  page,
  onClose,
}: {
  variant: Variant | null
  variants: readonly Variant[]
  photos: readonly ProductPhoto[]
  optionNames: readonly string[]
  page: WebsitePage
  onClose: () => void
}) {
  return (
    <Dialog open={variant !== null} onClose={onClose} title={variant ? `Photo for ${variantTitle(variant.optionValues)}` : 'Photo'} width="w-[min(92vw,640px)]">
      {variant && <Chooser key={variant.id} variant={variant} variants={variants} photos={photos} optionNames={optionNames} page={page} onClose={onClose} />}
    </Dialog>
  )
}
