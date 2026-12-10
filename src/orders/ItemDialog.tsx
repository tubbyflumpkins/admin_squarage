'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { removeOrderItem, updateOrderItem } from './actions'
import { COLLECTIONS, type OrderItem } from './order'

type Form = { title: string; collection: string; quantity: number | null; unitCents: number | null; fromStock: boolean }

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])

/**
 * One line: what it is, its collection, how many, the price each, and whether it comes from stock. A real form
 * (MoneyField and NumberField need one). While anything differs from what it opened with, closing asks first.
 * Remove takes two presses. On a paid order From stock is also how a line's build task goes: turned on, the
 * open task is removed; turned off, one is made (the actions do both).
 */
function ItemForm({ item, onClose, guard }: { item: OrderItem; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<Form>(() => ({
    title: item.title,
    collection: item.collection,
    quantity: item.quantity,
    unitCents: item.unitCents,
    fromStock: item.fromStock,
  }))
  const [form, setForm] = useState(start)
  const save = useAction(updateOrderItem, { onDone: onClose })
  const remove = useAction(removeOrderItem, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameForm(form, start), onClose })
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void save.run({ id: item.id, ...form })
  }
  function confirmRemove() {
    save.clear()
    void remove.run({ id: item.id })
  }

  // A collection stored that the list lacks stays choosable
  const collections = [...COLLECTIONS, ...(start.collection !== '' && !(COLLECTIONS as readonly string[]).includes(start.collection) ? [start.collection] : [])]
  const fields = save.fields
  const failure = save.message ?? remove.message
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Item" name="title" value={form.title} onChange={set('title')} required error={fields.title} />
        <Select
          label="Collection"
          name="collection"
          value={form.collection === '' ? null : form.collection}
          options={collections.map((name) => ({ value: name, label: name }))}
          onChange={(value) => set('collection')(value ?? '')}
          error={fields.collection}
        />
        <div className="grid grid-cols-2 gap-4">
          <NumberField label="Quantity" name="quantity" value={form.quantity} onChange={set('quantity')} min={1} max={999} required error={fields.quantity} />
          <MoneyField label="Price each" name="unitCents" cents={form.unitCents} onChange={set('unitCents')} required error={fields.unitCents} />
        </div>
        <div className="flex flex-col gap-1">
          <Toggle label="From stock" checked={form.fromStock} onChange={set('fromStock')} />
          <Text size="sm" tone="muted">
            An item from stock needs no build task.
          </Text>
        </div>
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          <div className="mr-auto">
            <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={confirmRemove} busy={remove.busy} disabled={save.busy} />
          </div>
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy}>
            Save
          </Button>
        </DialogActions>
      )}
    </form>
  )
}

/** The line dialog: open while `item` is set. */
export default function ItemDialog({ item, onClose }: { item: OrderItem | null; onClose: () => void }) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={item !== null} onClose={requestClose} title={item?.title || 'Item'} width="w-[min(92vw,560px)]">
      {item && <ItemForm key={item.id} item={item} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
