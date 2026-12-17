'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { addVariant, removeVariant, saveVariant } from './actions'
import type { Variant } from './catalog'
import type { StartPrice } from './pricing'
import { variantTitle } from './rules'

export type VariantForm = { values: string[]; priceCents: number | null; forSale: boolean }

/**
 * What the dialog opens on: a variant to change, or none for a new one, and the fields to start from. A new one
 * on a product whose prices differ asks its price (`askPrice`); otherwise no price is sent and the database gives
 * it the last variant's (the product's one price), as it does its weight.
 */
export type VariantOpening = { variant: Variant | null; start: VariantForm; askPrice?: boolean }

const sameForm = (a: VariantForm, b: VariantForm) => a.priceCents === b.priceCents && a.forSale === b.forSale && a.values.every((value, at) => value === b.values[at])

/**
 * One variant's fields: a value for each option name, and for sale or not. No price and no weight: the price is
 * set in the card's price (one for the product, or by option), the weight in the Shipping card, and saving one
 * that exists sends neither. A new one on a product whose prices differ asks its price: until the price is typed it
 * follows the values typed (`startPrice`: the price of the size typed, where the product is priced by size, else
 * the last variant's), and a line under the field says which, so a copied price is never taken unseen. A real form
 * (MoneyField needs one). While anything differs from what it opened with, closing asks first. Remove, on one that exists,
 * takes two presses; the product's last one is refused.
 */
function VariantFields({ productId, optionNames, opening, startPrice, onClose, guard }: { productId: string; optionNames: readonly string[]; opening: VariantOpening; startPrice?: (values: readonly string[]) => StartPrice; onClose: () => void; guard: CloseGuard }) {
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
  // A new one's price follows what is typed until someone types the price itself
  const [priceTyped, setPriceTyped] = useState(false)
  const following = !variant && opening.askPrice && startPrice && !priceTyped ? startPrice : null
  const setValue = (at: number) => (text: string) => {
    const values = form.values.map((value, i) => (i === at ? text : value))
    stopAsking()
    setForm((f) => ({ ...f, values, ...(following ? { priceCents: following(values).priceCents } : {}) }))
  }
  const from = following?.(form.values).from ?? null

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void (variant
      ? save.run({ id: variant.id, values: form.values, forSale: form.forSale })
      : add.run({ productId, values: form.values, forSale: form.forSale, ...(opening.askPrice ? { priceCents: form.priceCents } : {}) }))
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
        {!variant && opening.askPrice && (
          <div className="flex flex-col gap-1.5">
            <div className="w-40">
              <MoneyField
                label="Price"
                name="priceCents"
                cents={form.priceCents}
                onChange={(cents) => {
                  setPriceTyped(true)
                  set('priceCents')(cents)
                }}
                required
                error={fields.priceCents}
              />
            </div>
            {from && (
              <Text size="sm" tone="muted">
                {from.kind === 'same' ? `The price for ${from.value}.` : `Copied from ${from.label}. Check it.`}
              </Text>
            )}
          </div>
        )}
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

/**
 * The variant dialog: open while `opening` is set. Titled by the variant's values, or New variant. `startPrice`
 * says what a new one with the values typed so far starts at (pricing.ts).
 */
export default function VariantDialog({
  productId,
  optionNames,
  opening,
  startPrice,
  onClose,
}: {
  productId: string
  optionNames: readonly string[]
  opening: VariantOpening | null
  startPrice?: (values: readonly string[]) => StartPrice
  onClose: () => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  const title = opening?.variant ? variantTitle(opening.variant.optionValues) : 'New variant'
  return (
    <Dialog open={opening !== null} onClose={requestClose} title={title} width="w-[min(92vw,520px)]">
      {opening && <VariantFields key={opening.variant?.id ?? 'new'} productId={productId} optionNames={optionNames} opening={opening} startPrice={startPrice} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
