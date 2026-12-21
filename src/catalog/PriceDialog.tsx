'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { savePrices } from './actions'
import type { PriceScope } from './pricing'

/** What the dialog opens on: its title, the price to start from, which variants saving sets, and a line of what that means. */
export type PriceOpening = { title: string; priceCents: number | null; scope: PriceScope; note?: string }

function PriceFields({ productId, opening, onClose, onSaved }: { productId: string; opening: PriceOpening; onClose: () => void; onSaved?: (scope: PriceScope) => void }) {
  const [cents, setCents] = useState(opening.priceCents)
  const save = useAction(savePrices, {
    onDone: () => {
      onSaved?.(opening.scope)
      onClose()
    },
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ productId, scope: opening.scope, priceCents: cents })
  }
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <MoneyField label="Price" name="priceCents" cents={cents} onChange={setCents} required error={save.fields.priceCents} />
        {opening.note && (
          <Text size="sm" tone="muted">
            {opening.note}
          </Text>
        )}
        {save.message && !save.fields.priceCents && <Notice tone="danger">{save.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * One price, for the variants its scope names: a size's price on a product whose sizes differ, one variant's, or
 * one price for all. Open while `opening` is set. Saving sets the price on every variant in the scope and nothing
 * else of them.
 */
export default function PriceDialog({ productId, opening, onClose, onSaved }: { productId: string; opening: PriceOpening | null; onClose: () => void; onSaved?: (scope: PriceScope) => void }) {
  return (
    <Dialog open={opening !== null} onClose={onClose} title={opening?.title ?? 'Price'}>
      {opening && <PriceFields key={opening.title} productId={productId} opening={opening} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  )
}
