'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import PickGrid from '@/kit/PickGrid'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { productsMatching, type PickableProduct, type PickableVariant } from './catalog'
import { priceLine, variantTitle } from './rules'

/** A product's quiet line under its tile: its collection, its prices, and "Off the website" while it is off. */
function productMeta(product: PickableProduct): string {
  const [only] = product.variants
  return [
    product.collectionTitle,
    priceLine(product.variants.map((variant) => variant.priceCents)),
    product.onWebsite ? null : 'Off the website',
    product.variants.length === 1 && !only.forSale ? 'Not for sale' : null,
  ]
    .filter((part) => part)
    .join(' · ')
}

/**
 * A product to add to an order, as the body and buttons of a dialog its owner holds (the `Dialog`, the action,
 * the refusal): a search over the titles and collections, the products as tiles with their lead photos, then
 * Cancel and the primary. A product with one variant is added by the primary ("Add to order"). One with several
 * goes on to its variants, a `List` with each one's values, a quiet "Not for sale" where it is not, and its
 * price: a row is added as it is pressed, and Back returns to the tiles. A product off the website and a
 * variant not for sale are offered all the same. `onPick` hands on the variant's id. Only a tile on screen is
 * picked: a pick the search hides is dropped, and is not back when the search is cleared unless picked again.
 * While `busy`, Back and Cancel wait.
 */
export default function ProductPicker({
  products,
  busy = false,
  message = null,
  onPick,
  onCancel,
}: {
  products: readonly PickableProduct[]
  busy?: boolean
  message?: string | null
  onPick: (variantId: string) => void
  onCancel: () => void
}) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [step, setStep] = useState<'product' | 'variant'>('product')
  const shown = productsMatching(products, search)
  // Only a tile on screen is picked: one the search hides is no pick, and stays none when the search is cleared
  const chosen = shown.find((product) => product.id === selected) ?? null

  function searchFor(text: string) {
    setSearch(text)
    if (selected !== null && !productsMatching(products, text).some((product) => product.id === selected)) setSelected(null)
  }

  if (step === 'variant' && chosen) {
    return (
      <>
        <DialogBody>
          <Text size="sm" tone="muted">
            Pick one to add it.
          </Text>
          <List
            columns={[
              { key: 'title', width: '1fr', render: (variant: PickableVariant) => variantTitle(variant.optionValues) },
              { key: 'sale', render: (variant: PickableVariant) => (variant.forSale ? null : <Pill>Not for sale</Pill>) },
              { key: 'price', align: 'right', render: (variant: PickableVariant) => <Text as="span" size="sm" numeric>{formatMoney(variant.priceCents)}</Text> },
            ]}
            rows={chosen.variants}
            rowKey={(variant) => variant.id}
            onRowSelect={(variant) => !busy && onPick(variant.id)}
            empty={{ title: 'No variants.' }}
          />
          {message && <Notice tone="danger">{message}</Notice>}
        </DialogBody>
        <DialogActions>
          <Button onClick={() => setStep('product')} disabled={busy}>
            Back
          </Button>
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </DialogActions>
      </>
    )
  }

  const several = chosen !== null && chosen.variants.length > 1
  function use() {
    if (!chosen) return
    if (several) setStep('variant')
    else onPick(chosen.variants[0].id)
  }
  return (
    <>
      <DialogBody>
        <TextField label="Search products" hideLabel value={search} onChange={searchFor} placeholder="Search by name or collection" autoFocus />
        <PickGrid
          label="Products"
          items={shown}
          itemKey={(product) => product.id}
          photoOf={(product) => product.leadPhoto?.url ?? null}
          titleOf={(product) => product.title}
          metaOf={productMeta}
          selected={chosen?.id ?? null}
          onSelect={(product) => setSelected(product.id)}
          empty={products.length === 0 ? { title: 'No products yet.', hint: 'Add them on the Products page.' } : { title: 'No products match.' }}
        />
        {message && <Notice tone="danger">{message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} disabled={chosen === null} onClick={use}>
          {several ? 'Choose one' : 'Add to order'}
        </Button>
      </DialogActions>
    </>
  )
}
