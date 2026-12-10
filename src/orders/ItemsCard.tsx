'use client'

import { useRef, useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import List from '@/kit/List'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { addOrderItem } from './actions'
import ItemDialog from './ItemDialog'
import { lineCents } from './money'
import type { OrderItem } from './order'

const money = (cents: number) => formatMoney(cents, { cents: 'auto' })

/**
 * The order's lines: what, collection, how many, price each and the line's total. A row opens the line in a
 * dialog. Under the list, one line to add another: the item, its price, and Enter (a real form, for the
 * MoneyField). Added, the line clears and is ready for the next.
 */
export default function ItemsCard({ orderId, items }: { orderId: string; items: OrderItem[] }) {
  const [selected, setSelected] = useState<OrderItem | null>(null)
  const [title, setTitle] = useState('')
  const [unitCents, setUnitCents] = useState<number | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const add = useAction(addOrderItem, {
    onDone: () => {
      setTitle('')
      setUnitCents(null)
      form.current?.querySelector<HTMLInputElement>('input[name="title"]')?.focus()
    },
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    void add.run({ orderId, title, unitCents })
  }

  return (
    <Card title="Items">
      <div className="flex flex-col gap-4">
        <List
          columns={[
            { key: 'title', width: '1fr', header: 'Item', render: (row) => row.title },
            { key: 'collection', header: 'Collection', render: (row) => <Text as="span" size="sm" tone="muted">{row.collection}</Text> },
            { key: 'quantity', header: 'Qty', align: 'right', render: (row) => <Text as="span" size="sm" numeric>{row.quantity}</Text> },
            { key: 'each', header: 'Each', align: 'right', render: (row) => <Text as="span" size="sm" tone="muted" numeric>{money(row.unitCents)}</Text> },
            { key: 'total', header: 'Total', align: 'right', render: (row) => <Text as="span" size="sm" numeric>{money(lineCents(row))}</Text> },
          ]}
          rows={items}
          rowKey={(row) => row.id}
          onRowSelect={setSelected}
          showHeader={items.length > 0}
          dense
          empty={{ title: 'No items yet.', hint: 'Add one below.' }}
        />
        <form ref={form} onSubmit={submit} className="grid grid-cols-[minmax(0,1fr)_8rem_max-content] items-end gap-2">
          <TextField label="Item" name="title" value={title} onChange={setTitle} placeholder="Tall Standard, walnut" required error={add.fields.title} />
          <MoneyField label="Price" name="price" cents={unitCents} onChange={setUnitCents} required error={add.fields.unitCents} />
          <Button type="submit" busy={add.busy}>
            Add
          </Button>
        </form>
        {add.message && !add.fields.title && !add.fields.unitCents && <Notice tone="danger">{add.message}</Notice>}
      </div>
      <ItemDialog item={selected} onClose={() => setSelected(null)} />
    </Card>
  )
}
