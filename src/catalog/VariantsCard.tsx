'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Facts from '@/kit/Facts'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import { formatMoney } from '@/kit/money'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { moveVariant } from './actions'
import type { Variant } from './catalog'
import OptionsDialog from './OptionsDialog'
import { variantTitle, weightText } from './rules'
import VariantDialog, { type VariantOpening } from './VariantDialog'

/**
 * A product's "Options and prices": its option names with Edit, then its variants in their order, each with
 * its price, its shipping weight and a quiet Not for sale. A row opens the variant; its menu moves it. Add (only
 * once the product has an option) opens a new one with the last variant's price and weight filled in.
 */
export default function VariantsCard({ productId, optionNames, variants }: { productId: string; optionNames: string[]; variants: Variant[] }) {
  const toast = useToast()
  const [editingNames, setEditingNames] = useState(false)
  const [opening, setOpening] = useState<VariantOpening | null>(null)
  const last = variants.at(-1)

  /** callAction, not useAction: two moves can follow in quick succession. A failure shows as a toast. */
  async function move(id: string, direction: 'up' | 'down') {
    const result = await callAction(moveVariant, { id, direction })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  const open = (variant: Variant) =>
    setOpening({ variant, start: { values: [...variant.optionValues], priceCents: variant.priceCents, weightLb: variant.weightLb, forSale: variant.forSale } })
  const openNew = () =>
    setOpening({ variant: null, start: { values: optionNames.map(() => ''), priceCents: last?.priceCents ?? null, weightLb: last?.weightLb ?? null, forSale: true } })

  return (
    <Card
      title="Options and prices"
      action={
        optionNames.length > 0 ? (
          <Button size="sm" onClick={openNew}>
            Add
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4">
          <Facts rows={[{ label: 'Options', value: optionNames.length > 0 ? optionNames.join(', ') : <Text as="span" tone="muted">None</Text> }]} />
          <Button size="sm" onClick={() => setEditingNames(true)}>
            Edit
          </Button>
        </div>
        <List
          columns={[
            { key: 'title', width: '1fr', render: (v: Variant) => variantTitle(v.optionValues) },
            { key: 'sale', render: (v: Variant) => (v.forSale ? null : <Pill>Not for sale</Pill>) },
            { key: 'weight', align: 'right', render: (v: Variant) => <Text as="span" size="sm" tone="muted" numeric>{weightText(v.weightLb)}</Text> },
            { key: 'price', align: 'right', render: (v: Variant) => <Text as="span" size="sm" numeric>{formatMoney(v.priceCents)}</Text> },
          ]}
          rows={variants}
          rowKey={(v) => v.id}
          onRowSelect={open}
          trailing={(v) => {
            if (variants.length < 2) return null
            const at = variants.findIndex((other) => other.id === v.id)
            return (
              <Menu
                label={`Variant actions: ${variantTitle(v.optionValues)}`}
                items={[
                  ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => void move(v.id, 'up') }] : []),
                  ...(at < variants.length - 1 ? [{ label: 'Move later', onSelect: () => void move(v.id, 'down') }] : []),
                ]}
              />
            )
          }}
          empty={{ title: 'No prices yet.' }}
        />
      </div>
      <OptionsDialog productId={productId} optionNames={optionNames} open={editingNames} onClose={() => setEditingNames(false)} />
      <VariantDialog productId={productId} optionNames={optionNames} opening={opening} onClose={() => setOpening(null)} />
    </Card>
  )
}
