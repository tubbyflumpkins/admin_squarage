'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { removeOrderItem, setItemState, updateOrderItem } from './actions'
import { collectionChoices, type ItemState, type OrderItem } from './order'
import { STATE_LABELS, statesFor } from './rules'

type Form = { title: string; collection: string; quantity: number | null; unitCents: number | null; fromStock: boolean }

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])

/**
 * One line: what it is, its collection, how many, the price each, and whether it comes from stock. A real form
 * (MoneyField and NumberField need one). While anything differs from what it opened with, closing asks first.
 * Remove takes two presses. On a paid order From stock is also how a line's build task goes: turned on, the
 * open task is removed; turned off, one is made (the actions do both).
 *
 * The state is not one of the form's fields. `stored` is the line as the page has it now, given only on a paid
 * order that is not cancelled: then the dialog has a State select that saves as it is picked, as the Schedule's
 * does and through the same action (setItemState), never with Save. So the order's lock, the build task and
 * the reconcile behave exactly as from the Schedule, and Save still writes the line alone. (One Save for both
 * would have to guess what the line's save does to the state: From stock moves it too.) The pick shows while it
 * saves and until the page's row comes back; refused, it goes back and the dialog says why. While it saves the
 * dialog is held open (useHoldOpen) and its other buttons wait, so a refusal is never lost with the dialog.
 *
 * The Collection select offers the catalog's collection titles (`collections`), then the studio's own names
 * they lack, then the stored one (collectionChoices). A line picked from a product links to it.
 */
function ItemForm({
  item,
  stored,
  collections,
  onClose,
  guard,
}: {
  item: OrderItem
  stored: OrderItem | null
  collections: readonly string[]
  onClose: () => void
  guard: CloseGuard
}) {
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
  const move = useAction(setItemState)
  const [picked, setPicked] = useState<{ state: ItemState; over: OrderItem } | null>(null)
  // Two reasons not to close, asked in turn: a state pick still saving holds the dialog open; then unsaved changes ask first
  const holding: CloseGuard = useRef(null)
  const unsaved: CloseGuard = useRef(null)
  useHoldOpen(holding, move.busy)
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard: unsaved, changed: !sameForm(form, start), onClose })
  useEffect(() => {
    guard.current = () => (holding.current?.() ?? false) || (unsaved.current?.() ?? false)
    return () => {
      guard.current = null
    }
  }, [guard])
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    move.clear()
    void save.run({ id: item.id, ...form })
  }
  function confirmRemove() {
    save.clear()
    move.clear()
    void remove.run({ id: item.id })
  }
  async function pickState(state: ItemState, over: OrderItem) {
    save.clear()
    remove.clear()
    setPicked({ state, over })
    if (!(await move.run({ id: item.id, state }))) setPicked(null)
  }
  // The pick while it saves and until the page's row comes back, then whatever is stored
  const stateOf = (line: OrderItem): ItemState => (picked && (move.busy || picked.over === line) ? picked.state : line.state)

  // A collection stored that neither list has stays choosable
  const choices = collectionChoices(collections, start.collection)
  const fields = save.fields
  const failure = save.message ?? remove.message ?? move.message
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Item" name="title" value={form.title} onChange={set('title')} required error={fields.title} />
        <Select
          label="Collection"
          name="collection"
          value={form.collection === '' ? null : form.collection}
          options={choices.map((name) => ({ value: name, label: name }))}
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
        {stored && (
          <div className="flex flex-col gap-1">
            <Select
              label="State"
              hideEmpty
              value={stateOf(stored)}
              options={statesFor(stored).map((state) => ({ value: state, label: STATE_LABELS[state] }))}
              onChange={(state) => state && void pickState(state, stored)}
              disabled={move.busy || save.busy || remove.busy}
            />
            <Text size="sm" tone="muted">
              The state saves as you pick it.
            </Text>
          </div>
        )}
        {item.productId && (
          <Text size="sm" tone="muted">
            Picked from a product. <TextLink href={`/products/${item.productId}`}>Open the product</TextLink>
          </Text>
        )}
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={save.busy || move.busy}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={save.busy} disabled={move.busy}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          <div className="mr-auto">
            <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={confirmRemove} busy={remove.busy} disabled={save.busy || move.busy} />
          </div>
          <Button onClick={requestClose} disabled={move.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy || move.busy}>
            Save
          </Button>
        </DialogActions>
      )}
    </form>
  )
}

/**
 * The line dialog: open while `item` is set (the row as it was opened). `stored` is the same line as the page
 * has it now, or null on an order whose lines have no state to set (not paid, or cancelled).
 */
export default function ItemDialog({
  item,
  stored,
  collections,
  onClose,
}: {
  item: OrderItem | null
  stored: OrderItem | null
  collections: readonly string[]
  onClose: () => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={item !== null} onClose={requestClose} title={item?.title || 'Item'} width="w-[min(92vw,560px)]">
      {item && <ItemForm key={item.id} item={item} stored={stored} collections={collections} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
