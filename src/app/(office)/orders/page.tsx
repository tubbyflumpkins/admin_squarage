import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import OrderList from '@/orders/OrderList'
import OrdersHeader from '@/orders/OrdersHeader'
import { listOrders } from '@/orders/queries'

export const metadata: Metadata = { title: 'Orders · Squarage Admin' }

export default async function OrdersPage() {
  await requireSection('orders')
  const rows = await listOrders()
  return (
    <>
      <OrdersHeader current="/orders" />
      <OrderList rows={rows} today={todayInStudio()} />
    </>
  )
}
