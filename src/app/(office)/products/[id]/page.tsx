import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireSection } from '@/auth/access'
import DetailsCard from '@/catalog/DetailsCard'
import ProductActions from '@/catalog/ProductActions'
import VariantsCard from '@/catalog/VariantsCard'
import { getProduct, listCollections } from '@/catalog/queries'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Product · Squarage Admin' }

/**
 * One product: the header with its title, the On the website switch and the menu, then its cards, one under
 * another. Each card is one line in the column below.
 */
export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSection('products')
  const { id } = await params
  const [product, collections] = await Promise.all([getProduct(id), listCollections()])
  if (!product) notFound()
  return (
    <>
      <PageHeader title={product.title} actions={<ProductActions product={{ id: product.id, onWebsite: product.onWebsite }} />}>
        {product.collectionTitle ?? undefined}
      </PageHeader>
      <div className="flex max-w-4xl flex-col gap-6">
        <VariantsCard productId={product.id} optionNames={product.optionNames} variants={product.variants} />
        <DetailsCard product={product} collections={collections} />
      </div>
    </>
  )
}
