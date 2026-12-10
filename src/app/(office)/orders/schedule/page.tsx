import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import OrdersHeader from '@/orders/OrdersHeader'

export const metadata: Metadata = { title: 'Schedule · Squarage Admin' }

export default async function OrderSchedulePage() {
  await requireSection('orders')
  return (
    <>
      <OrdersHeader current="/orders/schedule" />
      <EmptyState title="Not built yet" hint="Coming soon." />
    </>
  )
}
