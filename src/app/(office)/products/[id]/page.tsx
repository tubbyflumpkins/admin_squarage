import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireSection } from '@/auth/access'
import { photoStoreConfigured } from '@/catalog/blob'
import { photoBackupOn } from '@/catalog/photoDisplay'
import DesignCard from '@/catalog/DesignCard'
import DetailsCard from '@/catalog/DetailsCard'
import PhotosCard from '@/catalog/PhotosCard'
import ProductActions from '@/catalog/ProductActions'
import VariantsCard from '@/catalog/VariantsCard'
import { getProduct, listCollections, listDesigns } from '@/catalog/queries'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Product · Squarage Admin' }

/**
 * One product: the header with its title, the On the website switch and the menu, then its cards, one under
 * another. Each card is one line in the column below.
 */
export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSection('products')
  const { id } = await params
  const [product, collections, designs] = await Promise.all([getProduct(id), listCollections(), listDesigns()])
  if (!product) notFound()
  // The design as labs has it now: every one labs has is in the list (a stored id it no longer has is null)
  const design = product.designId === null ? null : (designs.find((d) => d.id === product.designId) ?? null)
  return (
    <>
      <PageHeader title={product.title} actions={<ProductActions product={{ id: product.id, onWebsite: product.onWebsite }} />}>
        {product.collectionTitle ?? undefined}
      </PageHeader>
      <div className="flex max-w-4xl flex-col gap-6">
        <DesignCard productId={product.id} designId={product.designId} design={design} designs={designs} />
        <VariantsCard productId={product.id} optionNames={product.optionNames} variants={product.variants} />
        <PhotosCard productId={product.id} optionNames={product.optionNames} variants={product.variants} photos={product.photos} storeConnected={photoStoreConfigured()} uploadsPaused={photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP })} />
        <DetailsCard product={product} collections={collections} />
      </div>
    </>
  )
}
