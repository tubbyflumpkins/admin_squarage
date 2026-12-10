import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import OrdersHeader from '@/orders/OrdersHeader'

export const metadata: Metadata = { title: 'Numbers · Squarage Admin' }

export default async function OrderNumbersPage() {
  await requireSection('orders')
  return (
    <>
      <OrdersHeader current="/orders/numbers" />
      <EmptyState title="Not built yet" hint="Coming soon." />
    </>
  )
}
