'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Photo from '@/kit/Photo'
import Select from '@/kit/Select'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { movePhoto, removePhoto, savePhoto } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { altNamesOtherValues, variantTitle } from './rules'

type PhotoForm = { alt: string; variantId: string | null; isDimensions: boolean }

/** "Belongs to": every option, or one variant. The Select needs a value for every option. */
const EVERY = 'every'

/** Where the photo is among the product's photos: its place, and how many there are. */
export type PhotoPlace = { at: number; count: number }

/**
 * One photo's fields: its alt text, the option it belongs to (every option or one variant; offered once the
 * product has options, and with none it is saved as every option) and whether it is the dimensions drawing (which belongs to every option: switched on,
 * Belongs to goes back to every option). Move earlier and Move later act at once and keep the dialog open;
 * Remove takes two presses and removes the row only. While a field differs from what it opened with, closing
 * asks first.
 */
function PhotoFields({ photo, place, optionNames, variants, onClose, guard }: { photo: ProductPhoto; place: PhotoPlace; optionNames: readonly string[]; variants: readonly Variant[]; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<PhotoForm>(() => ({ alt: photo.alt, variantId: photo.variantId, isDimensions: photo.isDimensions }))
  const [form, setForm] = useState(start)
  const save = useAction(savePhoto, { onDone: onClose })
  const move = useAction(movePhoto)
  const remove = useAction(removePhoto, { onDone: onClose })
  const changed = form.alt !== start.alt || form.variantId !== start.variantId || form.isDimensions !== start.isDimensions
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const set = (next: Partial<PhotoForm>) => {
    stopAsking()
    setForm((f) => ({ ...f, ...next }))
  }

  // One failure shows at a time: the latest press's
  const clearAll = () => [save, move, remove].forEach((hook) => hook.clear())
  function submit(e: FormEvent) {
    e.preventDefault()
    clearAll()
    // A product with no options has no Belongs to: its photos belong to every option, whatever a row still says
    const variantId = form.isDimensions || optionNames.length === 0 ? null : form.variantId
    void save.run({ id: photo.id, alt: form.alt, variantId, isDimensions: form.isDimensions })
  }
  function moveTo(direction: 'up' | 'down') {
    clearAll()
    void move.run({ id: photo.id, direction })
  }
  function confirmRemove() {
    clearAll()
    void remove.run({ id: photo.id })
  }

  // Every value the product has: the alt is read by the website, so one that names a value the photo is not marked
  // as showing is warned about (the save still goes through)
  const everyValue = [...new Set(variants.flatMap((v) => v.optionValues))]
  const named = form.isDimensions ? [] : altNamesOtherValues(form.alt, photo.optionValues, everyValue)
  const failure = save.fields.alt ? null : (save.message ?? move.message ?? remove.message)
  const busy = save.busy || move.busy || remove.busy
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <div className="flex items-end gap-4">
          <div className="w-32 shrink-0">
            <Photo src={photo.url} alt={photo.alt} fit="contain" sizes="8rem" />
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => moveTo('up')} disabled={place.at === 0 || busy}>
              Move earlier
            </Button>
            <Button size="sm" onClick={() => moveTo('down')} disabled={place.at >= place.count - 1 || busy}>
              Move later
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <TextField label="Alt text" name="alt" value={form.alt} onChange={(alt) => set({ alt })} placeholder="What the photo shows" error={save.fields.alt} autoFocus />
          <p className="text-[13px] text-squarage-black/50">The website reads this text. Name an option here only when the photo shows it.</p>
        </div>
        {optionNames.length > 0 && (
          <p className="text-[13px] text-squarage-black/60" data-testid="photo-shows">
            {photo.optionValues.length > 0 ? `Shows: ${photo.optionValues.join(', ')}.` : 'Shows no option in particular.'}
          </p>
        )}
        {named.length > 0 && (
          <Notice tone="neutral">
            The alt text names {named.join(', ')}, which this photo is not marked as showing. The website may pick it for the wrong option. You can still save.
          </Notice>
        )}
        {optionNames.length > 0 && (
          <Select
            label="Belongs to"
            name="variantId"
            value={form.isDimensions || form.variantId === null ? EVERY : form.variantId}
            options={[{ value: EVERY, label: 'Every option' }, ...variants.map((v) => ({ value: v.id, label: variantTitle(v.optionValues) }))]}
            onChange={(value) => set({ variantId: value === null || value === EVERY ? null : value })}
            disabled={form.isDimensions}
            hideEmpty
          />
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
              <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={confirmRemove} busy={remove.busy} disabled={save.busy || move.busy} />
            </div>
            <Button onClick={requestClose}>Cancel</Button>
          </>
        )}
        <Button variant="primary" type="submit" busy={save.busy} disabled={move.busy || remove.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** A photo's dialog, open while `photo` is set: "Photo". */
export default function PhotoDialog({
  photo,
  place,
  optionNames,
  variants,
  onClose,
}: {
  photo: ProductPhoto | null
  place: PhotoPlace
  optionNames: readonly string[]
  variants: readonly Variant[]
  onClose: () => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={photo !== null} onClose={requestClose} title="Photo" width="w-[min(92vw,520px)]">
      {photo && <PhotoFields key={photo.id} photo={photo} place={place} optionNames={optionNames} variants={variants} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
