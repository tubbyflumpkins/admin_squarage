import EmptyState from '@/kit/EmptyState'
import MediaCard from '@/kit/MediaCard'
import Pill from '@/kit/Pill'
import type { ProductSummary } from './catalog'
import { STATE_WORDS, type ShippingState } from '@/shipping/shippingSetup'
import { priceLine } from './rules'

/**
 * The Products page's grid: a card for each product, its lead photo (the quiet fallback with none), its title,
 * its price line, and "Off the website" while it is off. With `shipping` (each product's state by id) it
 * also says how each one ships, quietly, and "Shipping not set" in a soft orange. No hooks: a server page renders it.
 */
export default function ProductGrid({
  products,
  empty,
  shipping,
}: {
  products: readonly ProductSummary[]
  empty: { title: string; hint?: string }
  shipping?: ReadonlyMap<string, ShippingState>
}) {
  if (products.length === 0) return <EmptyState title={empty.title} hint={empty.hint} />
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-5">
      {products.map((product) => (
        <MediaCard
          key={product.id}
          href={`/products/${product.id}`}
          photo={{ src: product.leadPhoto?.url ?? null, alt: product.leadPhoto?.alt ?? '' }}
          title={product.title}
          meta={priceLine(product.prices)}
          pill={product.onWebsite ? undefined : <Pill>Off the website</Pill>}
          note={noteOf(shipping?.get(product.id))}
        />
      ))}
    </div>
  )
}

function noteOf(state: ShippingState | undefined) {
  if (state === undefined) return undefined
  return state === 'not_set' ? <Pill tone="orange">{STATE_WORDS[state]}</Pill> : STATE_WORDS[state]
}
