import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { expenseYears, listSpend } from '@/expenses/queries'
import { todayInStudio } from '@/kit/days'
import { numbersFor, pickYear, yearsFor } from '@/orders/numbers'
import NumbersView from '@/orders/NumbersView'
import OrdersHeader from '@/orders/OrdersHeader'
import { listPaidLines, orderYears } from '@/orders/queries'

// The function limit, in seconds. New order calls out to nothing; the orders' action module also holds the actions
// that close a Stripe session, so the page is bounded (src/store/functionLimits.test.ts).
export const maxDuration = 30

export const metadata: Metadata = { title: 'Numbers · Squarage Admin' }

/**
 * Numbers: a year's revenue (the lines of paid orders that are not cancelled, by the day they were paid) beside
 * its money out, by month, by collection and by where the sale came from. The year is in the address
 * (`?year=2025`); one that is not in the list is the newest.
 */
export default async function OrderNumbersPage({ searchParams }: { searchParams: Promise<{ year?: string | string[] }> }) {
  await requireSection('orders')
  const asked = (await searchParams).year
  const [paidYears, spendYears, lines] = await Promise.all([orderYears(), expenseYears(), listPaidLines()])
  const years = yearsFor(paidYears, spendYears, Number(todayInStudio().slice(0, 4)))
  const year = pickYear(asked, years)
  const spend = await listSpend(year)
  return (
    <>
      <OrdersHeader current="/orders/numbers" />
      <NumbersView year={year} years={years} numbers={numbersFor(year, lines, spend)} />
    </>
  )
}
