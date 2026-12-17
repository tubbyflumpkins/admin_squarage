import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import ExpenseActions from '@/expenses/ExpenseActions'
import { summarize } from '@/expenses/expense'
import ExpenseFilter from '@/expenses/ExpenseFilter'
import ExpenseList from '@/expenses/ExpenseList'
import ExpenseTabs from '@/expenses/ExpenseTabs'
import { readFilter } from '@/expenses/filter'
import { expenseYears, listExpenseLookups, listExpenses } from '@/expenses/queries'
import Card from '@/kit/Card'
import { todayInStudio } from '@/kit/days'
import { formatMoney } from '@/kit/money'
import PageHeader from '@/kit/PageHeader'
import Stat from '@/kit/Stat'

export const metadata: Metadata = { title: 'Expenses · Squarage Admin' }

type Params = Record<string, string | string[] | undefined>
const money = (cents: number) => formatMoney(cents, { cents: 'always' })

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireSection('expenses')
  const today = todayInStudio()
  const thisYear = Number(today.slice(0, 4))
  const filter = readFilter(await searchParams, thisYear)
  const [rows, stored, lookups] = await Promise.all([listExpenses(filter), expenseYears(), listExpenseLookups()])
  const categories = lookups.categories.map((l) => l.name)
  const paidBy = lookups.paidBy.map((l) => l.name)
  // The figures come from the very rows the list shows
  const summary = summarize(rows)
  const years = [...new Set([thisYear, ...stored, ...(filter.year === null ? [] : [filter.year])])].sort((a, b) => b - a)
  return (
    <>
      <PageHeader title="Expenses" actions={<ExpenseActions categories={categories} paidBy={paidBy} lookups={lookups} today={today} />} />
      <div className="mb-6">
        <ExpenseTabs current="/expenses" />
      </div>
      <div className="mb-6">
        <ExpenseFilter filter={filter} years={years} categories={categories} paidBy={paidBy} thisYear={thisYear} />
      </div>
      <div className="mb-6">
        <Card>
          <div className="grid grid-cols-3 gap-6">
            <Stat label="Spent" value={money(summary.spentCents)} />
            <Stat label="Money in" value={money(summary.inCents)} />
            <Stat label="Top category" value={summary.top ? money(summary.top.cents) : 'None'} note={summary.top ? summary.top.category : 'No money out'} />
          </div>
        </Card>
      </div>
      <ExpenseList rows={rows} categories={categories} paidBy={paidBy} today={today} />
    </>
  )
}
