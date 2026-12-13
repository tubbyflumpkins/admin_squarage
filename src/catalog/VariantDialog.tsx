'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { addVariant, removeVariant, saveVariant } from './actions'
import type { Variant } from './catalog'
import { variantTitle } from './rules'

export type VariantForm = { values: string[]; priceCents: number | null; weightLb: number | null; forSale: boolean }

/** What the dialog opens on: a variant to change, or none for a new one, and the fields to start from. */
export type VariantOpening = { variant: Variant | null; start: VariantForm }

const sameForm = (a: VariantForm, b: VariantForm) =>
  a.priceCents === b.priceCents && a.weightLb === b.weightLb && a.forSale === b.forSale && a.values.every((value, at) => value === b.values[at])

/**
 * One variant's fields: a value for each option name, its price, its shipping weight in whole pounds, and for
 * sale or not. A real form (MoneyField and NumberField need one). While anything differs from what it opened
 * with, closing asks first. Remove, on one that exists, takes two presses; the product's last one is refused.
 */
function VariantFields({ productId, optionNames, opening, onClose, guard }: { productId: string; optionNames: readonly string[]; opening: VariantOpening; onClose: () => void; guard: CloseGuard }) {
  const { variant, start } = opening
  const [form, setForm] = useState(start)
  const add = useAction(addVariant, { onDone: onClose })
  const save = useAction(saveVariant, { onDone: onClose })
  const remove = useAction(removeVariant, { onDone: onClose })
  const write = variant ? save : add
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameForm(form, start), onClose })
  const set = <K extends keyof VariantForm>(key: K) => (value: VariantForm[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }
  const setValue = (at: number) => (text: string) => set('values')(form.values.map((value, i) => (i === at ? text : value)))

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    const fields = { values: form.values, priceCents: form.priceCents, weightLb: form.weightLb, forSale: form.forSale }
    void (variant ? save.run({ id: variant.id, ...fields }) : add.run({ productId, ...fields }))
  }
  function confirmRemove() {
    if (!variant) return
    write.clear()
    void remove.run({ id: variant.id })
  }

  const fields = write.fields
  const failure = fields.values ?? write.message ?? remove.message
  const busy = write.busy || remove.busy
  return (
    <form onSubmit={submit}>
      <DialogBody>
        {optionNames.map((name, at) => (
          <TextField key={name} label={name} name={`value-${at}`} value={form.values[at] ?? ''} onChange={setValue(at)} required autoFocus={at === 0} />
        ))}
        <div className="grid grid-cols-2 gap-4">
          <MoneyField label="Price" name="priceCents" cents={form.priceCents} onChange={set('priceCents')} required error={fields.priceCents} />
          <NumberField label="Weight" name="weightLb" value={form.weightLb} onChange={set('weightLb')} min={0} max={100_000} suffix="lb" error={fields.weightLb} />
        </div>
        <Toggle label="For sale" checked={form.forSale} onChange={set('forSale')} />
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
            {variant && (
              <div className="mr-auto">
                <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={confirmRemove} busy={remove.busy} disabled={write.busy} />
              </div>
            )}
            <Button onClick={requestClose}>Cancel</Button>
          </>
        )}
        <Button variant="primary" type="submit" busy={write.busy} disabled={remove.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** The variant dialog: open while `opening` is set. Titled by the variant's values, or New variant. */
export default function VariantDialog({ productId, optionNames, opening, onClose }: { productId: string; optionNames: readonly string[]; opening: VariantOpening | null; onClose: () => void }) {
  const { guard, requestClose } = useGuardedClose(onClose)
  const title = opening?.variant ? variantTitle(opening.variant.optionValues) : 'New variant'
  return (
    <Dialog open={opening !== null} onClose={requestClose} title={title} width="w-[min(92vw,520px)]">
      {opening && <VariantFields key={opening.variant?.id ?? 'new'} productId={productId} optionNames={optionNames} opening={opening} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
