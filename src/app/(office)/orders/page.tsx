import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import Tabs from '@/kit/Tabs'
import { LIST_TABS, TAB_LABELS, pickTab, tabCounts, type ListTab } from '@/orders/list'
import OrderList from '@/orders/OrderList'
import OrdersHeader from '@/orders/OrdersHeader'
import { listOrders } from '@/orders/queries'
import CustomLinksCard from '@/payments/CustomLinksCard'
import { listCustomLinks } from '@/payments/linkQueries'
import { labsOrdersAddress } from '@/payments/links'
import { payments } from '@/payments/stripe'

// The function limit, in seconds, for this page and its server actions (Next takes an action's limit from the page
// segment it is called from): the step dialogs add tracking and send the shipped or pickup email (Shippo reads 15 s,
// Resend 10 s), the customer links card and a row's Mark paid close a Stripe session (10 s and one retry). 60 is the
// most a Vercel project not on Fluid compute may set.
export const maxDuration = 60

export const metadata: Metadata = { title: 'Orders · Squarage Admin' }

/** A tab's address: Open is the page itself. */
const tabHref = (tab: ListTab) => (tab === 'open' ? '/orders' : `/orders?tab=${tab}`)

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  await requireSection('orders')
  // Anything else asked for is Open; nothing from the query string is ever drawn
  const tab = pickTab((await searchParams).tab)
  // Labs owns shared_designs: a read that fails (labs changed the table, say) leaves the orders standing, and the
  // card says its links could not be read. listCustomLinks has logged its one line already
  const [rows, links] = await Promise.all([listOrders({ refunds: payments() !== null }), listCustomLinks().catch(() => null)])
  const today = todayInStudio()
  const counts = tabCounts(rows)
  return (
    <>
      <OrdersHeader current="/orders" />
      <div className="mb-4">
        <Tabs
          label="Which orders"
          compact
          current={tabHref(tab)}
          // The tab of work still to do says how many it holds
          tabs={LIST_TABS.map((one) => ({ label: TAB_LABELS[one], href: tabHref(one), ...(one === 'open' ? { count: counts[one] } : {}) }))}
        />
      </div>
      <OrderList rows={rows} tab={tab} today={today} />
      <div className="mt-8">
        {/* LABS_URL is labs' origin; with none set, the card has no Open labs */}
        <CustomLinksCard links={links} labsAddress={labsOrdersAddress(process.env.LABS_URL)} today={today} />
      </div>
    </>
  )
}
