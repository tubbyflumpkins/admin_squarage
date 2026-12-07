import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Orders · Squarage Admin' }

export default async function OrdersPage() {
  await requireSection('orders')
  return (
    <>
      <PageHeader title="Orders" />
      <EmptyState title="Not built yet" hint="Coming in stage 3." />
    </>
  )
}
