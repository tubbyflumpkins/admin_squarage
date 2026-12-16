import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { pickCollection, productsHref } from '@/catalog/catalog'
import CollectionsDialog from '@/catalog/CollectionsDialog'
import NewProductButton from '@/catalog/NewProductButton'
import ProductGrid from '@/catalog/ProductGrid'
import { listCollections, listDesigns, listProducts } from '@/catalog/queries'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { listShippingStates } from '@/shipping/queries'
import { unsetNote } from '@/shipping/shippingSetup'

export const metadata: Metadata = { title: 'Products · Squarage Admin' }

/**
 * The catalog: every product as a card, or one collection's (`?collection=<handle>`; a handle that is not there
 * is All). A product with no collection shows only under All.
 */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ collection?: string | string[] }> }) {
  await requireSection('products')
  const asked = (await searchParams).collection
  const [collections, designs, states] = await Promise.all([listCollections(), listDesigns(), listShippingStates()])
  const collection = pickCollection(asked, collections)
  const products = await listProducts(collection ? { collectionId: collection.id } : {})
  const note = unsetNote(states)
  const tabs = [{ label: 'All', href: productsHref(null) }, ...collections.map((c) => ({ label: c.title, href: productsHref(c.handle) }))]
  return (
    <>
      <PageHeader
        title="Products"
        actions={
          <>
            <CollectionsDialog collections={collections} />
            <NewProductButton collections={collections} collectionId={collection?.id ?? null} designs={designs} />
          </>
        }
      />
      <div className="mb-6">
        <Tabs label="Collections" tabs={tabs} current={productsHref(collection?.handle ?? null)} />
      </div>
      {note && (
        <div className="mb-6">
          <Text size="sm" tone="muted">
            <TextLink href={`/products/${note.firstId}`} tone="default">
              {note.lead}
            </TextLink>{' '}
            {note.rest}
          </Text>
        </div>
      )}
      <ProductGrid
        products={products}
        shipping={new Map(states.map((one) => [one.id, one.state]))}
        empty={collection ? { title: 'Nothing in this collection yet.' } : { title: 'No products yet.', hint: 'Add one with Add product.' }}
      />
    </>
  )
}
