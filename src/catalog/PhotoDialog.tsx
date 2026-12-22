'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Photo from '@/kit/Photo'
import Select from '@/kit/Select'
import Swatch from '@/kit/Swatch'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { removePhoto, savePhoto } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { everyLabel, swatchOf } from './colours'
import { boxVariantOf } from './photoOrder'
import { altNamesOtherValues, variantTitle } from './rules'
import { WHERE_SHOWN, slideshowPerColour, type WebsitePage } from './website'

type PhotoForm = { alt: string; variantId: string | null; isDimensions: boolean }

/** "Belongs to": every option, or one variant. The Select needs a value for every option. */
const EVERY = 'every'

/**
 * One photo's fields: its alt text, the option it belongs to (every option or one variant; offered once the
 * product has options, and with none it is saved as every option) and whether it is the dimensions drawing (which belongs to every option: switched on,
 * Belongs to goes back to every option). On a product with a slideshow for each colour, Belongs to starts from
 * the box the photo is in (`boxVariantOf`: what it shows, as the website files it), not from what it is tied to, so
 * the dialog and the Photos card say the same. What it belongs to is sent only when it was changed here: saving
 * the alt text alone keeps what the photo is tied to and shows. A splotch of the colour it belongs to sits beside Belongs to. Its place
 * among the photos is not here: the Photos card moves it, by dragging or its menu. Remove takes two presses and
 * removes the row only. While a field differs from what it opened with, closing asks first.
 */
function PhotoFields({ photo, optionNames, variants, page, onClose, guard }: { photo: ProductPhoto; optionNames: readonly string[]; variants: readonly Variant[]; page: WebsitePage; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<PhotoForm>(() => ({ alt: photo.alt, variantId: slideshowPerColour(page) ? boxVariantOf(photo, variants) : photo.variantId, isDimensions: photo.isDimensions }))
  const [form, setForm] = useState(start)
  const save = useAction(savePhoto, { onDone: onClose })
  const remove = useAction(removePhoto, { onDone: onClose })
  const changed = form.alt !== start.alt || form.variantId !== start.variantId || form.isDimensions !== start.isDimensions
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const set = (next: Partial<PhotoForm>) => {
    stopAsking()
    setForm((f) => ({ ...f, ...next }))
  }

  // One failure shows at a time: the latest press's
  const clearAll = () => [save, remove].forEach((hook) => hook.clear())
  function submit(e: FormEvent) {
    e.preventDefault()
    clearAll()
    // A product with no options has no Belongs to: its photos belong to every option, whatever a row still says.
    // Else what it belongs to is sent only when it was changed here
    const belongs = optionNames.length === 0 ? { variantId: null } : form.isDimensions || form.variantId === start.variantId ? {} : { variantId: form.variantId }
    void save.run({ id: photo.id, alt: form.alt, ...belongs, isDimensions: form.isDimensions })
  }
  function confirmRemove() {
    clearAll()
    void remove.run({ id: photo.id })
  }

  // Every value the product has: the alt is read by the website, so one that names a value the photo is not marked
  // as showing is warned about (the save still goes through)
  const everyValue = [...new Set(variants.flatMap((v) => v.optionValues))]
  const named = form.isDimensions ? [] : altNamesOtherValues(form.alt, photo.optionValues, everyValue)
  const failure = save.fields.alt ? null : (save.message ?? remove.message)
  const busy = save.busy || remove.busy
  const belongsTo = form.isDimensions ? undefined : variants.find((v) => v.id === form.variantId)
  const look = belongsTo ? swatchOf(page, optionNames, belongsTo.optionValues) : undefined
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <div className="w-32">
          <Photo src={photo.url} alt={photo.alt} fit="contain" sizes="8rem" />
        </div>
        <div className="flex flex-col gap-1.5">
          <TextField label="Alt text" name="alt" value={form.alt} onChange={(alt) => set({ alt })} placeholder="What the photo shows" error={save.fields.alt} autoFocus />
          <Text size="sm" tone="muted">
            On the website: {WHERE_SHOWN[page].alt} Name an option here only when the photo shows it.
          </Text>
        </div>
        {optionNames.length > 0 && (
          <Text size="sm" tone="muted">
            {photo.optionValues.length > 0 ? `Shows: ${photo.optionValues.join(', ')}.` : 'Shows no option in particular.'}
          </Text>
        )}
        {named.length > 0 && (
          <Notice tone="neutral">
            The alt text names {named.join(', ')}, which this photo is not marked as showing. The website may pick it for the wrong option. You can still save.
          </Notice>
        )}
        {optionNames.length > 0 && (
          <div className="flex items-end gap-3">
            <div className="min-w-0 flex-1">
              <Select
                label="Belongs to"
                name="variantId"
                value={form.isDimensions || form.variantId === null ? EVERY : form.variantId}
                options={[{ value: EVERY, label: everyLabel(optionNames) }, ...variants.map((v) => ({ value: v.id, label: variantTitle(v.optionValues) }))]}
                onChange={(value) => set({ variantId: value === null || value === EVERY ? null : value })}
                disabled={form.isDimensions}
                hideEmpty
              />
            </div>
            {look !== undefined && (
              <span className="flex h-[38px] items-center gap-2">
                <Swatch colour={look && 'colour' in look ? look.colour : null} image={look && 'image' in look ? look.image : null} />
                {look === null && (
                  <Text as="span" size="sm" tone="muted">
                    No colour on file
                  </Text>
                )}
              </span>
            )}
          </div>
        )}
        <Toggle label="Dimensions drawing" checked={form.isDimensions} onChange={(isDimensions) => set(isDimensions ? { isDimensions, variantId: null } : { isDimensions })} />
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={busy}>
            Discard
          </Button>
        ) : (
          <>
            <div className="mr-auto">
              <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={confirmRemove} busy={remove.busy} disabled={save.busy} />
            </div>
            <Button onClick={requestClose}>Cancel</Button>
          </>
        )}
        <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** A photo's dialog, open while `photo` is set: "Photo". */
export default function PhotoDialog({
  photo,
  optionNames,
  variants,
  page,
  onClose,
}: {
  photo: ProductPhoto | null
  optionNames: readonly string[]
  variants: readonly Variant[]
  /** Which of the website's pages draws the product: it decides the colours on file. */
  page: WebsitePage
  onClose: () => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={photo !== null} onClose={requestClose} title="Photo" width="w-[min(92vw,520px)]">
      {photo && <PhotoFields key={photo.id} photo={photo} optionNames={optionNames} variants={variants} page={page} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
