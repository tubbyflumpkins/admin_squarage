'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Facts from '@/kit/Facts'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Photo from '@/kit/Photo'
import Pill from '@/kit/Pill'
import Swatch from '@/kit/Swatch'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { moveVariant, savePrices } from './actions'
import type { ProductPhoto, Variant } from './catalog'
import { swatchOf } from './colours'
import OptionsDialog from './OptionsDialog'
import { slideshowPhoto, variantPhoto } from './photoOrder'
import PriceDialog, { type PriceOpening } from './PriceDialog'
import { pricesBy, priceShape, startPrice, type PriceRow, type PriceShape } from './pricing'
import { variantTitle } from './rules'
import VariantDialog, { type VariantOpening } from './VariantDialog'
import PhotoUndoLine, { type LastMove } from './PhotoUndoLine'
import VariantPhotoDialog from './VariantPhotoDialog'
import { WHERE_SHOWN, slideshowPerColour, type WebsitePage } from './website'

/**
 * The product's one price: a field and Save, which sets every variant's price. Keyed by the stored price, so a
 * price changed elsewhere shows at once. With more than one variant, a small menu offers prices that differ by an option.
 */
function OnePrice({ productId, priceCents, many, optionNames, onSplit }: { productId: string; priceCents: number; many: boolean; optionNames: readonly string[]; onSplit: (at: number) => void }) {
  const [cents, setCents] = useState<number | null>(priceCents)
  const save = useAction(savePrices)
  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ productId, scope: { kind: 'all' }, priceCents: cents })
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-end gap-3">
        <div className="w-40">
          <MoneyField label="Price" name="priceCents" cents={cents} onChange={setCents} required error={save.fields.priceCents} />
        </div>
        <Button variant="primary" type="submit" busy={save.busy} disabled={cents === priceCents}>
          Save
        </Button>
        {many && optionNames.length > 0 && (
          <div className="ml-auto">
            <Menu label="Price choices" items={optionNames.map((name, at) => ({ label: `Different prices by ${name}`, onSelect: () => onSplit(at) }))} />
          </div>
        )}
      </div>
      {many && (
        <Text size="sm" tone="muted">
          One price for every option.
        </Text>
      )}
      {save.message && !save.fields.priceCents && <Notice tone="danger">{save.message}</Notice>}
    </form>
  )
}

/**
 * A product's "Options and prices". Its option names with Edit. Its price: one field when every variant costs
 * the same (saving it sets them all), else a price for each value of the option that sets it (or for each
 * variant when none does) with a quiet Use one price for all. Then its variants in their order, each with a
 * splotch of its colour, a quiet Not for sale, and the photo the website shows for it with Choose photo. A row
 * opens the variant (its values, for sale, Remove); its menu moves it. No price and no weight in the list: the
 * price is above, the weight is the Shipping card's. Add (only once the product has an option) opens a new one.
 */
export default function VariantsCard({
  productId,
  optionNames,
  variants,
  photos,
  page,
}: {
  productId: string
  optionNames: string[]
  variants: Variant[]
  photos: ProductPhoto[]
  /** Which of the website's pages draws the product: it decides the colours on file and what a colour's photo is for. */
  page: WebsitePage
}) {
  const toast = useToast()
  const [editingNames, setEditingNames] = useState(false)
  const [opening, setOpening] = useState<VariantOpening | null>(null)
  const [pricing, setPricing] = useState<PriceOpening | null>(null)
  const [choosingFor, setChoosingFor] = useState<string | null>(null)
  // The last photo a slideshow was given here, while it can still be undone
  const [lastPhoto, setLastPhoto] = useState<LastMove | null>(null)
  // Asked for from the one price's menu: prices by this option, shown though they are still all the same
  const [splitAt, setSplitAt] = useState<number | null>(null)

  const stored = priceShape(optionNames, variants)
  const split = stored.kind === 'one' && splitAt !== null && optionNames[splitAt] !== undefined ? pricesBy(variants, splitAt) : null
  const shape: PriceShape = split && splitAt !== null ? { kind: 'by', name: optionNames[splitAt], rows: split } : stored

  /** callAction, not useAction: two moves can follow in quick succession. A failure shows as a toast. */
  async function move(id: string, direction: 'up' | 'down') {
    const result = await callAction(moveVariant, { id, direction })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  const open = (variant: Variant) => setOpening({ variant, start: { values: [...variant.optionValues], priceCents: variant.priceCents, forSale: variant.forSale } })
  // A new one takes the product's one price unasked (the database gives it the last variant's, and its weight). With
  // prices that differ it asks, starting from the price of the value typed where an option sets the price, else from
  // the last variant's, and says which (startPrice)
  const startPriceOf = (values: readonly string[]) => startPrice(shape, variants, values)
  const openNew = () => {
    const values = optionNames.map(() => '')
    setOpening({ variant: null, askPrice: shape.kind !== 'one', start: { values, priceCents: startPriceOf(values).priceCents, forSale: true } })
  }
  const openPrice = (row: PriceRow) => setPricing({ title: `Price: ${row.label}`, priceCents: row.priceCents, scope: row.scope })
  const openOnePrice = () =>
    setPricing({ title: 'One price for all', priceCents: variants[0]?.priceCents ?? null, scope: { kind: 'all' }, note: 'Every option will cost this.' })

  const choosing = variants.find((variant) => variant.id === choosingFor) ?? null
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
      <div className="flex flex-col gap-5">
        <div className="flex items-start justify-between gap-4">
          <Facts
            rows={[
              {
                label: 'Options',
                value:
                  optionNames.length > 0 ? (
                    <span className="flex flex-col">
                      <span>{optionNames.join(', ')}</span>
                      <Text as="span" size="sm" tone="muted">
                        On the website: {WHERE_SHOWN[page].optionValues}
                      </Text>
                    </span>
                  ) : (
                    <Text as="span" tone="muted">None</Text>
                  ),
              },
            ]}
          />
          <Button size="sm" onClick={() => setEditingNames(true)}>
            Edit
          </Button>
        </div>
        {shape.kind === 'one' ? (
          <OnePrice key={shape.priceCents} productId={productId} priceCents={shape.priceCents} many={variants.length > 1} optionNames={optionNames} onSplit={setSplitAt} />
        ) : (
          <div role="group" aria-label="Prices" className="flex flex-col gap-2">
            <List
              showHeader
              columns={[
                { key: 'for', header: shape.kind === 'by' ? `Price by ${shape.name}` : 'Price', width: '1fr', render: (row: PriceRow) => row.label },
                { key: 'price', align: 'right', render: (row: PriceRow) => <Text as="span" size="sm" numeric>{formatMoney(row.priceCents)}</Text> },
              ]}
              rows={shape.rows}
              rowKey={(row) => row.key}
              onRowSelect={openPrice}
              empty={{ title: 'No prices yet.' }}
            />
            <div className="flex">
              <Button size="sm" onClick={openOnePrice}>
                Use one price for all
              </Button>
            </div>
          </div>
        )}
        <div role="group" aria-label="Options list">
        <List
          roomy={optionNames.length > 0}
          columns={[
            {
              key: 'title',
              width: '1fr',
              render: (v: Variant) => {
                const look = swatchOf(page, optionNames, v.optionValues)
                return (
                  <span className="inline-flex items-center gap-2.5">
                    {look !== undefined && <Swatch colour={look && 'colour' in look ? look.colour : null} image={look && 'image' in look ? look.image : null} />}
                    <span>{variantTitle(v.optionValues)}</span>
                  </span>
                )
              },
            },
            { key: 'colour', render: (v: Variant) => (swatchOf(page, optionNames, v.optionValues) === null ? <Text as="span" size="sm" tone="muted">No colour on file</Text> : null) },
            { key: 'sale', render: (v: Variant) => (v.forSale ? null : <Pill>Not for sale</Pill>) },
          ]}
          rows={variants}
          rowKey={(v) => v.id}
          onRowSelect={open}
          trailing={(v) => {
            const at = variants.findIndex((other) => other.id === v.id)
            const title = variantTitle(v.optionValues)
            // The photo the website shows first for this one: the first of its slideshow where it has one, else the one tied to it
            const shown = slideshowPerColour(page) ? slideshowPhoto(photos, variants, v.id) : variantPhoto(photos, v.id)
            return (
              <span className="flex items-center gap-2">
                {optionNames.length > 0 && (
                  <>
                    <span className="block w-10">
                      <Photo src={shown?.url ?? null} alt={shown ? `The photo for ${title}` : `No photo for ${title}`} sizes="2.5rem" />
                    </span>
                    <Button size="sm" onClick={() => setChoosingFor(v.id)}>
                      Choose photo <span className="sr-only">for {title}</span>
                    </Button>
                  </>
                )}
                {variants.length > 1 && (
                  <Menu
                    label={`Variant actions: ${title}`}
                    items={[
                      ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => void move(v.id, 'up') }] : []),
                      ...(at < variants.length - 1 ? [{ label: 'Move later', onSelect: () => void move(v.id, 'down') }] : []),
                    ]}
                  />
                )}
              </span>
            )
          }}
          empty={{ title: 'No options yet.' }}
        />
        </div>
        <PhotoUndoLine photos={photos} last={lastPhoto} onDone={() => setLastPhoto(null)} />
      </div>
      <OptionsDialog productId={productId} optionNames={optionNames} open={editingNames} onClose={() => setEditingNames(false)} />
      <VariantDialog productId={productId} optionNames={optionNames} opening={opening} startPrice={startPriceOf} onClose={() => setOpening(null)} />
      <PriceDialog productId={productId} opening={pricing} onClose={() => setPricing(null)} onSaved={(scope) => scope.kind === 'all' && setSplitAt(null)} />
      <VariantPhotoDialog variant={choosing} variants={variants} photos={photos} optionNames={optionNames} page={page} onClose={() => setChoosingFor(null)} onMoved={setLastPhoto} />
    </Card>
  )
}
