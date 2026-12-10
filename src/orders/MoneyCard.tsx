'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Facts from '@/kit/Facts'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { saveOrderMoney } from './actions'
import { totalsOf } from './money'
import type { Order } from './order'

type Money = Pick<Order, 'id' | 'items' | 'shippingCents' | 'taxCents'>

const amount = (cents: number) => <Text as="span" numeric>{formatMoney(cents, { cents: 'always' })}</Text>

/** Shipping and tax, as a real form (MoneyField needs one). While either differs from what it opened with, closing asks first. */
function MoneyForm({ order, onClose, guard }: { order: Money; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState(() => ({ shippingCents: order.shippingCents as number | null, taxCents: order.taxCents as number | null }))
  const [form, setForm] = useState(start)
  const save = useAction(saveOrderMoney, { onDone: onClose })
  const changed = form.shippingCents !== start.shippingCents || form.taxCents !== start.taxCents
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const set = (key: 'shippingCents' | 'taxCents') => (cents: number | null) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: cents }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: order.id, shippingCents: form.shippingCents ?? 0, taxCents: form.taxCents ?? 0 })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <div className="grid grid-cols-2 gap-4">
          <MoneyField label="Shipping" name="shipping" cents={form.shippingCents} onChange={set('shippingCents')} error={save.fields.shippingCents} />
          <MoneyField label="Tax" name="tax" cents={form.taxCents} onChange={set('taxCents')} error={save.fields.taxCents} />
        </div>
        {save.message && <Notice tone="danger">{save.message}</Notice>}
        {asking && !save.message && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
        ) : (
          <Button onClick={requestClose}>Cancel</Button>
        )}
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** The order's money: the lines added up, shipping, tax and the total. Edit opens shipping and tax. */
export default function MoneyCard({ order }: { order: Money }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  const totals = totalsOf(order)
  return (
    <Card title="Money" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <Facts
        rows={[
          { label: 'Subtotal', value: amount(totals.subtotalCents) },
          { label: 'Shipping', value: amount(totals.shippingCents) },
          { label: 'Tax', value: amount(totals.taxCents) },
          { label: 'Total', value: <Text as="span" weight="medium" numeric>{formatMoney(totals.totalCents, { cents: 'always' })}</Text> },
        ]}
      />
      <Dialog open={open} onClose={requestClose} title="Shipping and tax">
        {open && <MoneyForm order={order} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
