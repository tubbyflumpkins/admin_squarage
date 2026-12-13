import EmptyState from '@/kit/EmptyState'
import MediaCard from '@/kit/MediaCard'
import Pill from '@/kit/Pill'
import type { ProductSummary } from './catalog'
import { priceLine } from './rules'

/**
 * The Products page's grid: a card for each product, its lead photo (the quiet fallback with none), its title,
 * its price line, and "Off the website" while it is off. No hooks: a server page renders it.
 */
export default function ProductGrid({ products, empty }: { products: readonly ProductSummary[]; empty: { title: string; hint?: string } }) {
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
        />
      ))}
    </div>
  )
}
