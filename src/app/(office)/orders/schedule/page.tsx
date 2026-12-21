import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import OrdersHeader from '@/orders/OrdersHeader'
import { listSchedule } from '@/orders/queries'
import ScheduleList from '@/orders/ScheduleList'

// The function limit, in seconds. A line's state calls out to nothing; the orders' action module also holds the
// actions that close a Stripe session, so the page is bounded (src/store/functionLimits.test.ts).
export const maxDuration = 30

export const metadata: Metadata = { title: 'Schedule · Squarage Admin' }

/** The Schedule: every line of a paid order that has to be made, with its state; then the lines delivered lately. */
export default async function OrderSchedulePage() {
  await requireSection('orders')
  const { toMake, delivered } = await listSchedule()
  return (
    <>
      <OrdersHeader current="/orders/schedule" />
      <ScheduleList toMake={toMake} delivered={delivered} today={todayInStudio()} />
    </>
  )
}
