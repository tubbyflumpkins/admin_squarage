'use client'

import { useRef, useState, type FormEvent } from 'react'
import type { PickableProduct } from '@/catalog/catalog'
import ProductPicker from '@/catalog/ProductPicker'
import { PICKER_WIDTH } from '@/catalog/DesignPicker'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog from '@/kit/Dialog'
import List from '@/kit/List'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { addOrderItem } from './actions'
import ItemDialog from './ItemDialog'
import { lineCents } from './money'
import type { OrderItem } from './order'
import { STATE_LABELS } from './rules'

const money = (cents: number) => formatMoney(cents, { cents: 'auto' })

/** The picker in its dialog: the product (and variant) picked is added at once; a refusal shows here, held open while it saves. */
function PickFlow({ orderId, products, onClose, guard }: { orderId: string; products: readonly PickableProduct[]; onClose: () => void; guard: CloseGuard }) {
  const pick = useAction(addOrderItem, { onDone: onClose })
  useHoldOpen(guard, pick.busy)
  return <ProductPicker products={products} busy={pick.busy} message={pick.message} onPick={(variantId) => void pick.run({ orderId, variantId })} onCancel={onClose} />
}

/** The quiet From products button and its dialog: a line picked from the catalog, its title, collection and price copied as they are now. */
function FromProducts({ orderId, products }: { orderId: string; products: readonly PickableProduct[] }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  return (
    <>
      <Button onClick={() => setOpen(true)}>From products</Button>
      <Dialog open={open} onClose={requestClose} title="Add from products" width={PICKER_WIDTH}>
        {open && <PickFlow orderId={orderId} products={products} onClose={close} guard={guard} />}
      </Dialog>
    </>
  )
}

/**
 * The order's lines: what, collection, how many, price each and the line's total. On a paid order that is not
 * cancelled each also says where it stands (to build, building, ready, delivered); only such an order's lines
 * have a state anyone sets. A line picked from a product has a quiet link to it at the row's end, until the
 * product is deleted. A row opens the line in a dialog, where that state is set. Under the list, one line to
 * add another: the item, its price, and Enter (a real form, for the MoneyField). Added, the line clears and is
 * ready for the next. Beside it, From products picks one from the catalog (`products`, plain data from the
 * page). `collections` are the catalog's collection titles, offered first in a line's Collection.
 */
export default function ItemsCard({
  orderId,
  items,
  paid,
  cancelled,
  products,
  collections,
}: {
  orderId: string
  items: OrderItem[]
  paid: boolean
  cancelled: boolean
  products: readonly PickableProduct[]
  collections: readonly string[]
}) {
  const [selected, setSelected] = useState<OrderItem | null>(null)
  const hasStates = paid && !cancelled
  // The line as the page has it now: the dialog keeps the row it opened with, but a state set shows as stored
  const stored = selected ? (items.find((row) => row.id === selected.id) ?? selected) : null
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
            ...(hasStates ? [{ key: 'state', header: 'State', render: (row: OrderItem) => <Text as="span" size="sm">{STATE_LABELS[row.state]}</Text> }] : []),
            { key: 'quantity', header: 'Qty', align: 'right', render: (row) => <Text as="span" size="sm" numeric>{row.quantity}</Text> },
            { key: 'each', header: 'Each', align: 'right', render: (row) => <Text as="span" size="sm" tone="muted" numeric>{money(row.unitCents)}</Text> },
            { key: 'total', header: 'Total', align: 'right', render: (row) => <Text as="span" size="sm" numeric>{money(lineCents(row))}</Text> },
          ]}
          rows={items}
          rowKey={(row) => row.id}
          onRowSelect={setSelected}
          trailing={items.some((row) => row.productId !== null) ? (row) => (row.productId ? <TextLink href={`/products/${row.productId}`}>Product</TextLink> : null) : undefined}
          showHeader={items.length > 0}
          dense
          empty={{ title: 'No items yet.', hint: 'Add one below.' }}
        />
        <div className="flex items-end gap-2">
          <form ref={form} onSubmit={submit} className="grid min-w-0 grow grid-cols-[minmax(0,1fr)_8rem_max-content] items-end gap-2">
            <TextField label="Item" name="title" value={title} onChange={setTitle} placeholder="Tall Standard, walnut" required error={add.fields.title} />
            <MoneyField label="Price" name="price" cents={unitCents} onChange={setUnitCents} required error={add.fields.unitCents} />
            <Button type="submit" busy={add.busy}>
              Add
            </Button>
          </form>
          <FromProducts orderId={orderId} products={products} />
        </div>
        {add.message && !add.fields.title && !add.fields.unitCents && <Notice tone="danger">{add.message}</Notice>}
      </div>
      <ItemDialog item={selected} stored={hasStates ? stored : null} collections={collections} onClose={() => setSelected(null)} />
    </Card>
  )
}
