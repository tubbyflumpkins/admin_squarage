import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { breakdown, PERIODS, periodHref, periodRange, readPeriod } from '@/expenses/breakdown'
import BreakdownView from '@/expenses/BreakdownView'
import ExpenseTabs from '@/expenses/ExpenseTabs'
import { listExpenses } from '@/expenses/queries'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'

export const metadata: Metadata = { title: 'Where the money goes · Squarage Admin' }

/**
 * Where the money goes: for the period in the address (this year unless `?period=` says otherwise), the money
 * out split by category and by who paid, and over time. Every expense is read, then worked out in `breakdown`.
 */
export default async function ExpenseBreakdownPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSection('expenses')
  const today = todayInStudio()
  const period = readPeriod((await searchParams).period)
  const rows = await listExpenses({ year: null, month: null, category: null, paidBy: null })
  const { name } = periodRange(period, today)
  return (
    <>
      <PageHeader title="Expenses" />
      <div className="mb-6 flex flex-col gap-4">
        <ExpenseTabs current="/expenses/breakdown" />
        <div className="overflow-x-auto">
          <Tabs label="Period" tabs={PERIODS.map((p) => ({ label: p.label, href: periodHref(p.value) }))} current={periodHref(period)} />
        </div>
      </div>
      <BreakdownView data={breakdown(rows, period, today)} periodName={name} />
    </>
  )
}
