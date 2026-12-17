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
import { websitePage } from '@/catalog/website'
import PageHeader from '@/kit/PageHeader'
import { getStoredShipping } from '@/shipping/queries'
import ShippingCard from '@/shipping/ShippingCard'

export const metadata: Metadata = { title: 'Product · Squarage Admin' }

/**
 * One product: the header with its title, the On the website switch and the menu, then its cards, one under
 * another. Each card is one line in the column below. `page` is which of the website's pages draws the product
 * (website.ts): the cards read the colours on file and the photo boxes from it.
 */
export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSection('products')
  const { id } = await params
  const [product, collections, designs, stored] = await Promise.all([getProduct(id), listCollections(), listDesigns(), getStoredShipping(id)])
  if (!product || !stored) notFound()
  // The design as labs has it now: every one labs has is in the list (a stored id it no longer has is null)
  const design = product.designId === null ? null : (designs.find((d) => d.id === product.designId) ?? null)
  const page = websitePage(product)
  return (
    <>
      <PageHeader title={product.title} actions={<ProductActions product={{ id: product.id, onWebsite: product.onWebsite }} />}>
        {product.collectionTitle ?? undefined}
      </PageHeader>
      <div className="flex max-w-4xl flex-col gap-6">
        <DesignCard productId={product.id} designId={product.designId} design={design} designs={designs} />
        <VariantsCard productId={product.id} optionNames={product.optionNames} variants={product.variants} photos={product.photos} page={page} />
        <ShippingCard
          productId={product.id}
          product={{
            optionNames: product.optionNames,
            sizeText: product.sizeText,
            shipping: stored.shipping,
            variants: product.variants.map((variant) => ({
              id: variant.id,
              optionValues: variant.optionValues,
              weightLb: variant.weightLb,
              shipping: stored.variants.find((one) => one.id === variant.id)?.shipping ?? null,
            })),
          }}
        />
        <PhotosCard productId={product.id} optionNames={product.optionNames} variants={product.variants} photos={product.photos} page={page} storeConnected={photoStoreConfigured()} uploadsPaused={photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP })} />
        <DetailsCard product={product} collections={collections} />
      </div>
    </>
  )
}
