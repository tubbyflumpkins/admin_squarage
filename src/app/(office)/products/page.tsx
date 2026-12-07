import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Products · Squarage Admin' }

export default async function ProductsPage() {
  await requireSection('products')
  return (
    <>
      <PageHeader title="Products" />
      <EmptyState title="Not built yet" hint="Coming in stage 4." />
    </>
  )
}
