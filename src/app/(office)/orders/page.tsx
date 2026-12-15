import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import OrderList from '@/orders/OrderList'
import OrdersHeader from '@/orders/OrdersHeader'
import { listOrders } from '@/orders/queries'
import CustomLinksCard from '@/payments/CustomLinksCard'
import { listCustomLinks } from '@/payments/linkQueries'
import { labsOrdersAddress } from '@/payments/links'

export const metadata: Metadata = { title: 'Orders · Squarage Admin' }

export default async function OrdersPage() {
  await requireSection('orders')
  // Labs owns shared_designs: a read that fails (labs changed the table, say) leaves the orders standing, and the
  // card says its links could not be read. listCustomLinks has logged its one line already
  const [rows, links] = await Promise.all([listOrders(), listCustomLinks().catch(() => null)])
  const today = todayInStudio()
  return (
    <>
      <OrdersHeader current="/orders" />
      <OrderList rows={rows} today={today} />
      <div className="mt-8">
        {/* LABS_URL is labs' origin; with none set, the card has no Open labs */}
        <CustomLinksCard links={links} labsAddress={labsOrdersAddress(process.env.LABS_URL)} today={today} />
      </div>
    </>
  )
}
